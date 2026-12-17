import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRunnerServer } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";
import { claudeProjectSlug } from "../src/takeover.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-takeover-srv-"));
const root = path.join(scratch, "root");
const proj = path.join(root, "shop");
const outside = path.join(scratch, "outside");
fs.mkdirSync(proj, { recursive: true });
fs.mkdirSync(outside, { recursive: true });
const claudeHome = path.join(scratch, "claude");
const conv = (id: string, cwd: string, text: string) => {
  const dir = path.join(claudeHome, "projects", claudeProjectSlug(cwd));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${id}.jsonl`),
    [
      { type: "user", sessionId: id, cwd, message: { role: "user", content: text } },
      { type: "assistant", sessionId: id, cwd, message: { role: "assistant", content: [{ type: "text", text: "하는 중" }] } },
    ]
      .map((r) => JSON.stringify(r))
      .join("\n") + "\n",
  );
};
const IN = "aaaaaaaa-1111-2222-3333-444444444444";
const OUT = "bbbbbbbb-1111-2222-3333-444444444444";
conv(IN, proj, "쿠폰 넣어줘");
conv(OUT, outside, "밖의 일");

const config: RunnerConfig = {
  host: "127.0.0.1",
  port: 0,
  tunnelPort: 0,
  tunnelIdleMs: 60 * 60_000,
  tunnelMaxMs: 0,
  token: "test-token",
  cwdRoot: root,
  maxSessions: 2,
  historyBytes: 64 * 1024,
  compileTimeoutMs: 20_000,
  runTimeoutMaxMs: 30_000,
  outputCapBytes: 64 * 1024,
  allowedOrigins: [],
  webProxy: null,
  dashboardPath: "/control",
  hooks: false,
  dataDir: path.join(scratch, ".data"),
  notify: { webhook: null, telegramToken: null, telegramChatId: null, kakaoRestKey: null, kakaoClientSecret: null, kakaoTokenFile: path.join(scratch, "kakao.json"), digestMin: 0, events: [], linkUrl: null },
  supervisor: { enabled: false, defaultPolicy: "assist", intervalMs: 100_000, brain: "heuristic", brainModel: null, apiKey: null, cliTimeoutMs: 1000, notifyWebhook: null },
};

describe("takeover routes", () => {
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  const auth = { authorization: "Bearer test-token", "content-type": "application/json" };
  const prevHome = process.env.CLAUDE_CONFIG_DIR;
  const prevCodex = process.env.CODEX_HOME;

  beforeAll(async () => {
    process.env.CLAUDE_CONFIG_DIR = claudeHome;
    process.env.CODEX_HOME = path.join(scratch, "codex");
    vi.spyOn(process, "cwd").mockReturnValue(root);
    runner = createRunnerServer(config);
    base = `http://127.0.0.1:${await runner.listen()}/runner`;
  });
  afterAll(async () => {
    await runner.close();
    vi.restoreAllMocks();
    if (prevHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prevHome;
    if (prevCodex === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevCodex;
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  });

  it("lists only conversations in folders the runner may open, and prepares a brief", async () => {
    const list = (await (await fetch(`${base}/conversations`, { headers: auth })).json()) as { conversations: { id: string }[] };
    expect(list.conversations.map((c) => c.id)).toEqual([IN]);
    const dry = (await (await fetch(`${base}/takeover`, { method: "POST", headers: auth, body: JSON.stringify({ agent: "claude", id: IN, target: "codex", dryRun: true }) })).json()) as { plan: { preset: string; initialMessage: string }; brief: string };
    expect(dry.plan.preset).toBe("codex");
    expect(dry.plan.initialMessage).toMatch(/이어받습니다/);
    expect(dry.brief).toContain("쿠폰 넣어줘");
    // a conversation outside the runner's root cannot be taken over
    const out = await fetch(`${base}/takeover`, { method: "POST", headers: auth, body: JSON.stringify({ agent: "claude", id: OUT, dryRun: true }) });
    expect(out.status).toBeGreaterThanOrEqual(400);
    expect((await fetch(`${base}/takeover`, { method: "POST", headers: auth, body: JSON.stringify({ agent: "gpt", id: IN }) })).status).toBe(400);
    const hist = (await (await fetch(`${base}/conversations/claude/${IN}`, { headers: auth })).json()) as { turns: { role: string; text: string }[] };
    expect(hist.turns).toEqual([
      { role: "user", text: "쿠폰 넣어줘" },
      { role: "assistant", text: "하는 중" },
    ]);
    expect((await fetch(`${base}/conversations/claude/${OUT}`, { headers: auth })).status).toBeGreaterThanOrEqual(400);
  });

  it("a web AI through the connector reads where another AI stood and leaves a record the next session gets", async () => {
    const made = (await (await fetch(`${base}/mcp/key`, { method: "POST", headers: auth, body: "{}" })).json()) as { path: string };
    const host = base.replace(/\/runner$/, "");
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await fetch(`${host}${made.path}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
      return ((await r.json()) as { result: { content: Array<{ text: string }> } }).result.content[0].text;
    };
    expect(await call("devhub_resume", { cwd: proj })).toContain(`claude ${IN}`);
    const brief = await call("devhub_resume", { cwd: proj, agent: "claude", id: IN });
    expect(brief).toContain("# 이어받기");
    expect(brief).toContain("쿠폰 넣어줘");
    expect(await call("devhub_handoff", { cwd: proj, title: "쿠폰 계산 절반", done: ["할인 계산"], decisions: ["정률만: 정액은 다음에"], next: ["만료 막기"] })).toContain("인계 기록을 남겼습니다");
    const files = fs.readdirSync(path.join(proj, ".devhub", "handoffs"));
    const text = fs.readFileSync(path.join(proj, ".devhub", "handoffs", files.find((f) => f.endsWith(".md") && !f.startsWith("README"))!), "utf8");
    for (const s of ["쿠폰 계산 절반", "정률만: 정액은 다음에", "만료 막기", "author: MCP"]) expect(text).toContain(s);
    // what only a person can give: the AI asks, it heads the person's to-do list, only a person answers
    expect(await call("devhub_ask", { cwd: proj, kind: "decision", title: "정액 할인도 넣을지", why: "쿠폰 종류가 기획에 없음", how: "(1) 정률만 (2) 정액도", blocking: true })).toContain("부탁을 올렸습니다");
    const over = (await (await fetch(`${base}/control`, { headers: auth })).json()) as { overview: { actions: Array<{ text: string; level: string; target?: string }> } };
    expect(over.overview.actions[0]).toMatchObject({ level: "high", text: expect.stringContaining("정액 할인도 넣을지") });
    const id = over.overview.actions[0].target!.slice(4);
    const viaAi = await fetch(`${base}/asks/${id}/done`, { method: "POST", headers: { ...auth, "x-devhub-via": "mcp" }, body: JSON.stringify({ answer: "정액도" }) });
    expect(viaAi.status).toBe(403);
    expect((await fetch(`${base}/asks/${id}/done`, { method: "POST", headers: auth, body: JSON.stringify({ answer: "정률만, 정액은 다음 판에" }) })).status).toBe(200);
    expect(await call("devhub_asks", { cwd: proj })).toContain("정률만, 정액은 다음 판에");
    const pick = (await (await fetch(`${base}/modelpick`, { method: "POST", headers: auth, body: JSON.stringify({ prompt: "README 오타 고쳐", agent: "claude" }) })).json()) as { pick: { model: string; kind: string }; tag: string };
    expect(pick.pick).toMatchObject({ model: "haiku", kind: "small" });
    expect(pick.tag).toBe("pick:claude:light:small");
  });

  it("lets an external agent in with its own key only, and answers A2A", async () => {
    const root = base.replace(/\/runner$/, "");
    const card = (await (await fetch(`${root}/.well-known/agent-card.json`)).json()) as { url: string; skills: unknown[] };
    expect(card.url).toMatch(/\/runner\/a2a$/);
    expect((await fetch(`${base}/agent/openapi.json`)).status).toBe(200);
    expect((await fetch(`${base}/agent/status`, { headers: { authorization: "Bearer test-token" } })).status).toBe(401);
    const made = (await (await fetch(`${base}/agents`, { method: "POST", headers: auth, body: JSON.stringify({ name: "Pickle" }) })).json()) as { key: string };
    const ah = { authorization: `Bearer ${made.key}`, "content-type": "application/json" };
    // the agent key does not open the admin API
    expect((await fetch(`${base}/sessions`, { headers: ah })).status).toBe(401);
    const st = (await (await fetch(`${base}/agent/status`, { headers: ah })).json()) as { text: string };
    expect(st.text).toContain("실행");
    const rpc = (await (await fetch(`${base}/a2a`, { method: "POST", headers: ah, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "message/send", params: { message: { role: "user", messageId: "m1", parts: [{ kind: "text", text: "지금 상황 알려줘" }] } } }) })).json()) as { id: number; result: { kind: string; status: { state: string } } };
    expect(rpc.id).toBe(1);
    expect(rpc.result.kind).toBe("task");
    expect(["completed", "failed"]).toContain(rpc.result.status.state);
    const unknown = (await (await fetch(`${base}/a2a`, { method: "POST", headers: ah, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "nope" }) })).json()) as { error: { code: number } };
    expect(unknown.error.code).toBe(-32601);
    const list = (await (await fetch(`${base}/agents`, { headers: auth })).json()) as { agents: Array<{ name: string; uses: number }>; tasks: unknown[] };
    expect(list.agents[0]).toMatchObject({ name: "Pickle" });
    expect(list.tasks).toHaveLength(1);
  });
});
