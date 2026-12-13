import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRunnerServer } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";
import type { HandoffProject, WorkLogEntry } from "../src/protocol.js";

/** Windows can hold a just-closed terminal's folder for a while; a temp folder left behind is not a failure. */
function cleanup(d: string): void {
  try {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 25, retryDelay: 200 });
  } catch {
    /* the OS temp cleanup takes it */
  }
}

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
    cleanup(scratch);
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

describe("closing a conversation after it leaves its record (wrap-up)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-wrapup-"));
  const proj2 = path.join(dir, "proj");
  const loose = path.join(dir, "loose");
  fs.mkdirSync(path.join(proj2, ".devhub", "handoffs"), { recursive: true });
  fs.mkdirSync(loose);
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  // An interactive "claude": writes the record file it is told about, unless told to stay quiet.
  fs.writeFileSync(
    path.join(bin, "fake.mjs"),
    String.raw`import fs from "node:fs";
const quiet = process.argv.includes("quiet");
let buf = "";
console.log("ready");
process.stdin.on("data", (d) => {
  buf += d.toString();
  const m = /handoffs[\\/]([^\s\\/]+?\.md)/.exec(buf);
  if (m && !quiet) {
    fs.writeFileSync(process.cwd() + "/.devhub/handoffs/" + m[1], ["---", "title: wrapped", "---", "- done"].join(String.fromCharCode(10)));
    console.log("wrote");
    buf = "";
  }
});
`,
  );
  if (process.platform === "win32") fs.writeFileSync(path.join(bin, "claude.cmd"), `@"${process.execPath}" "%~dp0fake.mjs" %*\r\n`);
  else fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/fake.mjs" "$@"\n`, { mode: 0o755 });

  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  const oldPath = process.env.PATH;
  const auth = { authorization: "Bearer test-token", "content-type": "application/json" };
  const post = (route: string, body: unknown) => fetch(`${base}${route}`, { method: "POST", headers: auth, body: JSON.stringify(body) });
  const ended = async (id: string) => ((await (await fetch(`${base}/worklog`, { headers: auth })).json()) as { entries: Array<{ id: string }> }).entries.some((e) => e.id === id);
  const status = async (id: string) => ((await (await fetch(`${base}/sessions`, { headers: auth })).json()) as { sessions: Array<{ id: string; status: string }> }).sessions.find((s) => s.id === id)?.status;
  async function start(cwd: string, args = ""): Promise<string> {
    const r = await post("/sessions", { preset: "custom", command: `claude ${args}`.trim(), cwd, handoff: false });
    expect(r.status).toBe(201);
    return ((await r.json()) as { session: { id: string } }).session.id;
  }
  async function until(fn: () => Promise<boolean>, ms = 15_000) {
    const end = Date.now() + ms;
    while (!(await fn())) {
      if (Date.now() > end) throw new Error("timed out");
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  beforeAll(async () => {
    process.env.PATH = `${bin}${path.delimiter}${oldPath}`;
    process.env.RUNNER_WRAPUP_MS = "3000";
    runner = createRunnerServer({ ...config, cwdRoot: dir, dataDir: path.join(dir, ".data") });
    base = `http://127.0.0.1:${await runner.listen()}/runner`;
  });
  afterAll(async () => {
    await runner.close();
    process.env.PATH = oldPath;
    delete process.env.RUNNER_WRAPUP_MS;
    cleanup(dir);
  });

  it("asks for the record, and closes once the file is there", async () => {
    const id = await start(proj2);
    await new Promise((r) => setTimeout(r, 800));
    const r = (await (await post(`/sessions/${id}/wrapup`, {})).json()) as { mode: string; file: string };
    expect(r.mode).toBe("asked");
    expect(r.file).toContain(id);
    await until(async () => (await ended(id)));
    expect(fs.readFileSync(r.file, "utf8")).toContain("title: wrapped");
  });

  it("closes without a record when none comes in time, and at once where no records are kept", async () => {
    const quiet = await start(proj2, "quiet");
    await new Promise((r) => setTimeout(r, 800));
    expect(((await (await post(`/sessions/${quiet}/wrapup`, {})).json()) as { mode: string }).mode).toBe("asked");
    await until(async () => (await ended(quiet)));
    const other = await start(loose);
    expect(((await (await post(`/sessions/${other}/wrapup`, {})).json()) as { mode: string }).mode).toBe("closed");
    await until(async () => (await ended(other)), 5000);
  });
});
