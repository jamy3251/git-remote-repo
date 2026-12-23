import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunnerConfig } from "../src/config.js";
import { createRunnerServer } from "../src/server.js";

const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "devhub-oauth-srv-")));
const config: RunnerConfig = {
  host: "127.0.0.1", port: 0, tunnelPort: 0, tunnelIdleMs: 3_600_000, tunnelMaxMs: 0, token: "test-token", cwdRoot: scratch, maxSessions: 2, historyBytes: 65536,
  compileTimeoutMs: 20_000, runTimeoutMaxMs: 30_000, outputCapBytes: 65536, allowedOrigins: [], webProxy: null, dashboardPath: "/control", hooks: false, dataDir: path.join(scratch, ".data"),
  notify: { webhook: null, telegramToken: null, telegramChatId: null, kakaoRestKey: null, kakaoClientSecret: null, kakaoTokenFile: path.join(scratch, "kakao.json"), digestMin: 0, events: [], linkUrl: null },
  supervisor: { enabled: false, defaultPolicy: "assist", intervalMs: 100_000, brain: "heuristic", brainModel: null, apiKey: null, cliTimeoutMs: 1000, notifyWebhook: null },
};

describe("a web AI adds the connector with a login instead of a key in the address", () => {
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  const owner = { authorization: "Bearer test-token", "content-type": "application/json" };
  const ownerPost = async (route: string, body: unknown) => {
    const r = await fetch(`${base}/runner${route}`, { method: "POST", headers: owner, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const mcp = (token: string | null) =>
    fetch(`${base}/runner/mcp/o`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "Anthropic/ClaudeAI" }, capabilities: {} } }) });
  const token = (form: Record<string, string>) => fetch(`${base}/runner/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const redirect = "https://claude.ai/api/mcp/auth_callback";
  let clientId = "";

  beforeAll(async () => {
    runner = createRunnerServer(config);
    base = `http://127.0.0.1:${await runner.listen()}`;
  });
  afterAll(async () => {
    await runner.close();
    try {
      fs.rmSync(scratch, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });

  const authorize = (extra: Record<string, string> = {}) =>
    fetch(`${base}/runner/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state: "st-1", ...extra })}`, { redirect: "manual" });

  it("finds the login from the 401 and registers itself", async () => {
    const r = await mcp(null);
    expect(r.status).toBe(401);
    const meta = /resource_metadata="([^"]+)"/.exec(r.headers.get("www-authenticate") ?? "")?.[1] ?? "";
    expect(meta).toContain("/.well-known/oauth-protected-resource/runner/mcp/o");
    const pr = (await (await fetch(meta.replace(/^https?:\/\/[^/]+/, base))).json()) as any;
    expect(pr.resource).toBe(`${base}/runner/mcp/o`);
    const as = (await (await fetch(`${pr.authorization_servers[0]}/.well-known/oauth-authorization-server`)).json()) as any;
    expect(as.code_challenge_methods_supported).toEqual(["S256"]);
    expect((await fetch(as.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "x", redirect_uris: ["http://evil.example/cb"] }) })).status).toBe(400);
    const reg = (await (await fetch(as.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: [redirect] }) })).json()) as any;
    clientId = reg.client_id;
    expect(clientId).toMatch(/^c_/);
  });

  it("will not open without PKCE or to a redirect it did not register", async () => {
    const noPkce = await authorize({ code_challenge_method: "plain" });
    expect(noPkce.status).toBe(302);
    expect(noPkce.headers.get("location")).toContain("error=invalid_request");
    const other = await authorize({ redirect_uri: "https://evil.example/cb" });
    expect(other.status).toBe(400);
    expect(other.headers.get("location")).toBeNull();
  });

  it("waits for the person, who approves on the control screen; the code becomes tokens once, and the MCP address opens", async () => {
    const page = await authorize();
    expect(page.status).toBe(200);
    const html = await page.text();
    const code = /class="code">(\d{6})</.exec(html)?.[1] ?? "";
    const wait = /fetch\("([^"]+)"/.exec(html)?.[1] ?? "";
    expect(code).toMatch(/^\d{6}$/);
    expect(((await (await fetch(`${base}${wait}`)).json()) as any).status).toBe("waiting");
    // The person sees the same code; an AI on the connector cannot approve itself.
    const view = (await (await fetch(`${base}/runner/oauth/connections`, { headers: owner })).json()) as any;
    expect(view.pending[0].code).toBe(code);
    const alerts = (await (await fetch(`${base}/runner/alerts`, { headers: owner })).json()) as any;
    expect(JSON.stringify(alerts)).toContain(code);
    const asMcp = await fetch(`${base}/runner/oauth/approve`, { method: "POST", headers: { ...owner, "x-devhub-via": "mcp" }, body: JSON.stringify({ id: view.pending[0].id }) });
    expect(asMcp.status).toBe(403);
    expect((await ownerPost("/oauth/approve", { id: view.pending[0].id })).status).toBe(200);

    const done = (await (await fetch(`${base}${wait}`)).json()) as any;
    expect(done.status).toBe("approved");
    const back = new URL(done.redirect);
    expect(back.origin + back.pathname).toBe(redirect);
    expect(back.searchParams.get("state")).toBe("st-1");
    const authCode = back.searchParams.get("code")!;

    expect((await token({ grant_type: "authorization_code", code: authCode, redirect_uri: redirect, client_id: clientId, code_verifier: "wrong".repeat(10) })).status).toBe(400);
    // A failed try spends the code too: it is single use.
    expect((await token({ grant_type: "authorization_code", code: authCode, redirect_uri: redirect, client_id: clientId, code_verifier: verifier })).status).toBe(400);
  });

  it("trades a fresh code for tokens, refreshes them, and stops working when the person cuts the connection", async () => {
    const html = await (await authorize()).text();
    const code = /class="code">(\d{6})</.exec(html)?.[1] ?? "";
    // From the phone: the six-digit code works as the request id.
    expect((await ownerPost("/oauth/approve", { id: code })).status).toBe(200);
    const wait = /fetch\("([^"]+)"/.exec(html)?.[1] ?? "";
    const authCode = new URL(((await (await fetch(`${base}${wait}`)).json()) as any).redirect).searchParams.get("code")!;
    const t1 = (await (await token({ grant_type: "authorization_code", code: authCode, redirect_uri: redirect, client_id: clientId, code_verifier: verifier })).json()) as any;
    expect(t1.token_type).toBe("Bearer");
    const ok = await mcp(t1.access_token);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain("devhub");

    const t2 = (await (await token({ grant_type: "refresh_token", refresh_token: t1.refresh_token, client_id: clientId })).json()) as any;
    expect(t2.access_token).toBeTruthy();
    expect((await mcp(t1.access_token)).status).toBe(401);
    expect((await token({ grant_type: "refresh_token", refresh_token: t1.refresh_token, client_id: clientId })).status).toBe(400);
    expect((await mcp(t2.access_token)).status).toBe(200);

    const view = (await (await fetch(`${base}/runner/oauth/connections`, { headers: owner })).json()) as any;
    expect(view.connections).toHaveLength(1);
    expect(view.connections[0].name).toBe("Claude");
    await ownerPost("/oauth/revoke", { id: view.connections[0].id });
    expect((await mcp(t2.access_token)).status).toBe(401);
    expect((await token({ grant_type: "refresh_token", refresh_token: t2.refresh_token, client_id: clientId })).status).toBe(400);
  });

  it("a denied request sends the AI back with access_denied", async () => {
    const html = await (await authorize()).text();
    const view = (await (await fetch(`${base}/runner/oauth/connections`, { headers: owner })).json()) as any;
    await ownerPost("/oauth/deny", { id: view.pending[0].id });
    const wait = /fetch\("([^"]+)"/.exec(html)?.[1] ?? "";
    const done = (await (await fetch(`${base}${wait}`)).json()) as any;
    expect(done.status).toBe("denied");
    expect(done.redirect).toContain("error=access_denied");
  });
});
