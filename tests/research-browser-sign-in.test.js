const test = require("node:test");
const assert = require("node:assert/strict");

async function fixture(authUrl = "https://auth.openai.com/oauth/authorize?state=example") {
  const { createBrowserSignIn } = await import("../research-worker/lib/browser-sign-in.mjs");
  let account = null;
  const calls = [];
  const client = {
    async request(method, params) {
      calls.push({ method, params });
      if (method === "account/read") return { account };
      if (method === "account/login/start") return { loginId: "login-id", authUrl };
      if (method === "account/login/cancel") return {};
      throw new Error(`Unexpected method: ${method}`);
    }
  };
  return { ...createBrowserSignIn({ ensureClient: async () => client }), calls,
    complete: () => { account = { type: "chatgpt", email: "never-return@example.test" }; } };
}

test("tracker sign-in reuses a pending browser flow and keeps its URL private", async () => {
  const auth = await fixture();
  assert.deepEqual(await auth.loginState(), { state: "signed_out" });
  const started = await auth.startLogin("browser-one");
  assert.equal(started.state, "pending");
  assert.match(started.authUrl, /^https:\/\/auth\.openai\.com\//u);
  assert.deepEqual(await auth.startLogin("browser-one"), started);
  assert.deepEqual(await auth.loginState(), { state: "pending", expiresAt: started.expiresAt });
  await assert.rejects(auth.startLogin("browser-two"), { status: 409 });
  assert.equal(auth.calls.filter(call => call.method === "account/login/start").length, 1);
  auth.complete();
  assert.deepEqual(await auth.startLogin("browser-two"), { state: "signed_in" });
});

test("tracker cancels sign-in when Codex returns an unexpected browser origin", async () => {
  const auth = await fixture("https://auth.openai.com.example.test/login");
  await assert.rejects(auth.startLogin("browser-one"), /Invalid sign-in URL/u);
  assert.deepEqual(auth.calls.at(-1), { method: "account/login/cancel", params: { loginId: "login-id" } });
  assert.deepEqual(await auth.loginState(), { state: "signed_out" });
});
