import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunnerConfig } from "../src/config.js";
import type { SessionInfo } from "../src/protocol.js";
import { createRunnerServer } from "../src/server.js";

const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "devhub-tellai-")));
const proj = path.join(scratch, "shop");
const bin = path.join(scratch, "bin");
const home = path.join(scratch, "claude-home");
const typedLog = path.join(scratch, "typed.txt");

const config: RunnerConfig = {
  host: "127.0.0.1", port: 0, tunnelPort: 0, tunnelIdleMs: 3_600_000, tunnelMaxMs: 0, token: "test-token", cwdRoot: scratch, maxSessions: 3, historyBytes: 65536,
  compileTimeoutMs: 20_000, runTimeoutMaxMs: 30_000, outputCapBytes: 65536, allowedOrigins: [], webProxy: null, dashboardPath: "/control", hooks: false, dataDir: path.join(scratch, ".data"),
  notify: { webhook: null, telegramToken: "test-bot", telegramChatId: "42", kakaoRestKey: null, kakaoClientSecret: null, kakaoTokenFile: path.join(scratch, "kakao.json"), digestMin: 0, events: [], linkUrl: null },
  supervisor: { enabled: false, defaultPolicy: "assist", intervalMs: 100_000, brain: "heuristic", brainModel: null, apiKey: null, cliTimeoutMs: 1000, notifyWebhook: null },
};

/**
 * A web AI on the connector tells a running Claude Code something: it is typed into that session, and what the
 * session answers comes back to the web AI, inside the same tool call when it waits.
 */
