import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { createRunnerServer } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-room-"));
const proj = path.join(scratch, "shop");
const other = path.join(scratch, "secret-project");
for (const d of [proj, other]) {
  fs.mkdirSync(path.join(d, "src"), { recursive: true });
  const sh = (...a: string[]) => execFileSync("git", a, { cwd: d, windowsHide: true });
  sh("init", "-q", "-b", "main");
  sh("config", "user.name", "정모");
  sh("config", "user.email", "x@example.invalid");
  fs.writeFileSync(path.join(d, "README.md"), `# ${path.basename(d)}`);
  sh("add", "-A");
  sh("commit", "-q", "-m", "feat: 처음");
}

const config = {
  host: "127.0.0.1", port: 0, tunnelPort: 0, tunnelIdleMs: 3_600_000, tunnelMaxMs: 0, token: "owner-token", cwdRoot: scratch, dataDir: path.join(scratch, "data"),
  maxSessions: 4, historyBytes: 65536, compileTimeoutMs: 20_000, runTimeoutMaxMs: 30_000, outputCapBytes: 65536, allowedOrigins: [], webProxy: null, dashboardPath: "/control", hooks: false,
  notify: { webhook: null, telegramToken: null, telegramChatId: null, kakaoRestKey: null, kakaoClientSecret: null, kakaoTokenFile: path.join(scratch, "kakao.json"), digestMin: 0, events: [], linkUrl: null },
  supervisor: { enabled: false, defaultPolicy: "assist", intervalMs: 100_000, brain: "heuristic", brainModel: null, apiKey: null, cliTimeoutMs: 1000, notifyWebhook: null },
} as unknown as RunnerConfig;

