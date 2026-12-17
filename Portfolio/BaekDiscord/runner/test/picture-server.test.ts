import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRunnerServer } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-pic-srv-"));
const proj = path.join(scratch, "shop");
fs.mkdirSync(path.join(proj, "server", "pay"), { recursive: true });
const sh = (...a: string[]) => execFileSync("git", a, { cwd: proj, windowsHide: true });
sh("init", "-q", "-b", "main");
sh("config", "user.name", "정모");
sh("config", "user.email", "x@example.invalid");
fs.writeFileSync(path.join(proj, "package.json"), JSON.stringify({ name: "shop", dependencies: { moment: "^2.0.0" } }));
sh("add", "-A");
sh("commit", "-q", "-m", "feat: 처음");

const config = {
  host: "127.0.0.1", port: 0, tunnelPort: 0, tunnelIdleMs: 3_600_000, tunnelMaxMs: 0, token: "owner-token", cwdRoot: scratch, dataDir: path.join(scratch, "data"),
  maxSessions: 4, historyBytes: 65536, compileTimeoutMs: 20_000, runTimeoutMaxMs: 30_000, outputCapBytes: 65536, allowedOrigins: [], webProxy: null, dashboardPath: "/control", hooks: false,
  notify: { webhook: null, telegramToken: null, telegramChatId: null, kakaoRestKey: null, kakaoClientSecret: null, kakaoTokenFile: path.join(scratch, "kakao.json"), digestMin: 0, events: [], linkUrl: null },
  supervisor: { enabled: false, defaultPolicy: "assist", intervalMs: 100_000, brain: "heuristic", brainModel: null, apiKey: null, cliTimeoutMs: 1000, notifyWebhook: null },
} as unknown as RunnerConfig;

