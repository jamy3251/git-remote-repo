import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRunnerServer } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-control-srv-"));
const proj = path.join(scratch, "shop");
fs.mkdirSync(proj, { recursive: true });
const sh = (...args: string[]) => execFileSync("git", args, { cwd: proj, encoding: "utf8", windowsHide: true }).trim();
sh("init", "-q", "-b", "main");
sh("config", "user.name", "Alice");
sh("config", "user.email", "a@example.com");
fs.writeFileSync(path.join(proj, "a.ts"), "export const a = 1;\n");
sh("add", "-A");
sh("commit", "-q", "-m", "init");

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

describe("control routes on a running runner", () => {
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  const auth = { authorization: "Bearer test-token", "content-type": "application/json" };
  const send = (method: string, route: string, body?: unknown, extra: Record<string, string> = {}) => fetch(`${base}${route}`, { method, headers: { ...auth, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });

  beforeAll(async () => {
    runner = createRunnerServer(config);
    base = `http://127.0.0.1:${await runner.listen()}/runner`;
  });
  afterAll(async () => {
    await runner.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  it("freezing refuses new sessions until resumed", async () => {
    expect((await send("POST", "/control/freeze", { reason: "점검" })).status).toBe(200);
    const o = (await (await send("GET", "/control")).json()) as { overview: { frozen: boolean; actions: Array<{ text: string }> } };
    expect(o.overview.frozen).toBe(true);
    const r = await send("POST", "/sessions", { preset: "shell", cwd: proj });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error?: string }).error ?? "").toMatch(/전체 멈춤/);
    // An AI over MCP cannot lift it.
    expect((await send("POST", "/control/resume", {}, { "x-devhub-via": "mcp" })).status).toBe(400);
    expect((await send("POST", "/control/resume", {})).status).toBe(200);
  });

  it("report: made, read as a locked-down page, AI may comment but not approve", async () => {
    fs.writeFileSync(path.join(proj, "a.ts"), "export const a = 2;\n");
    const r = (await (await send("POST", "/reports", { cwd: proj, title: "a를 2로" })).json()) as { report: { id: string; author: string } };
    expect(r.report.author).toBe("Alice");
    const page = await send("GET", `/reports/${r.report.id}/html?cwd=${encodeURIComponent(proj)}`);
    expect(page.headers.get("content-type")).toMatch(/text\/html/);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(await page.text()).toContain("a를 2로");
    const ai = await send("POST", `/reports/${r.report.id}/review`, { cwd: proj, verdict: "approve", who: "Codex" }, { "x-devhub-via": "mcp" });
    expect(ai.status).toBe(400);
    const c = await send("POST", `/reports/${r.report.id}/review`, { cwd: proj, verdict: "comment", note: "확인", who: "Codex" }, { "x-devhub-via": "mcp" });
    const body = (await c.json()) as { report: { reviews: Array<{ by: string; kind: string }> } };
    expect(body.report.reviews[0]).toMatchObject({ by: "AI · Codex", kind: "ai" });
    const list = (await (await send("GET", "/reports")).json()) as { reports: unknown[] };
    expect(list.reports.length).toBe(1);
  });
});
