import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRunnerServer } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";
import type { CrewBoard, CrewMember } from "../src/protocol.js";
import { newTask, writeBoard } from "../src/board.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "devhub-crew-srv-")));
const proj = path.join(scratch, "shop");
fs.mkdirSync(proj, { recursive: true });

const config: RunnerConfig = {
  host: "127.0.0.1",
  port: 0,
  tunnelPort: 0,
  tunnelIdleMs: 60 * 60_000,
  tunnelMaxMs: 0,
  token: "test-token",
  cwdRoot: scratch,
  maxSessions: 4,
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

/** Talk to the MCP server over stdio the way a client (Claude Desktop, Cursor) does. */
function mcpClient(url: string) {
  const child = spawn(process.execPath, [path.join(here, "..", "bin", "devhub-mcp.mjs")], { env: { ...process.env, DEVHUB_RUNNER_URL: url, DEVHUB_RUNNER_TOKEN: "test-token" }, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  const waiting = new Map<number, (v: unknown) => void>();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d: string) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const msg = JSON.parse(line) as { id: number };
      waiting.get(msg.id)?.(msg);
    }
  });
  let seq = 0;
  const rpc = <T>(method: string, params: unknown = {}) =>
    new Promise<T>((resolve) => {
      const id = ++seq;
      waiting.set(id, resolve as (v: unknown) => void);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = await rpc<{ result: { content: Array<{ text: string }>; isError?: boolean } }>("tools/call", { name, arguments: args });
    return { text: r.result.content[0].text, isError: r.result.isError === true };
  };
  return { rpc, tool, close: () => child.kill() };
}