describe("the shared picture on a running runner", () => {
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  const call = async (token: string, method: string, route: string, body?: unknown, via?: string) => {
    const r = await fetch(`${base}${route}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(via ? { "x-devhub-via": via } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const cwd = encodeURIComponent(proj);
  const tokens: Record<string, string> = {};

  beforeAll(async () => {
    vi.spyOn(process, "cwd").mockReturnValue(scratch);
    runner = createRunnerServer(config);
    const port = await runner.listen();
    base = `http://127.0.0.1:${port}/runner`;
    for (const [name, level] of [["민수", "input"], ["지연", "read"]]) {
      const r = await call("owner-token", "POST", "/accounts", { name, level });
      tokens[name] = r.body.token;
      await call("owner-token", "POST", "/team/members", { root: proj, cwd: proj, name });
    }
    await call("owner-token", "POST", "/team/members", { root: proj, cwd: proj, name: "정모" });
  }, 60_000);
  afterAll(async () => {
    await runner.close();
    vi.restoreAllMocks();
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it("goes from a charter, to a difference, to a vote, to a changed charter", async () => {
    const charter = { theme: "동네 가게 주문 앱", fixed: [{ text: "결제는 카드만", owner: "민수", where: "server/pay" }], stack: [{ name: "date-fns", want: "", instead: ["moment"] }], folders: [], not: [] };
    expect((await call(tokens["민수"], "PUT", "/charter", { root: proj, charter })).status).toBe(403);
    expect((await call("owner-token", "PUT", "/charter", { root: proj, charter }, "mcp")).status).toBe(400);
    expect((await call("owner-token", "PUT", "/charter", { root: proj, charter })).body.charter.fixed[0].id).toBe("F1");
    expect((await call(tokens["지연"], "GET", `/charter?cwd=${cwd}`)).body.split[0].owner).toBe("민수");

    // An AI checks its plan: the banned package is a fact, no judgment needed.
    const al = await call("owner-token", "POST", "/align", { root: proj, text: "계좌이체 추가", files: ["server/pay/bank.ts"], who: "Codex" }, "mcp");
    expect(al.body.result.verdict).toBe("off");
    expect(al.body.text).toContain("moment");
    expect(al.body.record.who).toBe("Codex");
    expect((await call("owner-token", "POST", `/align/${al.body.record.id}/answer`, { root: proj, kind: "ok", note: "괜찮음" }, "mcp")).status).toBe(400);

    // It raises an agenda; people vote; the result becomes the charter.
    const ag = await call("owner-token", "POST", "/agenda", { root: proj, title: "계좌이체를 받을까?", why: "요청이 많음", about: "F1", options: [{ label: "결제는 카드와 계좌이체" }, { label: "카드만" }], who: "Codex" }, "mcp");
    expect(ag.status).toBe(201);
    const id = ag.body.agenda.id;
    expect(ag.body.agenda).toMatchObject({ byKind: "ai", by: "Codex" });
    expect(ag.body.agenda.voters.sort()).toEqual(["민수", "정모", "지연"]);
    expect((await call("owner-token", "POST", `/agenda/${id}/vote`, { root: proj, option: "A" }, "mcp")).status).toBe(400);
    expect((await call(tokens["지연"], "POST", `/agenda/${id}/vote`, { root: proj, option: "A" })).status).toBe(403);
    expect((await call(tokens["민수"], "POST", `/agenda/${id}/vote`, { root: proj, option: "A" })).body.agenda.myVote.who).toBe("민수");
    expect((await call("owner-token", "GET", `/agenda?cwd=${cwd}`)).body.agendas[0].counts).toBeNull();
    expect((await call("owner-token", "POST", `/agenda/${id}/vote`, { root: proj, option: "A" })).body.agenda).toMatchObject({ myVote: { who: "정모" }, waiting: ["지연"] });
    const done = await call("owner-token", "POST", `/agenda/${id}/close`, { root: proj, pick: "A", why: "지연은 휴가", apply: { section: "fixed" } });
    expect(done.body.charter.fixed).toHaveLength(1);
    expect(done.body.charter.fixed[0]).toMatchObject({ id: "F1", text: "결제는 카드와 계좌이체", owner: "민수", source: id });
    expect((await call("owner-token", "GET", `/charter?cwd=${cwd}`)).body.history[0].agenda).toBe(id);
    expect((await call("owner-token", "GET", `/knowledge/search?cwd=${cwd}&q=${encodeURIComponent("계좌이체 투표")}`)).body.hits.some((h: any) => h.ref.includes(id))).toBe(true);
  }, 60_000);

  it("lets each person answer a sync as themselves", async () => {
    const r = await call("owner-token", "POST", "/sync", { root: proj, questions: ["먼저 할 것?"] });
    const id = r.body.round.id;
    await call(tokens["민수"], "POST", `/sync/${id}/answer`, { root: proj, answers: ["결제"] });
    expect((await call("owner-token", "GET", `/sync?cwd=${cwd}`)).body.rounds[0]).toMatchObject({ answered: ["민수"], answers: null });
    await call("owner-token", "POST", `/sync/${id}/answer`, { root: proj, answers: ["화면"] });
    const c = await call("owner-token", "POST", `/sync/${id}/compare`, { root: proj });
    expect(c.body.round.compare).toMatchObject({ by: "rule", people: ["민수", "정모"] });
  }, 60_000);

  it("gives a spare device its own narrow key, and keeps troubleshooting notes for people to settle", async () => {
    expect((await call(tokens["민수"], "POST", "/nodes", { name: "공기계" })).status).toBe(403);
    const n = await call("owner-token", "POST", "/nodes", { name: "공기계" });
    const key = n.body.token as string;
    expect((await call(key, "GET", "/sessions")).status).toBe(401);
    expect((await call("owner-token", "POST", "/nodes/agent/lease", {})).status).toBe(401);
    expect((await call(key, "POST", "/nodes/agent/hello", { caps: { node: "v22.0.0", allow: ["npm test"], cpus: 4 } })).status).toBe(200);
    await call("owner-token", "POST", "/nodes/jobs", { cwd: proj, kind: "run", commands: ["npm test"], commit: "HEAD" });
    const job = (await call(key, "POST", "/nodes/agent/lease", {})).body.job;
    expect(job).toMatchObject({ project: "shop", commands: ["npm test"] });
    expect(JSON.stringify(job)).not.toContain("devhub-pic-srv");
    const src = await fetch(`${base}/nodes/agent/source/${job.id}?lease=${job.lease}`, { headers: { authorization: `Bearer ${key}` } });
    expect(src.headers.get("content-type")).toBe("application/gzip");
    expect((await src.arrayBuffer()).byteLength).toBeGreaterThan(50);

    const note = await call("owner-token", "POST", "/trouble", { root: proj, title: "이체가 두 번 감", symptom: "버튼을 두 번 누르면 두 번 이체", who: "Codex" }, "mcp");
    expect(note.status).toBeLessThan(300);
    const id = (await call("owner-token", "GET", `/trouble?cwd=${cwd}`)).body.notes[0].id;
    await call(tokens["민수"], "POST", `/trouble/${id}/solve`, { root: proj, fix: "요청마다 번호를 붙임", cause: "중복 요청" });
    expect((await call("owner-token", "GET", `/trouble/${id}?cwd=${cwd}`)).body.note).toMatchObject({ state: "solved" });
    expect((await call("owner-token", "GET", `/shelves?cwd=${cwd}`)).status).toBe(200);
  }, 60_000);
});
