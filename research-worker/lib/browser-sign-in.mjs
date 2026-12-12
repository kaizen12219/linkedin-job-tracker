export function createBrowserSignIn(dispatcher) {
  let login;
  let loginStarting;

  async function expireLogin() {
    if (!login || login.expiresAt > Date.now()) return;
    const expired = login;
    login = undefined;
    await expired.client.request("account/login/cancel", { loginId: expired.id }, 3000).catch(() => {});
  }

  async function loginState() {
    await expireLogin();
    const client = await dispatcher.ensureClient();
    const value = await client.request("account/read", { refreshToken: false });
    if (value?.account?.type === "chatgpt") {
      login = undefined;
      return { state: "signed_in" };
    }
    if (login && login.client !== client) login = undefined;
    return login ? { state: "pending", expiresAt: new Date(login.expiresAt).toISOString() } : { state: "signed_out" };
  }

  async function startLogin(owner) {
    const state = await loginState();
    if (state.state === "signed_in") return state;
    if (!login) {
      loginStarting ||= (async () => {
        const client = await dispatcher.ensureClient();
        const result = await client.request("account/login/start", { type: "chatgpt" });
        if (typeof result?.loginId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/u.test(result.loginId)) throw new Error("Codex did not start browser sign-in.");
        try {
          const url = new URL(result.authUrl);
          if (url.protocol !== "https:" || !["auth.openai.com", "chatgpt.com"].includes(url.hostname) ||
              url.username || url.password || url.port || url.hash) throw new Error("Invalid sign-in URL.");
          login = { id: result.loginId, url: url.href, client, owner, expiresAt: Date.now() + 180000 };
        } catch (error) {
          await client.request("account/login/cancel", { loginId: result.loginId }, 3000).catch(() => {});
          throw error;
        }
      })().finally(() => { loginStarting = undefined; });
      await loginStarting;
    }
    if (!login) return await loginState();
    if (login.owner !== owner) throw Object.assign(new Error("Finish sign-in in the other browser profile."), { status: 409 });
    return { state: "pending", authUrl: login.url, expiresAt: new Date(login.expiresAt).toISOString() };
  }

  return { loginState, startLogin };
}
