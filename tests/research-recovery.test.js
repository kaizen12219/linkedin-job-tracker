const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { handleRequest, createController, readMessage, encodeMessage, ORIGIN } = require("../native/research-host.cjs");

test("native recovery frames fragmented UTF-8 requests and rejects oversized or malformed input", async () => {
  const frame = encodeMessage({ action: "status" });
  assert.deepEqual(await readMessage(Readable.from([frame.subarray(0, 2), frame.subarray(2, 5), frame.subarray(5)])), { action: "status" });
  const large = Buffer.alloc(4); large.writeUInt32LE(5000);
  await assert.rejects(readMessage(Readable.from([large])), error => error.code === "INVALID_REQUEST");
  await assert.rejects(readMessage(Readable.from([frame.subarray(0, 5)])), error => error.code === "INVALID_REQUEST");
  await assert.rejects(readMessage(Readable.from([Buffer.concat([frame, frame])])), error => error.code === "INVALID_REQUEST");
  const reply = encodeMessage({ ok: false, error: { message: "Research unavailable — reconnect." } });
  assert.equal(reply.readUInt32LE(0), reply.length - 4);
  assert.equal(JSON.parse(reply.subarray(4).toString("utf8")).error.message, "Research unavailable — reconnect.");
});

test("only this extension may request start/status and arbitrary commands or paths are rejected", async () => {
  let touched = false;
  const dependencies = { probe: async () => { touched = true; return "ready"; } };
  await assert.rejects(handleRequest({ action: "start" }, "chrome-extension://another-extension/", {}, dependencies), error => error.code === "FORBIDDEN");
  for (const message of [{ action: "restart" }, { action: "start", command: "anything" }, { action: "start", workerRoot: "anywhere" }, [], null]) {
    await assert.rejects(handleRequest(message, ORIGIN, {}, dependencies), error => error.code === "INVALID_REQUEST");
  }
  assert.equal(touched, false);
  assert.equal((await handleRequest({ action: "status" }, ORIGIN, {}, dependencies)).status, "ready");
});

test("reconnecting to a running worker neither launches nor changes it", async () => {
  let launches = 0;
  const controller = createController({}, { probe: async () => "ready", launch: async () => { launches++; } });
  assert.deepEqual(await controller.start(), { ok: true, status: "ready", alreadyRunning: true });
  assert.equal(launches, 0);
});

test("a port conflict is actionable and cannot authorize launching or stopping another service", async () => {
  let launches = 0;
  const controller = createController({}, { probe: async () => "conflict", launch: async () => { launches++; } });
  await assert.rejects(controller.start(), error => error.code === "RESEARCH_PORT_CONFLICT");
  assert.equal(launches, 0);
});

test("installed native launcher survives removal of the original application runtime", { skip: process.platform !== "win32", timeout: 30000 }, async t => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "tracker recovery "));
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  const originalRuntime = path.join(temporary, "temporary app runtime", "node.exe");
  const workerRoot = path.join(temporary, "worker");
  const installRoot = path.join(temporary, "installed helper");
  await fs.mkdir(path.dirname(originalRuntime), { recursive: true });
  const sourceWorker = path.resolve(__dirname, "../research-worker");
  await fs.cp(sourceWorker, workerRoot, { recursive: true, filter: entry => path.basename(entry) !== "node_modules" });
  try { await fs.link(process.execPath, originalRuntime); }
  catch { await fs.copyFile(process.execPath, originalRuntime); }
  const npmBin = path.join(path.dirname(originalRuntime), "node_modules", "npm", "bin");
  await fs.mkdir(npmBin, { recursive: true });
  await fs.writeFile(path.join(npmBin, "npm-cli.js"), 'require("node:fs").writeFileSync("dependency-install-test", process.argv.slice(2).join(" "));');
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const installer = path.resolve(__dirname, "../scripts/install-research-helper.ps1");
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", installer,
    "-BuilderRoot", workerRoot, "-NodePath", originalRuntime, "-InstallRoot", installRoot, "-SkipRegistration"];
  await promisify(execFile)(powershell, args, { windowsHide: true, timeout: 15000 });
  const configuration = JSON.parse(await fs.readFile(path.join(installRoot, "config.json"), "utf8"));
  assert.notEqual(configuration.nodeExecutable, originalRuntime);
  assert.equal(path.relative(installRoot, configuration.nodeExecutable).startsWith(`runtime${path.sep}`), true);
  assert.equal((await fs.stat(configuration.nodeExecutable)).size, (await fs.stat(originalRuntime)).size);
  assert.equal(await fs.readFile(path.join(configuration.workerRoot, "dependency-install-test"), "utf8"), "ci --omit=dev --ignore-scripts --no-audit --no-fund");
  assert.equal(path.relative(installRoot, configuration.workerRoot).startsWith(`workers${path.sep}`), true);
  // Reinstalling the same runtime is safe while its owned executable exists.
  await promisify(execFile)(powershell, args, { windowsHide: true, timeout: 15000 });
  assert.equal(JSON.parse(await fs.readFile(path.join(installRoot, "config.json"), "utf8")).nodeExecutable, configuration.nodeExecutable);
  await fs.unlink(originalRuntime);
  const launcher = path.join(installRoot, "research-host.cmd");
  const reply = await new Promise((resolve, reject) => {
    const child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `""${launcher}" "${ORIGIN}""`],
      { windowsHide: true, windowsVerbatimArguments: true, stdio: ["pipe", "pipe", "pipe"] });
    const chunks = [], errors = [];
    const timeout = setTimeout(() => { child.kill(); reject(new Error("Installed native launcher timed out.")); }, 10000);
    child.stdout.on("data", chunk => chunks.push(chunk));
    child.stderr.on("data", chunk => errors.push(chunk));
    child.on("error", reject);
    child.on("close", code => { clearTimeout(timeout); code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(Buffer.concat(errors).toString("utf8"))); });
    child.stdin.on("error", reject);
    child.stdin.end(encodeMessage({ action: "status" }));
  });
  assert.equal(reply.readUInt32LE(0), reply.length - 4, "native stdout contains exactly one framed JSON response");
  const result = JSON.parse(reply.subarray(4).toString("utf8"));
  assert.ok((result.ok === true && ["stopped", "ready"].includes(result.status)) || result.error?.code === "RESEARCH_PORT_CONFLICT");
});
