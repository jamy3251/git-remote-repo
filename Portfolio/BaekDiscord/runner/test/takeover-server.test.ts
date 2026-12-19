import { execFileSync } from "node:child_process";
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

  it("does not take over a conversation its own window is still working on", async () => {
    const live = path.join(claudeHome, "sessions");
    fs.mkdirSync(live, { recursive: true });
    const f = path.join(live, `${process.pid}.json`);
    fs.writeFileSync(f, JSON.stringify({ pid: process.pid, sessionId: IN, cwd: proj, kind: "interactive", name: "쿠폰", status: "busy", statusUpdatedAt: Date.now() }));
    try {
      const post = (b: object) => fetch(`${base}/takeover`, { method: "POST", headers: auth, body: JSON.stringify({ agent: "claude", id: IN, ...b }) });
      const r = await post({});
      expect(r.status).toBe(409);
      expect((await r.json()).error).toContain("일하는 중");
      expect((await post({ dryRun: true })).status).toBe(200); // reading its brief is fine
    } finally {
      fs.rmSync(f, { force: true });
    }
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

  it("a web AI without a connector: the bundle goes out, the pasted answer comes back as files, a record, an ask and a report", async () => {
    const rel = path.join(root, "relay");
    fs.mkdirSync(rel, { recursive: true });
    const g = (...a: string[]) => execFileSync("git", a, { cwd: rel, encoding: "utf8" });
    g("init", "-q");
    g("config", "user.name", "Alice");
    g("config", "user.email", "a@example.invalid");
    fs.writeFileSync(path.join(rel, "calc.js"), "export const add = (a, b) => a + b;\n");
    g("add", "-A");
    g("commit", "-qm", "init");
    const call = async (route: string, body: unknown, extra: Record<string, string> = {}) => {
      const r = await fetch(`${base}${route}`, { method: "POST", headers: { ...auth, ...extra }, body: JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as any };
    };
    const pk = await call("/webai/packet", { cwd: rel, task: "div 넣어줘", files: ["calc.js"] });
    expect(pk.status).toBe(200);
    expect(pk.body.files).toEqual(["calc.js"]);
    expect(pk.body.packet).toContain("export const add");
    expect((await call("/webai/packet", { cwd: rel, task: "x" }, { "x-devhub-via": "mcp" })).status).toBe(400);
    const answer = "<<<FILE calc.js\nexport const add = (a, b) => a + b;\nexport const div = (a, b) => a / b;\n>>>FILE\n[부탁] 0 나누기 정책 / 기획에 없음 / 고르기\nHANDOFF_BEGIN\n제목: div 추가\n한 일:\n- div\n결정과 이유:\n- 일단 그대로 나눔: 정책은 사람에게 물음\nHANDOFF_END";
    const read = await call("/webai/read", { cwd: rel, text: answer });
    expect(read.body.checks).toEqual([expect.objectContaining({ path: "calc.js", kind: "change", ok: true })]);
    expect(fs.readFileSync(path.join(rel, "calc.js"), "utf8")).not.toContain("div");
    const done = await call("/webai/apply", { cwd: rel, text: answer, who: "claude.ai" });
    expect(done.status).toBe(200);
    expect(done.body.written).toEqual(["calc.js"]);
    expect(fs.readFileSync(path.join(rel, "calc.js"), "utf8")).toContain("div");
    expect(done.body.handoffFile).toMatch(/handoffs/);
    expect(done.body.asks).toHaveLength(1);
    expect(done.body.report).toMatch(/^r-/);
    // the connector check says what is missing before anyone registers anything
    const chk = await call("/mcp/key/check", {});
    expect(chk.body).toMatchObject({ ok: false });
    expect(["key", "tunnel"]).toContain(chk.body.step);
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
