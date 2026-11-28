import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRunnerServer } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";
import type { Catchup, PmProject, WorkLogEntry } from "../src/protocol.js";
import { PM_AUTHOR, proposeMemory } from "../src/memory.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-pm-srv-"));
const proj = path.join(scratch, "shop");
const plain = path.join(scratch, "plain");
fs.mkdirSync(path.join(proj, "api"), { recursive: true });
fs.mkdirSync(plain, { recursive: true });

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

describe("PM routes on a running runner", () => {
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  const auth = { authorization: "Bearer test-token", "content-type": "application/json" };
  const get = async <T>(route: string) => (await (await fetch(`${base}${route}`, { headers: auth })).json()) as T;
  const send = (method: string, route: string, body: unknown) => fetch(`${base}${route}`, { method, headers: auth, body: JSON.stringify(body) });
  const until = async <T>(fn: () => Promise<T | undefined>, ms = 15_000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error("timeout");
      await new Promise((r) => setTimeout(r, 150));
    }
  };

  beforeAll(async () => {
    runner = createRunnerServer(config);
    base = `http://127.0.0.1:${await runner.listen()}/runner`;
  });
  afterAll(async () => {
    await runner.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  it("starts a PM with a brief to fill in, and saves the person's edit", async () => {
    expect((await get<{ projects: PmProject[] }>(`/pm?cwd=${encodeURIComponent(proj)}`)).projects).toEqual([]);
    const r = await send("POST", "/pm/init", { cwd: proj });
    expect(r.status).toBe(200);
    const { project } = (await r.json()) as { project: PmProject };
    expect(project).toMatchObject({ root: proj, name: "shop", tasks: [], proposals: [], decisions: [] });
    expect(project.brief).toContain("## 목표");
    // Listed right away, before any session ran there.
    expect((await get<{ projects: PmProject[] }>("/pm")).projects.map((p) => p.root)).toEqual([proj]);
    expect((await send("PUT", "/pm/brief", { root: proj, brief: "## 목표\n- 결제 오류 줄이기" })).status).toBe(200);
    expect(fs.readFileSync(path.join(proj, ".devhub", "brief.md"), "utf8")).toBe("## 목표\n- 결제 오류 줄이기");
    // A folder inside the project finds the same PM.
    expect((await get<{ projects: PmProject[] }>(`/pm?cwd=${encodeURIComponent(path.join(proj, "api"))}`)).projects.map((p) => p.root)).toEqual([proj]);
  });

  it("refuses a folder without a brief, and unknown proposals", async () => {
    expect((await send("PUT", "/pm/brief", { root: plain, brief: "x" })).status).toBe(404);
    expect((await send("PUT", "/pm/brief", { root: path.join(proj, "api"), brief: "x" })).status).toBe(404);
    expect((await send("POST", "/pm/proposals/nope/start", { root: proj })).status).toBe(404);
    expect((await send("POST", "/pm/decisions/nope/decide", { root: proj, chosen: "a" })).status).toBe(404);
  });

  it("wakes up when a session in the project ends, and says when it has no engine to think with", async () => {
    const r = await send("POST", "/sessions", { preset: "custom", command: "echo done", cwd: path.join(proj, "api"), name: "작업" });
    const { session } = (await r.json()) as { session: { id: string } };
    await until(async () => (await get<{ entries: WorkLogEntry[] }>("/worklog")).entries.find((e) => e.id === session.id));
    const p = await until(async () => (await get<{ projects: PmProject[] }>(`/pm?cwd=${encodeURIComponent(proj)}`)).projects.find((x) => x.error));
    expect(p.error).toMatch(/판단 엔진/);
    expect((await send("POST", "/pm/review", { root: proj })).status).toBe(202);
  });

  it("keeps team memory: the proposer cannot confirm, another can, and it shows in the catch-up", async () => {
    const r = await send("POST", "/pm/memory", { root: proj, kind: "rule", topic: "금액", text: "금액은 원 단위 정수" });
    expect(r.status).toBe(200);
    const { project } = (await r.json()) as { project: PmProject };
    const mine = project.memory.find((m) => m.text === "금액은 원 단위 정수")!;
    expect(mine).toMatchObject({ state: "proposed", proposedBy: project.me });
    const self = await send("POST", `/pm/memory/${mine.id}/confirm`, { root: proj });
    expect(self.status).toBe(400);
    expect(((await self.json()) as { error: string }).error).toMatch(/다른 사람/);
    // What the PM proposed, this person can confirm.
    const pmEntry = proposeMemory(proj, { kind: "fact", text: "결제는 api/pay에 있다" }, PM_AUTHOR);
    const ok = await send("POST", `/pm/memory/${pmEntry.id}/confirm`, { root: proj });
    expect(ok.status).toBe(200);
    const after = ((await ok.json()) as { project: PmProject }).project;
    expect(after.memory.find((m) => m.id === pmEntry.id)?.state).toBe("confirmed");
    expect((await send("POST", `/pm/memory/${mine.id}/reject`, { root: proj })).status).toBe(200);
    expect((await send("POST", "/pm/memory/nope/confirm", { root: proj })).status).toBe(404);
    expect((await send("POST", "/pm/memory", { root: proj, text: " " })).status).toBe(400);
    const c = await get<{ catchup: Catchup }>(`/catchup?since=${Date.now() - 60 * 60_000}`);
    expect(c.catchup.finished.some((f) => f.name === "작업")).toBe(true);
    expect(c.catchup.text).toContain("끝난 세션");
  });
});