describe("a web AI talks to a running CLI session", () => {
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  let key = "";
  let sid = "";
  let session: SessionInfo;
  const old = { path: process.env.PATH, home: process.env.CLAUDE_CONFIG_DIR, replies: process.env.DEVHUB_TEST_REPLIES, fetch: globalThis.fetch };
  /** A stand-in Telegram: what DevHub sent, and what the phone sends next. */
  const sentToPhone: string[] = [];
  const fromPhone: unknown[] = [];
  let update = 0;
  const realFetch = globalThis.fetch;
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = String(input instanceof Request ? input.url : input);
    if (!u.startsWith("https://api.telegram.org/")) return realFetch(input, init);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (u.endsWith("/sendMessage")) {
      sentToPhone.push(body.text);
      return new Response(JSON.stringify({ ok: true, result: { message_id: sentToPhone.length } }), { status: 200 });
    }
    if (u.endsWith("/getUpdates")) {
      await new Promise((r) => setTimeout(r, 150));
      const result = fromPhone.splice(0).map((message) => ({ update_id: ++update, message }));
      return new Response(JSON.stringify({ ok: true, result }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const auth = { authorization: "Bearer test-token", "content-type": "application/json" };
  const rpc = async (method: string, params: unknown) => {
    const r = await fetch(`${base}${key}`, { method: "POST", headers: { "content-type": "application/json", ...(sid ? { "mcp-session-id": sid } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    sid = r.headers.get("mcp-session-id") ?? sid;
    return ((await r.json()) as any).result;
  };
  const tool = async (name: string, args: unknown) => (await rpc("tools/call", { name, arguments: args })).content[0].text as string;
  const answer = (text: string) => {
    const file = path.join(home, "projects", "p", `${session.claudeSessionId}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } })}\n`);
  };

  beforeAll(async () => {
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(bin, { recursive: true });
    // A stand-in `claude` that keeps reading lines and writes down what it was given.
    if (process.platform === "win32") fs.writeFileSync(path.join(bin, "claude.cmd"), `@echo off\r\necho fake-claude\r\n:l\r\nset /p x=\r\necho got %x%>>"${typedLog}"\r\ngoto l\r\n`);
    else fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\necho fake-claude\nwhile read x; do echo "got $x" >> "${typedLog}"; done\n`, { mode: 0o755 });
    process.env.PATH = `${bin}${path.delimiter}${old.path}`;
    process.env.CLAUDE_CONFIG_DIR = home;
    process.env.DEVHUB_TEST_REPLIES = "1";
    globalThis.fetch = fakeFetch;
    (globalThis as { __devhubTelegramFetch?: typeof fetch }).__devhubTelegramFetch = fakeFetch;
    runner = createRunnerServer(config);
    base = `http://127.0.0.1:${await runner.listen()}`;
    const r = await fetch(`${base}/runner/sessions`, { method: "POST", headers: auth, body: JSON.stringify({ preset: "claude", cwd: proj, name: "결제반", allowOverlap: true, handoff: false }) });
    session = ((await r.json()) as { session: SessionInfo }).session;
    key = ((await (await fetch(`${base}/runner/mcp/key`, { method: "POST", headers: auth, body: "{}" })).json()) as any).path;
    await rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "Anthropic/ClaudeAI" }, capabilities: {} });
  });
  afterAll(async () => {
    await runner.close();
    globalThis.fetch = old.fetch;
    if (old.replies === undefined) delete process.env.DEVHUB_TEST_REPLIES;
    else process.env.DEVHUB_TEST_REPLIES = old.replies;
    process.env.PATH = old.path;
    if (old.home === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = old.home;
    try {
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      /* Windows may still hold the stand-in CLI's folder for a moment: it is a temp folder */
    }
  });

  it("types the word into the session and brings back its reply", async () => {
    const first = await tool("devhub_tell", { cwd: proj, to: "결제반", text: "run npm test and report" });

    expect(first).toContain("남겼습니다 → 결제반");
    const id = /바로 넣음\((tell-[0-9a-f]+)\)/.exec(first)?.[1];
    expect(id).toBeTruthy();
    // Typed in once the session is ready, with who speaks.
    const end = Date.now() + 30_000;
    while (!(fs.existsSync(typedLog) && fs.readFileSync(typedLog, "utf8").includes("run npm test and report"))) {
      if (Date.now() > end) throw new Error("never typed");
      await new Promise((r) => setTimeout(r, 300));
    }
    expect(fs.readFileSync(typedLog, "utf8")).toContain("[DevHub:");
    answer("tests pass: 12 of 12");
    const replies = await tool("devhub_tell_replies", { id, wait: 40 });
    expect(replies).toContain("결제반 (claude): 답함");
    expect(replies).toContain("tests pass: 12 of 12");
    // The person sees it in the control chat, marked as an AI's word, not "to everyone".
    const tells = ((await (await fetch(`${base}/runner/tell-all`, { headers: auth })).json()) as any).tells;
    expect(tells.at(-1)).toMatchObject({ id, ai: true });
    // Typed in, so the inbox does not hand it over a second time.
    const me = await (await fetch(`${base}/runner/agents/tool`, { method: "POST", headers: auth, body: JSON.stringify({ name: "devhub_whoami", args: { session: session.id, cwd: proj } }) })).json();
    expect((me as any).text).toContain("받은 말 없음");
  }, 90_000);

  it("waits inside devhub_tell when asked, and a name it cannot reach stays in the inbox", async () => {
    const asked = tool("devhub_tell", { cwd: proj, to: "결제반", text: "and the lint?", wait: 45 });
    const end = Date.now() + 30_000;
    while (!fs.readFileSync(typedLog, "utf8").includes("and the lint?")) {
      if (Date.now() > end) throw new Error("never typed");
      await new Promise((r) => setTimeout(r, 300));
    }
    answer("lint clean");
    const text = await asked;
    expect(text).toContain("lint clean");
    expect(await tool("devhub_tell", { cwd: proj, to: "없는반", text: "x" })).toContain("그런 에이전트가 없습니다");
  }, 90_000);

  it("a CLI that tells the web AI wakes it through the person, and the web AI's answer goes straight back", async () => {
    const asAgent = async (name: string, args: unknown) => ((await (await fetch(`${base}/runner/agents/tool`, { method: "POST", headers: auth, body: JSON.stringify({ name, args }) })).json()) as any).text as string;
    const alerts = async () => ((await (await fetch(`${base}/runner/alerts`, { headers: auth })).json()) as any).alerts as Array<{ key: string; text: string; ackedAt: number | null }>;
    expect(await asAgent("devhub_agents", { cwd: proj })).toContain("claude.ai");
    const said = await asAgent("devhub_tell", { session: session.id, cwd: proj, to: "claude.ai", text: "쿠폰은 한 주문에 하나로 정했나요?" });
    expect(said).toContain("사람에게 알렸습니다");
    const open = (await alerts()).find((a) => a.key === "webwake:mcp:claude.ai" && !a.ackedAt);
    expect(open?.text).toContain('"DevHub에 온 말 확인해"');
    // A second word before it read the first does not ring again.
    await asAgent("devhub_tell", { session: session.id, cwd: proj, to: "claude.ai", text: "그리고 배송비는?" });
    expect((await alerts()).filter((a) => a.key === "webwake:mcp:claude.ai")).toHaveLength(1);
    // The person said "check DevHub": the web AI reads, the alert closes, and its answer goes into the session.
    const inbox = await tool("devhub_whoami", { cwd: proj });
    expect(inbox).toContain("쿠폰은 한 주문에 하나로 정했나요?");
    expect((await alerts()).find((a) => a.key === "webwake:mcp:claude.ai")?.ackedAt).toBeTruthy();
    expect(await tool("devhub_tell", { cwd: proj, to: "결제반", text: "yes one coupon per order" })).toContain("바로 넣음");
    const end = Date.now() + 30_000;
    while (!fs.readFileSync(typedLog, "utf8").includes("yes one coupon per order")) {
      if (Date.now() > end) throw new Error("never typed");
      await new Promise((r) => setTimeout(r, 300));
    }
  }, 90_000);

  it("the person can answer in the web AI's place by replying to the Telegram alert", async () => {
    const asAgent = async (name: string, args: unknown) => ((await (await fetch(`${base}/runner/agents/tool`, { method: "POST", headers: auth, body: JSON.stringify({ name, args }) })).json()) as any).text as string;
    await asAgent("devhub_tell", { session: session.id, cwd: proj, to: "claude.ai", text: "배포는 오늘 해도 되나요?" });
    const wait = async (ok: () => boolean) => {
      const end = Date.now() + 30_000;
      while (!ok()) {
        if (Date.now() > end) throw new Error("timeout");
        await new Promise((r) => setTimeout(r, 200));
      }
    };
    await wait(() => sentToPhone.some((t) => t.includes("배포는 오늘 해도 되나요?")));
    const alert = sentToPhone.find((t) => t.includes("배포는 오늘 해도 되나요?"))!;
    expect(alert).toContain(`(/w ${session.id})`);
    fromPhone.push({ chat: { id: 42 }, text: "phone says ship it", reply_to_message: { text: alert } });
    await wait(() => fs.readFileSync(typedLog, "utf8").includes("phone says ship it"));
    await wait(() => sentToPhone.some((t) => t.startsWith("결제반에 넣었습니다")));
    // Answered in its place: the web AI is not asked again, and the alert is closed.
    expect(await tool("devhub_whoami", { cwd: proj })).toContain("받은 말 없음");
    const alerts = ((await (await fetch(`${base}/runner/alerts`, { headers: auth })).json()) as any).alerts as Array<{ key: string; ackedAt: number | null }>;
    expect(alerts.filter((a) => a.key === "webwake:mcp:claude.ai" && !a.ackedAt)).toHaveLength(0);
    // Someone else's chat is not read, and a session that is gone says so.
    fromPhone.push({ chat: { id: 7 }, text: `/w ${session.id} not me` });
    fromPhone.push({ chat: { id: 42 }, text: "/w 00000000 hello" });
    await wait(() => sentToPhone.some((t) => t.includes("이미 끝나")));
    expect(fs.readFileSync(typedLog, "utf8")).not.toContain("not me");
  }, 90_000);

  it("a connector login is approved by replying 승인 to its Telegram alert", async () => {
    const wait = async (ok: () => boolean) => {
      const end = Date.now() + 30_000;
      while (!ok()) {
        if (Date.now() > end) throw new Error("timeout");
        await new Promise((r) => setTimeout(r, 200));
      }
    };
    const redirect = "https://chatgpt.com/connector_platform_oauth_redirect";
    const reg = (await (await fetch(`${base}/runner/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "ChatGPT", redirect_uris: [redirect] }) })).json()) as any;
    const q = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: redirect, code_challenge: "a".repeat(43), code_challenge_method: "S256" });
    const html = await (await fetch(`${base}/runner/oauth/authorize?${q}`)).text();
    const code = /class="code">(\d{6})</.exec(html)![1];
    await wait(() => sentToPhone.some((t) => t.includes(`(/ok ${code})`)));
    const alert = sentToPhone.find((t) => t.includes(`(/ok ${code})`))!;
    fromPhone.push({ chat: { id: 42 }, text: "승인", reply_to_message: { text: alert } });
    await wait(() => sentToPhone.some((t) => t.startsWith("ChatGPT을(를) 들여보냈습니다")));
    const waitUrl = /fetch\("([^"]+)"/.exec(html)![1];
    expect(((await (await fetch(`${base}${waitUrl}`)).json()) as any).status).toBe("approved");
  }, 60_000);
});
