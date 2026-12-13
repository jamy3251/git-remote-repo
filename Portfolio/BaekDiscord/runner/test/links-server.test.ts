import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { createRunnerServer } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";
import type { ServerMessage, SessionInfo, SessionLink } from "../src/protocol.js";

/**
 * Two stand-ins for an AI conversation: a program named `claude` that, like the real one, reads keys
 * raw, takes Enter as "send", and answers a moment later. Its answer says whether the message it got
 * carried the other one's answer.
 */
const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "devhub-links-")));
const win = process.platform === "win32";
fs.writeFileSync(
  path.join(scratch, "fake.mjs"),
  `import path from "node:path";
const me = path.basename(process.cwd());
process.stdin.setRawMode?.(true);
let buf = "";
process.stdin.on("data", (d) => {
  for (const ch of d.toString("utf8")) {
    if (ch === "\\u0003") process.exit(0);
    if (ch !== "\\r") { buf += ch; continue; }
    const peer = /REPLY-[a-z]+/.test(buf) ? "yes" : "no";
    buf = "";
    setTimeout(() => process.stdout.write("\\r\\nREPLY-" + me + " saw-peer=" + peer + "\\r\\n"), 60);
  }
});
process.stdout.write("ready-" + me + "\\r\\n");
`,
);
const bin = path.join(scratch, win ? "claude.cmd" : "claude");
fs.writeFileSync(bin, win ? `@"${process.execPath}" "%~dp0fake.mjs" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/fake.mjs" "$@"\n`, { mode: 0o755 });
for (const d of ["alpha", "beta", "gamma", "delta", "omega"]) fs.mkdirSync(path.join(scratch, d));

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
  linkQuietMs: 400,
  dataDir: path.join(scratch, ".data"),
  notify: { webhook: null, telegramToken: null, telegramChatId: null, kakaoRestKey: null, kakaoClientSecret: null, kakaoTokenFile: path.join(scratch, "kakao.json"), digestMin: 0, events: [], linkUrl: null },
  supervisor: { enabled: false, defaultPolicy: "assist", intervalMs: 100_000, brain: "heuristic", brainModel: null, apiKey: null, cliTimeoutMs: 1000, notifyWebhook: null },
};

