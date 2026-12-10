import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRunnerServer } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";
import type { HandoffProject, WorkLogEntry } from "../src/protocol.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-handoff-srv-"));
const proj = path.join(scratch, "proj");
const api = path.join(proj, "api");
const plain = path.join(scratch, "plain");
fs.mkdirSync(api, { recursive: true });
fs.mkdirSync(plain);

/** Stands in for an AI that ends its answer with a record. */
const speaker = path.join(scratch, "speak.mjs");
fs.writeFileSync(
  speaker,
  ['console.log("환불 계산을 고쳤습니다.");', 'console.log("HANDOFF_BEGIN");', 'console.log("제목: 환불 계산 수정");', 'console.log("한 일:");', 'console.log("- 내림으로 통일");', 'console.log("남은 일:");', 'console.log("- 쿠폰 환불");', 'console.log("HANDOFF_END");'].join("\n"),
  "utf8",
);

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

describe("handoff records from a running runner", () => {
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  const auth = { authorization: "Bearer test-token", "content-type": "application/json" };
  const get = async <T>(route: string) => (await (await fetch(`${base}${route}`, { headers: auth })).json()) as T;
  const post = (route: string, body: unknown) => fetch(`${base}${route}`, { method: "POST", headers: auth, body: JSON.stringify(body) });

  async function runAndWait(body: Record<string, unknown>): Promise<WorkLogEntry> {
    const r = await post("/sessions", body);
    expect(r.status).toBe(201);
    const { session } = (await r.json()) as { session: { id: string } };
    const end = Date.now() + 15_000;
    for (;;) {
      const { entries } = await get<{ entries: WorkLogEntry[] }>("/worklog");
      const hit = entries.find((e) => e.id === session.id);
      if (hit) return hit;
      if (Date.now() > end) throw new Error("session did not finish");
      await new Promise((res) => setTimeout(res, 100));
    }
  }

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

  it("a project that has not opted in has no records and gets no file", async () => {
    expect(await get<{ projects: HandoffProject[] }>(`/handoffs?cwd=${encodeURIComponent(api)}`)).toEqual({ projects: [], conversations: { sessions: 0, wrote: 0 } });
    await runAndWait({ preset: "custom", command: `node "${speaker}"`, cwd: plain });
    expect(fs.existsSync(path.join(plain, ".devhub"))).toBe(false);
    expect(fs.existsSync(path.join(scratch, ".devhub"))).toBe(false);
  });

  it("opting in needs a folder inside the root", async () => {
    expect((await post("/handoffs/init", {})).status).toBe(400);
    expect((await post("/handoffs/init", { cwd: path.dirname(scratch) })).status).toBe(403);
    const r = await post("/handoffs/init", { cwd: proj });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ projects: [{ root: proj, entries: [] }] });
    expect(fs.existsSync(path.join(proj, ".devhub", "README.md"))).toBe(true);
  });

  it("a session in a subfolder leaves its record in the project, out of the work log's output", async () => {
    const entry = await runAndWait({ preset: "custom", command: `node "${speaker}"`, cwd: api, name: "환불" });
    expect(entry.tail.join("\n")).toContain("환불 계산을 고쳤습니다.");
    expect(entry.tail.join("\n")).not.toContain("HANDOFF_BEGIN");
    expect(entry.tail.join("\n")).not.toContain("쿠폰 환불");

    const { projects } = await get<{ projects: HandoffProject[] }>(`/handoffs?cwd=${encodeURIComponent(api)}`);
    expect(projects).toHaveLength(1);
    expect(projects[0].root).toBe(proj);
    expect(projects[0].entries).toHaveLength(1);
    expect(projects[0].entries[0]).toMatchObject({ title: "환불 계산 수정", folder: "api", source: "agent", done: ["내림으로 통일"], next: ["쿠폰 환불"] });
    expect(fs.readdirSync(path.join(proj, ".devhub", "handoffs"))).toEqual([`${projects[0].entries[0].id}.md`]);
    // Without a folder, the list covers every project the runner has worked in.
    expect((await get<{ projects: HandoffProject[] }>("/handoffs")).projects.map((p) => p.root)).toEqual([proj]);
  });

  it("a session asked to leave no record leaves none", async () => {
    await runAndWait({ preset: "custom", command: `node "${speaker}"`, cwd: api, handoff: false });
    expect(fs.readdirSync(path.join(proj, ".devhub", "handoffs"))).toHaveLength(1);
  });
});
