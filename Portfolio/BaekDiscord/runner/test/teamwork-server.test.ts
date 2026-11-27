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
    fs.rmSync(scratch, { recursive: true, force: true });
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
    expect(entry.worktree).toMatchObject({ state: "kept", branch: expect.stringMatching(/^devhub\//), original: path.join(repo, "app") });
    expect(entry.git?.files).toEqual(["app/a.txt"]);
    expect(fs.readFileSync(path.join(repo, "app", "a.txt"), "utf8")).toBe("one\n");

    const applied = (await (await post(`/worktrees/${session.id}/apply`)).json()) as { entry: WorkLogEntry };
    expect(applied.entry.worktree?.state).toBe("applied");
    expect(fs.readFileSync(path.join(repo, "app", "a.txt"), "utf8")).toBe("from worktree\n");
    expect((await post(`/worktrees/${session.id}/apply`)).status).toBe(400);
    expect((await post("/worktrees/nope/discard")).status).toBe(404);
  });
});