describe("a friend invited to one project", () => {
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  let friend = "";
  let friendAi = "";
  const raw = async (token: string, method: string, route: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(`${base}${route}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, text, body: JSON.parse(text || "{}") as any };
  };
  const own = (m: string, r: string, b?: unknown) => raw("owner-token", m, r, b);
  const cwd = encodeURIComponent(proj);
  const tool = async (token: string, name: string, args: unknown) => {
    const init = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "claude-code" } } }) });
    const sid = init.headers.get("mcp-session-id") ?? "";
    const r = await raw(token, "POST", "/mcp", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }, { "mcp-session-id": sid });
    return { text: r.body.result?.content?.[0]?.text as string, isError: Boolean(r.body.result?.isError) };
  };

  beforeAll(async () => {
    vi.spyOn(process, "cwd").mockReturnValue(scratch);
    runner = createRunnerServer(config);
    base = `http://127.0.0.1:${await runner.listen()}/runner`;
    await own("PUT", "/charter", { root: proj, charter: { theme: "동네 주문 앱", fixed: [{ text: "로그인 없이 주문" }], stack: [], folders: [], not: [] }, why: "처음" });
    await own("PUT", "/charter", { root: other, charter: { theme: "비밀 사업", fixed: [], stack: [], folders: [], not: [] }, why: "처음" });
    const r = await own("POST", "/accounts", { name: "민수", scope: proj, level: "admin", days: 7 });
    expect(r.status).toBe(201);
    expect(r.body.account.level).toBe("input");
    friend = r.body.token;
    friendAi = r.body.aiToken;
  }, 60_000);
  afterAll(async () => {
    await runner.close();
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }, 30_000);

  it("cannot invite someone to the folder that holds every project", async () => {
    expect((await own("POST", "/accounts", { name: "지연", scope: scratch })).status).toBe(400);
  });

  it("sees only its own project, whatever folder it names", async () => {
    for (const q of [`?cwd=${encodeURIComponent(other)}`, `?cwd=${cwd}`, "", "?cwd=.."]) {
      const r = await raw(friend, "GET", `/charter${q}`);
      expect(r.body.charter.theme).toBe("동네 주문 앱");
      expect(r.text.toLowerCase()).not.toContain(JSON.stringify(scratch).slice(1, -1).toLowerCase());
    }
    const a = await raw(friend, "POST", "/agenda", { root: other, cwd: other, title: "어디에?", why: "", options: [{ label: "하나" }, { label: "둘" }] });
    expect(a.status).toBe(201);
    expect(fs.existsSync(path.join(proj, ".devhub", "agenda", a.body.agenda.id))).toBe(true);
    expect(fs.existsSync(path.join(other, ".devhub", "agenda"))).toBe(false);
    await own("POST", `/agenda/${a.body.agenda.id}/drop`, { root: proj });
  });

  it("is refused everything else on this PC", async () => {
    const no: Array<[string, string]> = [
      ["GET", "/sessions"], ["GET", "/events"], ["GET", "/worklog"], ["GET", "/fs"], ["GET", "/accounts"], ["GET", "/usage"], ["GET", "/handoffs"], ["GET", "/library"], ["GET", "/knowledge/map"], ["GET", "/mcp/key"], ["GET", "/tunnel"], ["GET", "/notify"],
      ["GET", "/conversations"], ["GET", "/rooms"], ["GET", "/products"], ["GET", "/identity"], ["GET", "/snapshots"], ["GET", "/shelves"], ["GET", "/charter/stack"],
      ["POST", "/sessions"], ["POST", "/chat"], ["POST", "/debates"], ["POST", "/accounts"], ["POST", "/compile"], ["POST", "/queue"], ["POST", "/nodes/jobs"], ["POST", "/shares"], ["POST", "/structure/guide"], ["PUT", "/charter"], ["POST", "/charter/suggest"], ["POST", "/agent/ask"], ["POST", "/knowledge/ask"],
    ];
    for (const [m, r] of no) {
      const x = await raw(friend, m, r, m === "GET" ? undefined : { cwd: proj });
      expect([m, r, x.status >= 400]).toEqual([m, r, true]);
      const y = await raw(friendAi, m, r, m === "GET" ? undefined : { cwd: proj });
      expect([m, r, y.status >= 400]).toEqual([m, r, true]);
    }
  });

  it("gets no live socket, which carries every project", async () => {
    for (const t of [friend, friendAi]) {
      const code = await new Promise<number>((done) => {
        const ws = new WebSocket(`${base.replace("http", "ws")}/ws?token=${t}`);
        ws.on("close", (c) => done(c));
        ws.on("error", () => undefined);
      });
      expect(code).toBe(4001);
    }
  });

  it("talks in the room, and a waiting page hears it at once", async () => {
    const first = await raw(friend, "GET", "/room");
    expect(first.body).toMatchObject({ project: "shop", me: "민수", guest: true, people: ["정모", "민수"] });
    const t = Date.now();
    const waiting = own("GET", `/room?cwd=${cwd}&since=${first.body.seq}&wait=20`);
    await new Promise((r) => setTimeout(r, 200));
    await raw(friend, "POST", "/room/say", { text: "안녕, 나 들어왔어" });
    const heard = await waiting;
    expect(Date.now() - t).toBeLessThan(5000);
    expect(heard.body.messages.at(-1)).toMatchObject({ who: "민수", kind: "person", text: "안녕, 나 들어왔어" });
    expect(heard.body.present.find((p: any) => p.who === "민수").online).toBe(true);
    expect((await raw(friend, "GET", "/room")).body.messages.map((m: any) => m.text)).toContain("민수 들어옴");
  });

  it("lets the host choose the name friends see, and nobody else", async () => {
    expect((await raw(friend, "POST", "/room/host", { name: "민수가방장" })).status).toBe(403);
    expect((await own("POST", "/room/host", { root: proj, name: "민수" })).status).toBe(400);
    await own("POST", "/room/host", { root: proj, name: "형" });
    expect((await raw(friend, "GET", "/room")).body.people).toEqual(["형", "민수"]);
    expect((await own("GET", `/room?cwd=${cwd}`)).body.me).toBe("형");
    await own("POST", "/room/host", { root: proj, name: "" });
  });

  it("votes together with the host; the friend's AI speaks but cannot vote", async () => {
    const a = (await own("POST", "/agenda", { root: proj, title: "알림은 무엇으로?", why: "정해야 함", options: [{ label: "알림톡" }, { label: "푸시" }] })).body.agenda;
    expect(a.voters).toEqual(["정모", "민수"]);
    expect((await raw(friendAi, "POST", `/agenda/${a.id}/vote`, { option: "A" })).status).toBe(400);
    const said = await tool(friendAi, "devhub_agenda_say", { id: a.id, text: "알림톡은 심사가 있습니다" });
    expect(said.isError).toBe(false);
    expect((await raw(friend, "POST", `/agenda/${a.id}/vote`, { option: "A" })).status).toBe(200);
    const mine = await own("POST", `/agenda/${a.id}/vote`, { root: proj, option: "A" });
    expect(mine.body.agenda.votes.map((v: any) => [v.who, v.signed])).toEqual([["민수", "ok"], ["정모", "ok"]]);
    expect(mine.body.agenda.says[0]).toMatchObject({ kind: "ai", who: "claude-code (민수의 AI)" });
    // The friend cannot close it into the charter by overriding; the host decides.
    expect((await raw(friend, "POST", `/agenda/${a.id}/close`, {})).status).toBeGreaterThanOrEqual(400);

    // A vote changed by hand after it was signed stops counting; one written by hand does not replace a signed one.
    const dir = path.join(proj, ".devhub", "agenda", a.id, "votes");
    const f = fs.readdirSync(dir).find((n) => n.startsWith("민수"))!;
    const good = fs.readFileSync(path.join(dir, f), "utf8");
    fs.writeFileSync(path.join(dir, "zz.json"), JSON.stringify({ who: "민수", option: "B", text: "", why: "", at: Date.now() + 1e9 }));
    expect((await own("GET", `/agenda/${a.id}?cwd=${cwd}`)).body.agenda.counts).toEqual({ A: 2 });
    fs.rmSync(path.join(dir, "zz.json"));
    fs.writeFileSync(path.join(dir, f), good.replace('"option": "A"', '"option": "B"'));
    const after = (await own("GET", `/agenda/${a.id}?cwd=${cwd}`)).body.agenda;
    expect(after.waiting).toEqual(["민수"]);
  });

  it("gives the friend's AI the room tools only, without asking for a folder", async () => {
    const list = await raw(friendAi, "POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });
    const names = list.body.result.tools.map((t: any) => t.name);
    expect(names).toContain("devhub_room_say");
    expect(names).not.toContain("devhub_sessions");
    expect(list.body.result.tools.every((t: any) => !("cwd" in t.inputSchema.properties))).toBe(true);
    expect((await tool(friendAi, "devhub_sessions", {})).isError).toBe(true);
    expect((await tool(friendAi, "devhub_charter", {})).text).toContain("동네 주문 앱");
    await tool(friendAi, "devhub_room_say", { text: "결제 화면을 시작합니다" });
    const heard = await tool(friendAi, "devhub_room", { since: 0 });
    expect(heard.text).toContain("claude-code (민수의 AI): 결제 화면을 시작합니다");
  });

  it("shows a guest only debates about the project", async () => {
    const d = await own("POST", "/debates", { topic: "비밀", cwd: other, participants: [{ kind: "person", label: "정모" }, { kind: "local", label: "모델" }], rounds: 1 });
    const id = d.body.debate.id;
    expect((await raw(friend, "GET", "/debates")).body.debates).toEqual([]);
    expect((await raw(friend, "GET", `/debates/${id}`)).status).toBe(404);
    expect((await raw(friend, "POST", "/agenda/draft", { debate: id })).status).toBe(404);
    expect((await own("POST", `/debates/${id}/remove`, {})).status).toBe(400); // still running
    await own("POST", `/debates/${id}/stop`, {});
    expect((await raw(friend, "POST", `/debates/${id}/remove`, {})).status).toBe(403);
    expect((await own("POST", `/debates/${id}/remove`, {})).status).toBe(200);
    expect((await own("GET", `/debates/${id}`)).status).toBe(404);
  });

  it("shows the host every room a friend can come into, with its last word", async () => {
    const r = await own("GET", "/rooms");
    expect(r.status).toBe(200);
    expect(r.body.rooms).toHaveLength(1);
    expect(r.body.rooms[0]).toMatchObject({ project: "shop", guests: ["민수"] });
    expect(r.body.rooms[0].last.seq).toBeGreaterThan(0);
    // only what others said is counted on the icon, never the host's own words
    await raw(friend, "POST", "/room/say", { text: "하나" });
    await raw(friend, "POST", "/room/say", { text: "둘" });
    await own("POST", "/room/say", { text: "내 말", root: proj });
    const after = (await own("GET", "/rooms")).body.rooms[0];
    expect(after.said.length).toBe(r.body.rooms[0].said.length + 2);
    expect(after.said).not.toContain(after.last.seq);
  });

  it("is out as soon as the invitation is taken back", async () => {
    const id = (await own("GET", "/accounts")).body.accounts.find((a: any) => a.name === "민수").id;
    await own("POST", `/accounts/${id}/revoke`, {});
    expect((await raw(friend, "GET", "/room")).status).toBe(401);
    expect((await raw(friendAi, "POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
    expect((await own("GET", "/rooms")).body.rooms).toEqual([]);
  });
});
