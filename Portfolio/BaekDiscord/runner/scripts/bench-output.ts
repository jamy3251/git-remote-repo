/**
 * Output flood measurement (TODOS: "세션 출력이 폭주할 때 러너 메모리와 지연"): one session prints MB of
 * text as fast as it can while two dashboards watch it, one that reads normally and one whose socket is
 * not read at all (a phone on a dead line). Reports the runner's memory peak, event-loop lag and what
 * each client got.
 *
 *   npm run bench:output -- [MB=40]
 *   RUNNER_OUTPUT_BACKLOG=1e15 npm run bench:output   (the cap off, for comparison)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { createRunnerServer, OUTPUT_BACKLOG_MAX } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";

const MB = Number(process.argv[2] ?? 40) || 40;
const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "devhub-bench-")));
fs.writeFileSync(
  path.join(scratch, "flood.mjs"),
  `const line = "x".repeat(118) + "\\r\\n"; const chunk = line.repeat(512); let left = ${MB} * 1024 * 1024;
function go() { while (left > 0) { left -= chunk.length; if (!process.stdout.write(chunk)) return process.stdout.once("drain", go); } process.stdout.write("\\r\\nFLOOD-END\\r\\n"); setTimeout(() => process.exit(0), 300); }
go();`,
);

const config: RunnerConfig = {
  host: "127.0.0.1",
  port: 0,
  tunnelPort: 0,
  tunnelIdleMs: 60 * 60_000,
  tunnelMaxMs: 0,
  token: "bench-token",
  cwdRoot: scratch,
  maxSessions: 4,
  historyBytes: 256 * 1024,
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

process.env.DOCTOR = "off";
const runner = createRunnerServer(config);
const port = await runner.listen();
const base = `http://127.0.0.1:${port}/runner`;
const auth = { authorization: "Bearer bench-token", "content-type": "application/json" };

function client(slow: boolean) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/runner/ws?token=bench-token`);
  const st = { bytes: 0, end: false, skipNote: false, firstAt: 0, endAt: 0, ws };
  ws.on("message", (raw) => {
    const m = JSON.parse(raw.toString()) as { type: string; data?: string };
    if (m.type !== "output" || !m.data) return;
    if (!st.firstAt) st.firstAt = Date.now();
    st.bytes += m.data.length;
    if (m.data.includes("건너뛰었습니다")) st.skipNote = true;
    if (m.data.includes("FLOOD-END")) {
      st.end = true;
      st.endAt = Date.now();
    }
  });
  const ready = new Promise<void>((r) => ws.once("open", () => r()));
  return { st, ready, slow };
}

const fast = client(false);
const slow = client(true);
await Promise.all([fast.ready, slow.ready]);

const res = await fetch(`${base}/sessions`, { method: "POST", headers: auth, body: JSON.stringify({ preset: "custom", command: `"${process.execPath}" "${path.join(scratch, "flood.mjs")}"`, cwd: scratch, name: "flood", handoff: false, mode: "pty" }) });
const { session } = (await res.json()) as { session: { id: string } };
for (const c of [fast, slow]) c.st.ws.send(JSON.stringify({ type: "attach", id: session.id }));
await new Promise((r) => setTimeout(r, 50));
// the slow one stops reading: everything the runner sends it piles up on the runner's side
(slow.st.ws as unknown as { _socket: { pause(): void } })._socket.pause();

const started = Date.now();
let peakRss = process.memoryUsage().rss;
let maxLag = 0;
let last = Date.now();
const sampler = setInterval(() => {
  const now = Date.now();
  maxLag = Math.max(maxLag, now - last - 50);
  last = now;
  peakRss = Math.max(peakRss, process.memoryUsage().rss);
}, 50);
const rss0 = process.memoryUsage().rss;

const deadline = Date.now() + 180_000;
while (!fast.st.end && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
const sec = (Date.now() - started) / 1000;
clearInterval(sampler);
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)}MB`;
console.log(
  JSON.stringify(
    {
      floodMB: MB,
      backlogCap: OUTPUT_BACKLOG_MAX >= 1e12 ? "off" : mb(OUTPUT_BACKLOG_MAX),
      seconds: Number(sec.toFixed(1)),
      throughputMBps: Number((fast.st.bytes / 1024 / 1024 / sec).toFixed(1)),
      fastClient: { got: mb(fast.st.bytes), sawEnd: fast.st.end },
      rssStart: mb(rss0),
      rssPeak: mb(peakRss),
      rssGrowth: mb(peakRss - rss0),
      maxEventLoopLagMs: maxLag,
      platform: `${process.platform} node ${process.version}`,
    },
    null,
    1,
  ),
);
// let the slow one read now: it should get a gap note, not the whole flood
(slow.st.ws as unknown as { _socket: { resume(): void } })._socket.resume();
for (let i = 0; i < 50 && !slow.st.skipNote; i++) await new Promise((r) => setTimeout(r, 500));
console.log(JSON.stringify({ slowClientAfterResume: { got: mb(slow.st.bytes), sawSkipNote: slow.st.skipNote } }));
for (const c of [fast, slow]) c.st.ws.close();
await runner.close();
try {
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
} catch {
  /* Windows may keep it busy a moment */
}
process.exit(0);