describe("links between conversations (server)", () => {
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  let port = 0;
  const auth = { authorization: "Bearer test-token", "content-type": "application/json" };
  const post = (route: string, body: unknown = {}) => fetch(`${base}${route}`, { method: "POST", headers: auth, body: JSON.stringify(body) });
  const get = async <T>(route: string) => {
    const r = await fetch(`${base}${route}`, { headers: auth });
    // The runner allows 240 requests a minute per client; polling a slow turn can reach it.
    if (r.status === 429) throw new Error("rate_limited");
    return (await r.json()) as T;
  };
  const output = async (id: string) => (await get<{ lines: string[] }>(`/sessions/${id}/output?lines=200`)).lines.join("\n");
  async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, ms = 15_000): Promise<T> {
    const end = Date.now() + ms;
    let last: unknown = null;
    for (;;) {
      let wait = 300;
      try {
        const v = await read();
        if (ok(v)) return v;
        last = v;
      } catch (e) {
        if ((e as Error).message !== "rate_limited") throw e;
        last = "rate_limited";
        wait = 2000;
      }
      if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(last).slice(0, 600)}`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  async function start(dir: string): Promise<SessionInfo> {
    const r = await post("/sessions", { preset: "custom", command: `"${bin}"`, cwd: path.join(scratch, dir), name: dir, handoff: false });
    const { session } = (await r.json()) as { session: SessionInfo };
    await until(
      () => output(session.id),
      (o) => o.includes(`ready-${dir}`),
    );
    return session;
  }

  beforeAll(async () => {
    runner = createRunnerServer(config);
    port = await runner.listen();
    base = `http://127.0.0.1:${port}/runner`;
  });

  afterAll(async () => {
    await runner.close();
    try {
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      /* Windows keeps a folder busy for a moment after its process is killed; the temp folder is left */
    }
  });

  it("refuses what cannot be joined", async () => {
    expect((await post("/links", {})).status).toBe(400);
    expect((await post("/links", { from: "nope1234", to: "nope5678" })).status).toBe(400);
    expect((await post("/links/nope1234/pause")).status).toBe(404);
    expect(await get("/links")).toEqual({ links: [] });
  });

  it("an answer of one conversation becomes the next message of the other, and comes back", async () => {
    const a = await start("alpha");
    const b = await start("beta");
    expect(a).toMatchObject({ agent: "claude", interactive: true });

    // A dashboard hears about every step as it happens.
    const seen: SessionLink[][] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/runner/ws?token=test-token`);
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString()) as ServerMessage;
      if (m.type === "links") seen.push(m.links);
    });
    await new Promise((r) => ws.once("open", r));

    const made = await post("/links", { from: a.id, to: b.id, both: true, maxTurns: 2, note: "시험" });
    expect(made.status).toBe(200);
    expect((await post("/links", { from: b.id, to: a.id })).status).toBe(400);

    await post(`/sessions/${a.id}/input`, { data: "사람이 한 말\r" });
    const { links } = await until(
      () => get<{ links: SessionLink[] }>("/links"),
      (r) => r.links[0]?.status === "ended",
    );
    expect(links[0]).toMatchObject({ turns: 2, maxTurns: 2 });
    expect(links[0].endReason).toContain("2번");
    expect(links[0].log.map((m) => [m.from, m.to, m.state])).toEqual([
      [a.id, b.id, "sent"],
      [b.id, a.id, "sent"],
    ]);
    expect(links[0].log[0].text).toContain("REPLY-alpha saw-peer=no");
    // Each got the other's answer as a message and answered it.
    expect(await until(() => output(b.id), (o) => o.includes("REPLY-beta saw-peer=yes"))).toBeTruthy();
    expect(await until(() => output(a.id), (o) => o.includes("REPLY-alpha saw-peer=yes"))).toBeTruthy();
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(seen[seen.length - 1][0].status).toBe("ended");
    ws.close();

    // Ended links stop passing answers; removing the session removes the link.
    const before = (await output(b.id)).split("REPLY-beta").length;
    await post(`/sessions/${a.id}/input`, { data: "한 번 더\r" });
    await new Promise((r) => setTimeout(r, 1200));
    expect((await output(b.id)).split("REPLY-beta").length).toBe(before);
    await post(`/sessions/${a.id}/kill`);
    await post(`/sessions/${b.id}/kill`);
  }, 40_000);

  it("a room of three passes the turn around through real terminals", async () => {
    const g = await start("gamma");
    const d = await start("delta");
    const o = await start("omega");
    expect((await post("/links", { members: [g.id, d.id] })).status).toBe(400);
    const made = await post("/links", { members: [g.id, d.id, o.id], maxTurns: 3, note: "셋이 검토" });
    expect(made.status).toBe(200);
    await post(`/sessions/${g.id}/input`, { data: "시작\r" });
    const { links } = await until(
      () => get<{ links: SessionLink[] }>("/links"),
      (r) => r.links.find((l) => l.members)?.status === "ended",
      // Three turns through three real terminals: slow when the whole suite runs terminals at once.
      45_000,
    );
    const room = links.find((l) => l.members)!;
    expect(room.log.map((m) => [m.from, m.to])).toEqual([
      [g.id, d.id],
      [d.id, o.id],
      [o.id, g.id],
    ]);
    expect(await until(() => output(o.id), (x) => x.includes("REPLY-omega saw-peer=yes"))).toBeTruthy();
    for (const s of [g, d, o]) await post(`/sessions/${s.id}/kill`);
  }, 90_000);
});
