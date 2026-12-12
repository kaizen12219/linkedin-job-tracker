import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { createBrowserSignIn } from "./lib/browser-sign-in.mjs";
import { allowedTrackerRequest, JobResearchService, registerJobCaptureTool, TRACKER_EXTENSION_ID } from "./job-research.js";

const host = "127.0.0.1";
const port = 8789;
const name = "linkedin-job-tracker-research";
const version = "1.0.0";
const origin = `http://${host}:${port}`;
const extensionOrigin = `chrome-extension://${TRACKER_EXTENSION_ID}`;
const localAppData = process.env.LOCALAPPDATA;
if (!localAppData) throw new Error("LOCALAPPDATA is required for private research state.");
const directory = join(localAppData, "LinkedInJobTracker", "research-state");
const research = new JobResearchService({ directory, mcpUrl: `${origin}/mcp` });
const transports = new Map();
const { loginState, startLogin } = createBrowserSignIn(research.dispatcher);

async function jsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 256000) throw Object.assign(new Error("Request too large."), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw Object.assign(new Error("Invalid JSON."), { status: 400 }); }
}

async function mcpRequest(req, res) {
  const id = req.headers["mcp-session-id"];
  let transport = transports.get(id);
  const body = req.method === "POST" ? await jsonBody(req) : undefined;
  if (!id && req.method === "POST" && isInitializeRequest(body)) {
    if (transports.size >= 32) throw Object.assign(new Error("Too many local research sessions."), { status: 503 });
    const mcp = new McpServer({ name, version });
    registerJobCaptureTool(mcp, research, z);
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      enableJsonResponse: true,
      onsessioninitialized: (sessionId) => transports.set(sessionId, transport)
    });
    await mcp.connect(transport);
    const close = transport.onclose;
    transport.onclose = () => {
      transports.delete(transport.sessionId);
      close?.();
    };
  }
  if (!transport) throw Object.assign(new Error("Missing or expired MCP session."), { status: id ? 404 : 400 });
  await transport.handleRequest(req, res, body);
}

const listener = createServer(async (req, res) => {
  const cors = req.headers.origin === extensionOrigin ? { "Access-Control-Allow-Origin": extensionOrigin, Vary: "Origin" } : {};
  const json = (status, value) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors });
    res.end(JSON.stringify(value));
  };
  try {
    if (req.headers.host !== `${host}:${port}`) return json(403, { error: "Loopback host required." });
    const url = new URL(req.url, origin);
    if (url.origin !== origin) return json(403, { error: "Loopback host required." });
    const route = url.pathname;
    if (req.method === "GET" && route === "/") return json(200, { name, version, tools: ["complete_job_capture"] });
    if (route === "/mcp" && ["GET", "POST", "DELETE"].includes(req.method) && !req.headers.origin) {
      return await mcpRequest(req, res);
    }
    if (route === "/job-research/auth" || route === "/job-research/auth/login") {
      if (req.method === "OPTIONS" && req.headers.origin === extensionOrigin) {
        res.writeHead(204, { ...cors, "Access-Control-Allow-Methods": "GET, POST",
          "Access-Control-Allow-Headers": "Content-Type, X-Job-Tracker-Extension, X-Job-Tracker-Client" });
        return res.end();
      }
      if (!allowedTrackerRequest(req.headers)) return json(403, { error: "Tracker extension required." });
      if (req.method === "GET" && route.endsWith("/auth")) return json(200, await loginState());
      if (req.method === "POST" && route.endsWith("/login")) {
        if (!String(req.headers["content-type"]).startsWith("application/json")) return json(415, { error: "JSON required." });
        await jsonBody(req);
        return json(200, await startLogin(req.headers["x-job-tracker-client"]));
      }
    }
    if (await research.handleHttp(req, res, url)) return;
    json(404, { error: "Not found." });
  } catch (error) {
    if (res.headersSent) return res.destroy();
    json(error.status || 503, { error: error.status ? error.message : "The local research or sign-in service is unavailable." });
  }
});

listener.listen(port, host, () => {
  void research.start().catch(() => console.warn("Research recovery is unavailable."));
});
async function stop() {
  listener.close();
  await Promise.allSettled([...transports.values()].map((transport) => transport.close()));
  await research.stop();
}
process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());