describe("crew on a running runner, and an MCP client joining it", () => {
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  const auth = { authorization: "Bearer test-token", "content-type": "application/json" };
  const get = async <T>(route: string) => (await (await fetch(`${base}/runner${route}`, { headers: auth })).json()) as T;
  const post = (route: string, body: unknown) => fetch(`${base}/runner${route}`, { method: "POST", headers: auth, body: JSON.stringify(body) });

  beforeAll(async () => {
    runner = createRunnerServer(config);
    base = `http://127.0.0.1:${await runner.listen()}`;
    const a = { ...newTask({ id: "t1", title: "환불 코드 조사", role: "research", detail: "api/refund.js를 읽고 회차 처리 정리", done: "정리됨", deps: [], risk: "low" }), assignee: "web", why: "w", estUsd: 0 };
    const b = { ...newTask({ id: "t2", title: "문서 쓰기", role: "docs", detail: "README에 회차 제한", done: "설명", deps: ["t1"], risk: "low" }), assignee: "claude-light", why: "w", estUsd: 0.04 };
    writeBoard(proj, { goal: "환불 회차 제한", createdAt: Date.now(), tasks: [a, b] });
  });
  afterAll(async () => {
    await runner.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  it("lists the members this PC has and refuses planning without a judgment engine", async () => {
    const r = await get<{ boards: CrewBoard[]; members: CrewMember[] }>(`/crew?cwd=${encodeURIComponent(proj)}`);
    expect(r.members.map((m) => m.id)).toEqual(expect.arrayContaining(["claude-strong", "claude-light", "codex", "local", "web"]));
    expect(r.boards[0]).toMatchObject({ goal: "환불 회차 제한", ready: ["t1"] });
    expect((await post("/crew/tasks/t2/start", { root: proj })).status).toBe(400);
    expect((await post("/crew/tasks/nope/start", { root: proj })).status).toBe(404);
  });

  it("an MCP client reads the board, claims the task whose turn came, notes progress and reports the result", async () => {
    const c = mcpClient(base);
    try {
      const init = await c.rpc<{ result: { protocolVersion: string; serverInfo: { name: string } } }>("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "Cursor" }, capabilities: {} });
      expect(init.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "devhub" } });
      const list = await c.rpc<{ result: { tools: Array<{ name: string }> } }>("tools/list");
      expect(list.result.tools.map((t) => t.name)).toContain("devhub_claim");
      const board = await c.tool("devhub_board", { cwd: proj });
      expect(board.text).toContain("t1 [todo, 차례] 조사 · 환불 코드 조사");
      expect(board.text).toContain("할 일: api/refund.js를 읽고");
      const bad = await c.tool("devhub_claim", { root: proj, task: "t2" });
      expect(bad).toMatchObject({ isError: true });
      expect((await c.tool("devhub_claim", { root: proj, task: "t1" })).text).toContain("맡음(Cursor)");
      await c.tool("devhub_note", { root: proj, task: "t1", text: "refund.js에 회차 개념 없음" });
      await c.tool("devhub_finish", { root: proj, task: "t1", result: "회차를 세는 곳이 없다. 호출부도 없음" });
      const after = await get<{ boards: CrewBoard[] }>(`/crew?cwd=${encodeURIComponent(proj)}`);
      const t1 = after.boards[0].tasks.find((t) => t.id === "t1")!;
      expect(t1).toMatchObject({ status: "done", by: "Cursor", result: "회차를 세는 곳이 없다. 호출부도 없음" });
      expect(t1.notes.map((n) => `${n.who}: ${n.text}`)).toEqual(["Cursor: 맡음", "Cursor: refund.js에 회차 개념 없음"]);
      expect(after.boards[0].ready).toEqual(["t2"]);
      // The next member's instruction carries what the MCP client found.
      expect((await c.tool("devhub_board", { cwd: proj })).text).toContain("결과: 회차를 세는 곳이 없다");
    } finally {
      c.close();
    }
  });

  it("a remote client joins over Streamable HTTP with a connector key that opens only MCP", async () => {
    const mcpPost = (p: string, body: unknown, sid?: string) =>
      fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(sid ? { "mcp-session-id": sid } : {}) }, body: JSON.stringify(body) });
    // No key made yet: the connector path is closed.
    expect((await mcpPost("/runner/mcp/k/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
    const made = (await (await post("/mcp/key", {})).json()) as { key: string; path: string };
    expect(made.path).toBe(`/runner/mcp/k/${made.key}`);
    const init = await mcpPost(made.path, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", clientInfo: { name: "claude.ai" }, capabilities: {} } });
    expect(init.status).toBe(200);
    const sid = init.headers.get("mcp-session-id")!;
    expect(sid).toMatch(/^[0-9a-f-]{36}$/);
    expect(((await init.json()) as { result: { protocolVersion: string } }).result.protocolVersion).toBe("2025-11-25");
    expect((await mcpPost(made.path, { jsonrpc: "2.0", method: "notifications/initialized" }, sid)).status).toBe(202);
    const claim = await mcpPost(made.path, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "devhub_claim", arguments: { root: proj, task: "t2" } } }, sid);
    expect(((await claim.json()) as { result: { content: Array<{ text: string }> } }).result.content[0].text).toContain("맡음(claude.ai)");
    // The key opens MCP only, not the rest of the API.
    expect((await fetch(`${base}/runner/sessions?token=${made.key}`)).status).toBe(401);
    expect((await fetch(`${base}${made.path}`)).status).toBe(405);
    // A new key closes the old URL; revoking closes it too.
    const again = (await (await post("/mcp/key", {})).json()) as { path: string };
    expect((await mcpPost(made.path, { jsonrpc: "2.0", id: 3, method: "ping" })).status).toBe(401);
    expect((await mcpPost(again.path, { jsonrpc: "2.0", id: 3, method: "ping" })).status).toBe(200);
    await post("/mcp/key/revoke", {});
    expect((await mcpPost(again.path, { jsonrpc: "2.0", id: 4, method: "ping" })).status).toBe(401);
    // With the admin token, /runner/mcp itself works for header-capable clients.
    const direct = await fetch(`${base}/runner/mcp`, { method: "POST", headers: auth, body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/list" }) });
    expect(((await direct.json()) as { result: { tools: unknown[] } }).result.tools.length).toBeGreaterThan(5);
  });

  it("tells where the code is for a folder without code, and keeps a person's memo", async () => {
    fs.mkdirSync(path.join(proj, "api"), { recursive: true });
    fs.writeFileSync(path.join(proj, "api", "package.json"), "{}");
    const r = await get<{ place: { differs: boolean; code: string; why: string } }>(`/where?cwd=${encodeURIComponent(proj)}`);
    expect(r.place).toMatchObject({ differs: true, code: path.join(proj, "api") });
    const put = await fetch(`${base}/runner/where`, { method: "PUT", headers: auth, body: JSON.stringify({ cwd: proj, code: path.join(proj, "api"), memo: "API만 여기, 앱은 다른 저장소" }) });
    expect(put.status).toBe(200);
    const after = ((await put.json()) as { place: { confirmed: boolean; memo: string } }).place;
    expect(after).toMatchObject({ confirmed: true, memo: "API만 여기, 앱은 다른 저장소" });
    expect((await fetch(`${base}/runner/where`, { method: "PUT", headers: auth, body: JSON.stringify({ cwd: proj, code: "C:/Windows" }) })).status).toBeGreaterThanOrEqual(400);
  });

  it("a crew session gets a narrow MCP of its own: board, notes and memory, nothing that steers sessions", async () => {
    // a stand-in `claude` that prints the arguments it was started with
    const win = process.platform === "win32";
    fs.writeFileSync(path.join(scratch, "args.mjs"), "console.log('ARGS ' + process.argv.slice(2).join(' '));");
    const bin = path.join(scratch, win ? "claude.cmd" : "claude");
    fs.writeFileSync(bin, win ? `@"${process.execPath}" "%~dp0args.mjs" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/args.mjs" "$@"\n`, { mode: 0o755 });
    const r = await post("/sessions", { preset: "custom", command: `"${bin}"`, cwd: proj, name: "작업반 시험", tags: ["crew"], handoff: false });
    const { session } = (await r.json()) as { session: { id: string } };
    let out = "";
    for (let i = 0; i < 100 && !out.includes("ARGS"); i++) {
      await new Promise((res) => setTimeout(res, 100));
      out = (await get<{ lines: string[] }>(`/sessions/${session.id}/output?lines=50`)).lines.join("\n");
    }
    expect(out).toContain("--mcp-config");
    expect(out).toContain("mcp__devhub");
    const cfgFile = path.join(scratch, ".data", "crew-mcp", `${session.id}.json`);
    const url = (JSON.parse(fs.readFileSync(cfgFile, "utf8")) as { mcpServers: { devhub: { url: string } } }).mcpServers.devhub.url;
    const call = async (body: unknown) => (await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()) as any;
    const list = await call({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(list.result.tools.map((t: { name: string }) => t.name).sort()).toEqual(["devhub_agenda", "devhub_agenda_propose", "devhub_agenda_say", "devhub_agents", "devhub_align", "devhub_ask", "devhub_asks", "devhub_board", "devhub_branches", "devhub_charter", "devhub_ci", "devhub_handoff", "devhub_hold", "devhub_knowledge", "devhub_library", "devhub_map", "devhub_memory", "devhub_minutes", "devhub_note", "devhub_remember", "devhub_report_comment", "devhub_report_read", "devhub_report_submit", "devhub_reports", "devhub_resume", "devhub_room", "devhub_room_say", "devhub_say", "devhub_skill_propose", "devhub_skills", "devhub_snapshot", "devhub_structure", "devhub_team_now", "devhub_tell", "devhub_tell_replies", "devhub_trouble", "devhub_trouble_write", "devhub_unhold", "devhub_usage", "devhub_verify", "devhub_whoami", "devhub_why"]);
    const refused = await call({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "devhub_sessions", arguments: {} } });
    expect(refused.result.isError).toBe(true);
    const board = await call({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "devhub_board", arguments: { cwd: proj } } });
    expect(board.result.isError).toBeFalsy();
    // what this session's AI asks for remembers the session, so the answer can be typed back into it
    expect(url).toContain(`?s=${session.id}`);
    const asked = await call({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "devhub_ask", arguments: { cwd: proj, title: "결제 키", why: "시험이 막힘" } } });
    expect(asked.result.isError).toBeFalsy();
    const list2 = await get<{ asks: Array<{ title: string; session: string | null; from: string }> }>(`/asks?cwd=${encodeURIComponent(proj)}`);
    expect(list2.asks.find((x) => x.title === "결제 키")).toMatchObject({ session: session.id, from: "작업반 시험" });
    // answered the way a phone reply would be: the code from the list, then the answer
    const mine = list2.asks.find((x) => x.title === "결제 키") as unknown as { id: string };
    const replied = (await (await post("/asks/reply", { text: `/a ${mine.id.slice(4, 8)} 해 둠 .env에 넣음` })).json()) as { reply: string };
    expect(replied.reply).toContain("해 둠으로 답했습니다");
    const after = await get<{ asks: Array<{ id: string; state: string; answer: string; answeredBy: string }> }>(`/asks?cwd=${encodeURIComponent(proj)}`);
    expect(after.asks.find((x) => x.id === mine.id)).toMatchObject({ state: "done", answer: ".env에 넣음", answeredBy: "휴대폰" });
    expect((await get<{ phone: string }>("/asks/phone")).phone).toBe("none");
    expect((await fetch(url.replace(/c\/[^/]+$/, "c/wrongkey"), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(401);
    await post(`/sessions/${session.id}/kill`, {});
  });
});
