import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRunnerServer } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";
import type { QueuedJob, SessionInfo, WorkLogEntry } from "../src/protocol.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-team-srv-"));
const repo = path.join(scratch, "repo");
fs.mkdirSync(path.join(repo, "app"), { recursive: true });
fs.writeFileSync(path.join(repo, "app", "a.txt"), "one\n");
const sh = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
sh("init", "-q");
sh("config", "user.name", "t");
sh("config", "user.email", "t@example.com");
sh("config", "core.autocrlf", "false");
sh("add", ".");
sh("commit", "-qm", "init");

const node = JSON.stringify(process.execPath);
const sleeper = path.join(scratch, "sleep.mjs");
fs.writeFileSync(sleeper, "setTimeout(() => {}, 60_000);\n");
const writer = path.join(scratch, "write.mjs");
fs.writeFileSync(writer, 'import fs from "node:fs"; fs.writeFileSync("a.txt", "from worktree\\n"); console.log("wrote");\n');

const config: RunnerConfig = {
  host: "127.0.0.1",
  port: 0,
  tunnelPort: 0,
  tunnelIdleMs: 60 * 60_000,
  tunnelMaxMs: 0,
  token: "test-token",
  cwdRoot: scratch,
  maxSessions: 1,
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

describe("queue, time limit and worktree on a running runner", () => {
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  const auth = { authorization: "Bearer test-token", "content-type": "application/json" };
  const get = async <T>(route: string) => (await (await fetch(`${base}${route}`, { headers: auth })).json()) as T;
  const post = (route: string, body: unknown = {}) => fetch(`${base}${route}`, { method: "POST", headers: auth, body: JSON.stringify(body) });
  const until = async <T>(fn: () => Promise<T | undefined>, ms = 20_000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error("timeout");
      await new Promise((r) => setTimeout(r, 150));
    }
  };
  const entryOf = (id: string) => until(async () => (await get<{ entries: WorkLogEntry[] }>("/worklog")).entries.find((e) => e.id === id));

  beforeAll(async () => {
    vi.spyOn(process, "cwd").mockReturnValue(scratch);
    runner = createRunnerServer(config);
    base = `http://127.0.0.1:${await runner.listen()}/runner`;
  });

  afterAll(async () => {
    await runner.close();
    vi.restoreAllMocks();
    try {
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
    } catch (e) {
      // Windows: a killed session's shell can hold its folder a moment longer; the temp folder is left behind
      if ((e as NodeJS.ErrnoException).code !== "EBUSY") throw e;
    }
  });

  it("a session over its time limit is stopped and says why; the queued one then starts", async () => {
    const first = (await (await post("/sessions", { preset: "custom", command: `${node} "${sleeper}"`, cwd: scratch, maxMinutes: 0.02 })).json()) as { session: SessionInfo };
    // The only slot is taken: without the queue it fails, with it it waits.
    expect((await post("/sessions", { preset: "custom", command: "echo hi", cwd: scratch, allowOverlap: true })).status).toBe(409);
    const r = await post("/sessions", { preset: "custom", command: "echo queued", cwd: scratch, allowOverlap: true, queue: true, name: "대기" });
    expect(r.status).toBe(202);
    const { queued } = (await r.json()) as { queued: QueuedJob };
    expect((await get<{ jobs: QueuedJob[] }>("/queue")).jobs.map((j) => j.id)).toEqual([queued.id]);

    const stopped = await entryOf(first.session.id);
    expect(stopped.status).toBe("killed");
    expect(stopped.stopReason).toBe("시간 제한 0.02분 초과로 중단");
    expect(stopped.summary.startsWith("시간 제한")).toBe(true);

    await until(async () => ((await get<{ jobs: QueuedJob[] }>("/queue")).jobs.length === 0 ? true : undefined));
    const started = await until(async () => (await get<{ sessions: SessionInfo[] }>("/sessions")).sessions.find((s) => s.name === "대기"));
    await entryOf(started.id);
  });

  it("a queued job can be taken out", async () => {
    const hold = (await (await post("/sessions", { preset: "custom", command: `${node} "${sleeper}"`, cwd: scratch, allowOverlap: true })).json()) as { session: SessionInfo };
    const { queued } = (await (await post("/sessions", { preset: "custom", command: "echo x", cwd: scratch, allowOverlap: true, queue: true })).json()) as { queued: QueuedJob };
    expect((await post(`/queue/${queued.id}/cancel`)).status).toBe(200);
    expect((await post(`/queue/${queued.id}/cancel`)).status).toBe(404);
    await post(`/sessions/${hold.session.id}/kill`);
    await entryOf(hold.session.id);
  });

  it("a worktree session changes only its own checkout until applied", async () => {
    const r = await post("/sessions", { preset: "custom", command: `${node} "${writer}"`, cwd: path.join(repo, "app"), worktree: true, name: "격리" });
    expect(r.status).toBe(201);
    const { session } = (await r.json()) as { session: SessionInfo };
    expect(session.cwd).toContain(".devhub-worktrees");
    const entry = await entryOf(session.id);
    expect(entry.worktree).toMatchObject({ state: "kept", branch: expect.stringMatching(/^devhub\//), original: fs.realpathSync.native(path.join(repo, "app")) });
    expect(entry.git?.files).toEqual(["app/a.txt"]);
    expect(fs.readFileSync(path.join(repo, "app", "a.txt"), "utf8")).toBe("one\n");

    // The project asks for reports: the work is reported once it reaches the original folder, not before.
    fs.mkdirSync(path.join(repo, ".devhub"), { recursive: true });
    fs.writeFileSync(path.join(repo, ".devhub", "governance.json"), JSON.stringify({ autoReport: true }));
    const reportsDir = path.join(repo, ".devhub", "reports");
    expect(fs.existsSync(reportsDir)).toBe(false);
    const applied = (await (await post(`/worktrees/${session.id}/apply`)).json()) as { entry: WorkLogEntry };
    expect(applied.entry.worktree?.state).toBe("applied");
    expect(fs.readFileSync(path.join(repo, "app", "a.txt"), "utf8")).toBe("from worktree\n");
    const made = await until(async () => (fs.existsSync(reportsDir) ? fs.readdirSync(reportsDir).find((d) => d.startsWith("r-") && fs.existsSync(path.join(reportsDir, d, "report.json"))) : undefined));
    expect(fs.readFileSync(path.join(reportsDir, made, "report.json"), "utf8")).toContain("app/a.txt");
    expect((await post(`/worktrees/${session.id}/apply`)).status).toBe(400);
    expect((await post("/worktrees/nope/discard")).status).toBe(404);
  });

  it("stops a conversation whose estimated cost passes its cap", async () => {
    const isWin = process.platform === "win32";
    const bin = path.join(scratch, "fakebin");
    fs.mkdirSync(bin, { recursive: true });
    // A stand-in `claude` that just waits (the runner appends --session-id to it).
    if (isWin) fs.writeFileSync(path.join(bin, "claude.cmd"), "@echo off\r\necho fake-claude\r\nset /p x=\r\n");
    else fs.writeFileSync(path.join(bin, "claude"), '#!/bin/sh\necho fake-claude\nread x\n', { mode: 0o755 });
    const home = path.join(scratch, "claude-home");
    const old = { path: process.env.PATH, home: process.env.CLAUDE_CONFIG_DIR, check: process.env.RUNNER_BUDGET_CHECK_MS };
    process.env.PATH = `${bin}${path.delimiter}${old.path}`;
    process.env.CLAUDE_CONFIG_DIR = home;
    process.env.RUNNER_BUDGET_CHECK_MS = "150";
    const capped = createRunnerServer({ ...config, dataDir: path.join(scratch, "budget-data"), maxSessions: 2 });
    const url = `http://127.0.0.1:${await capped.listen()}/runner`;
    try {
      const r = await fetch(`${url}/sessions`, { method: "POST", headers: auth, body: JSON.stringify({ preset: "claude", cwd: scratch, allowOverlap: true, budgetUsd: 0.5, handoff: false }) });
      expect(r.status).toBe(201);
      const { session } = (await r.json()) as { session: SessionInfo };
      expect(session.claudeSessionId).toMatch(/^[0-9a-f-]{36}$/);
      // Under the cap: keeps running.
      const file = path.join(home, "projects", "proj", `${session.claudeSessionId}.jsonl`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const msg = (id: string, input: number) => JSON.stringify({ type: "assistant", message: { id, model: "claude-opus-5-5", usage: { input_tokens: input, output_tokens: 0 } } });
      fs.writeFileSync(file, `${msg("a", 50_000)}\n`); // $0.20
      await new Promise((res) => setTimeout(res, 600));
      const live = (await (await fetch(`${url}/sessions`, { headers: auth })).json()) as { sessions: SessionInfo[] };
      expect(live.sessions.find((s) => s.id === session.id)?.status).toBe("running");
      fs.appendFileSync(file, `${msg("b", 100_000)}\n`); // +$0.40
      const entry = await until(async () => {
        const res = (await (await fetch(`${url}/worklog`, { headers: auth })).json()) as { entries: WorkLogEntry[] };
        return res.entries.find((e) => e.id === session.id);
      });
      expect(entry.status).toBe("killed");
      expect(entry.stopReason).toBe("비용 상한 $0.5 초과로 중단 (추정 $0.60)");
      expect(entry.usage?.costUsd).toBeCloseTo(0.6, 4);
    } finally {
      process.env.PATH = old.path;
      if (old.home === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = old.home;
      if (old.check === undefined) delete process.env.RUNNER_BUDGET_CHECK_MS;
      else process.env.RUNNER_BUDGET_CHECK_MS = old.check;
      await capped.close();
    }
  });

  it("stops a Codex session whose tokens pass its cap and records them", async () => {
    const isWin = process.platform === "win32";
    const bin = path.join(scratch, "fakebin-codex");
    fs.mkdirSync(bin, { recursive: true });
    if (isWin) fs.writeFileSync(path.join(bin, "codex.cmd"), "@echo off\r\necho fake-codex\r\nset /p x=\r\n");
    else fs.writeFileSync(path.join(bin, "codex"), '#!/bin/sh\necho fake-codex\nread x\n', { mode: 0o755 });
    const codexHome = path.join(scratch, "codex-home");
    const old = { path: process.env.PATH, home: process.env.CODEX_HOME, check: process.env.RUNNER_BUDGET_CHECK_MS };
    process.env.PATH = `${bin}${path.delimiter}${old.path}`;
    process.env.CODEX_HOME = codexHome;
    process.env.RUNNER_BUDGET_CHECK_MS = "150";
    const capped = createRunnerServer({ ...config, dataDir: path.join(scratch, "codex-budget-data"), maxSessions: 2 });
    const url = `http://127.0.0.1:${await capped.listen()}/runner`;
    try {
      const r = await fetch(`${url}/sessions`, { method: "POST", headers: auth, body: JSON.stringify({ preset: "codex", cwd: scratch, allowOverlap: true, maxTokens: 10_000, handoff: false }) });
      expect(r.status).toBe(201);
      const { session } = (await r.json()) as { session: SessionInfo };
      const d = new Date();
      const dir = path.join(codexHome, "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "rollout-test.jsonl");
      const tc = (input: number, output: number) => JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: output } } } });
      fs.writeFileSync(file, [JSON.stringify({ type: "session_meta", payload: { cwd: scratch, timestamp: new Date().toISOString() } }), JSON.stringify({ type: "turn_context", payload: { model: "gpt-test" } }), tc(4000, 1000)].join("\n") + "\n");
      await new Promise((res) => setTimeout(res, 600));
      const live = (await (await fetch(`${url}/sessions`, { headers: auth })).json()) as { sessions: SessionInfo[] };
      expect(live.sessions.find((s) => s.id === session.id)?.status).toBe("running");
      fs.appendFileSync(file, `${tc(9000, 2000)}\n`);
      const entry = await until(async () => {
        const res = (await (await fetch(`${url}/worklog`, { headers: auth })).json()) as { entries: WorkLogEntry[] };
        return res.entries.find((e) => e.id === session.id);
      });
      expect(entry.status).toBe("killed");
      expect(entry.stopReason).toBe(`토큰 상한 ${(10_000).toLocaleString()} 초과로 중단 (${(11_000).toLocaleString()} 토큰)`);
      expect(entry.usage).toMatchObject({ inputTokens: 9000, outputTokens: 2000, priced: false });
    } finally {
      process.env.PATH = old.path;
      if (old.home === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = old.home;
      if (old.check === undefined) delete process.env.RUNNER_BUDGET_CHECK_MS;
      else process.env.RUNNER_BUDGET_CHECK_MS = old.check;
      await capped.close();
    }
  });

  it("lets a run-once Claude session run only the commands a person allowed", async () => {
    const isWin = process.platform === "win32";
    const bin = path.join(scratch, "argsbin");
    fs.mkdirSync(bin, { recursive: true });
    if (isWin) fs.writeFileSync(path.join(bin, "claude.cmd"), "@echo off\r\necho ARGS %*\r\n");
    else fs.writeFileSync(path.join(bin, "claude"), '#!/bin/sh\necho "ARGS $@"\n', { mode: 0o755 });
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${oldPath}`;
    try {
      const r = await post("/sessions", { preset: "claude-print", cwd: scratch, allowOverlap: true, prompt: "테스트 돌려줘", handoff: false, allowCommands: ["npm test", "npm test && npm publish"] });
      const { session } = (await r.json()) as { session: SessionInfo };
      const entry = await entryOf(session.id);
      const line = entry.tail.find((l) => l.startsWith("ARGS")) ?? "";
      expect(line).toContain('--allowedTools "Bash(npm test)"');
      expect(line).not.toContain("publish");
    } finally {
      process.env.PATH = oldPath;
    }
  });

  it("jobs waiting when the runner stopped start after it comes back", async () => {
    const dataDir = path.join(scratch, "restart-data");
    fs.mkdirSync(dataDir, { recursive: true });
    const job: QueuedJob = { id: "left1", req: { preset: "custom", command: "echo back", cwd: scratch, allowOverlap: true, name: "남은 일" }, queuedAt: 1, waiting: null };
    fs.writeFileSync(path.join(dataDir, "queue.json"), JSON.stringify([job]));
    const again = createRunnerServer({ ...config, dataDir, maxSessions: 2 });
    const url = `http://127.0.0.1:${await again.listen()}/runner`;
    try {
      const started = await until(async () => {
        const res = (await (await fetch(`${url}/sessions`, { headers: auth })).json()) as { sessions: SessionInfo[] };
        return res.sessions.find((s) => s.name === "남은 일");
      });
      expect(started.cwd).toBe(scratch);
      expect(JSON.parse(fs.readFileSync(path.join(dataDir, "queue.json"), "utf8"))).toEqual([]);
    } finally {
      await again.close();
    }
  });
});
