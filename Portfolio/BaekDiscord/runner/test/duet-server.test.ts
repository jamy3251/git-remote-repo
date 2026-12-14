import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRunnerServer } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";
import type { DuetErrand } from "../src/protocol.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-duet-srv-"));
const proj = path.join(scratch, "shop");
fs.mkdirSync(proj, { recursive: true });
const sh = (...a: string[]) => execFileSync("git", a, { cwd: proj, windowsHide: true });
sh("init", "-q", "-b", "main");
fs.writeFileSync(path.join(proj, "math.js"), "export const add = (a, b) => a + b;\n");
sh("add", "-A");
sh("-c", "user.name=정모", "-c", "user.email=x@example.invalid", "commit", "-q", "-m", "first");

// A finished errand and a running one, as the duet file keeps them; the finished one left a change.
const errand = (id: string, state: DuetErrand["state"]): DuetErrand => ({
  id,
  root: proj,
  project: "shop",
  goal: "multiply 추가",
  by: "정모",
  startedAt: Date.now() - 60_000,
  endedAt: state === "done" ? Date.now() : null,
  state,
  budgetUsd: null,
  spentUsd: 0.02,
  confirmPlan: false,
  tasks: { total: 1, done: state === "done" ? 1 : 0, running: 0, failed: 0 },
  log: [],
  seen: [],
});
fs.mkdirSync(path.join(scratch, ".data"), { recursive: true });
fs.writeFileSync(path.join(scratch, ".data", "duet.json"), JSON.stringify({ away: null, errands: [errand("du-aaaaaaaa", "done"), errand("du-bbbbbbbb", "running")], checkpoints: [] }));
fs.appendFileSync(path.join(proj, "math.js"), "export const multiply = (a, b) => a * b;\n");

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
  notify: { webhook: null, telegramToken: null, telegramChatId: null, kakaoRestKey: null, kakaoClientSecret: null, kakaoTokenFile: path.join(scratch, "kakao.json"), digestMin: 0, events: [], linkUrl: null },
  supervisor: { enabled: false, defaultPolicy: "assist", intervalMs: 100_000, brain: "heuristic", brainModel: null, apiKey: null, cliTimeoutMs: 1000, notifyWebhook: null },
};

describe("a finished errand's result as a change report", () => {
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  const auth = { authorization: "Bearer test-token", "content-type": "application/json" };
  const post = (route: string, headers: Record<string, string> = {}) => fetch(`${base}${route}`, { method: "POST", headers: { ...auth, ...headers }, body: "{}" });

  beforeAll(async () => {
    vi.spyOn(process, "cwd").mockReturnValue(scratch);
    runner = createRunnerServer(config);
    base = `http://127.0.0.1:${await runner.listen()}/runner`;
  });

  afterAll(async () => {
    await runner.close();
    vi.restoreAllMocks();
    try {
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 25, retryDelay: 200 });
    } catch {
      /* the OS temp cleanup takes it */
    }
  });

  it("refuses an AI, a running errand and an unknown one; makes one report, once, from what was left", async () => {
    expect((await post("/duet/errands/du-aaaaaaaa/report", { "x-devhub-via": "mcp" })).status).toBe(400);
    expect((await post("/duet/errands/du-bbbbbbbb/report")).status).toBe(409);
    expect((await post("/duet/errands/du-cccccccc/report")).status).toBe(404);

    const r = await post("/duet/errands/du-aaaaaaaa/report");
    expect(r.status).toBe(201);
    const body = (await r.json()) as { report: { id: string; title: string; files: number }; errand: DuetErrand };
    expect(body.report.title).toBe("multiply 추가");
    expect(body.report.files).toBe(1);
    expect(body.errand.reportId).toBe(body.report.id);
    expect(fs.existsSync(path.join(proj, ".devhub", "reports", body.report.id, "index.html"))).toBe(true);
    // Nothing was committed: the report waits for consent.
    expect(execFileSync("git", ["log", "--oneline"], { cwd: proj, encoding: "utf8" }).trim().split("\n")).toHaveLength(1);

    expect((await post("/duet/errands/du-aaaaaaaa/report")).status).toBe(400);
  });
});
