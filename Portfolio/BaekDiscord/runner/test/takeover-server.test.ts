import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRunnerServer } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";
import { claudeProjectSlug } from "../src/takeover.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-takeover-srv-"));
const root = path.join(scratch, "root");
const proj = path.join(root, "shop");
const outside = path.join(scratch, "outside");
fs.mkdirSync(proj, { recursive: true });
fs.mkdirSync(outside, { recursive: true });
const claudeHome = path.join(scratch, "claude");
const conv = (id: string, cwd: string, text: string) => {
  const dir = path.join(claudeHome, "projects", claudeProjectSlug(cwd));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${id}.jsonl`),
    [
      { type: "user", sessionId: id, cwd, message: { role: "user", content: text } },
      { type: "assistant", sessionId: id, cwd, message: { role: "assistant", content: [{ type: "text", text: "하는 중" }] } },
    ]
      .map((r) => JSON.stringify(r))
      .join("\n") + "\n",
  );
};
const IN = "aaaaaaaa-1111-2222-3333-444444444444";
const OUT = "bbbbbbbb-1111-2222-3333-444444444444";
conv(IN, proj, "쿠폰 넣어줘");
conv(OUT, outside, "밖의 일");

const config: RunnerConfig = {
  host: "127.0.0.1",
  port: 0,
  tunnelPort: 0,
  tunnelIdleMs: 60 * 60_000,
  tunnelMaxMs: 0,
  token: "test-token",
  cwdRoot: root,
  maxSessions: 2,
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

describe("takeover routes", () => {
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  const auth = { authorization: "Bearer test-token", "content-type": "application/json" };
  const prevHome = process.env.CLAUDE_CONFIG_DIR;
  const prevCodex = process.env.CODEX_HOME;

  beforeAll(async () => {
    process.env.CLAUDE_CONFIG_DIR = claudeHome;
    process.env.CODEX_HOME = path.join(scratch, "codex");
    vi.spyOn(process, "cwd").mockReturnValue(root);
    runner = createRunnerServer(config);
    base = `http://127.0.0.1:${await runner.listen()}/runner`;
  });
  afterAll(async () => {
    await runner.close();
    vi.restoreAllMocks();
    if (prevHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prevHome;
    if (prevCodex === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevCodex;
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  });

  it("lists only conversations in folders the runner may open, and prepares a brief", async () => {
    const list = (await (await fetch(`${base}/conversations`, { headers: auth })).json()) as { conversations: { id: string }[] };
    expect(list.conversations.map((c) => c.id)).toEqual([IN]);
    const dry = (await (await fetch(`${base}/takeover`, { method: "POST", headers: auth, body: JSON.stringify({ agent: "claude", id: IN, target: "codex", dryRun: true }) })).json()) as { plan: { preset: string; initialMessage: string }; brief: string };
    expect(dry.plan.preset).toBe("codex");
    expect(dry.plan.initialMessage).toMatch(/이어받습니다/);
    expect(dry.brief).toContain("쿠폰 넣어줘");
    // a conversation outside the runner's root cannot be taken over
    const out = await fetch(`${base}/takeover`, { method: "POST", headers: auth, body: JSON.stringify({ agent: "claude", id: OUT, dryRun: true }) });
    expect(out.status).toBeGreaterThanOrEqual(400);
    expect((await fetch(`${base}/takeover`, { method: "POST", headers: auth, body: JSON.stringify({ agent: "gpt", id: IN }) })).status).toBe(400);
    const hist = (await (await fetch(`${base}/conversations/claude/${IN}`, { headers: auth })).json()) as { turns: { role: string; text: string }[] };
    expect(hist.turns).toEqual([
      { role: "user", text: "쿠폰 넣어줘" },
      { role: "assistant", text: "하는 중" },
    ]);
    expect((await fetch(`${base}/conversations/claude/${OUT}`, { headers: auth })).status).toBeGreaterThanOrEqual(400);
  });
});
