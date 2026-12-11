import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { createRunnerServer } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";
import type { ServerMessage } from "../src/protocol.js";

const cfg: RunnerConfig = {
  host: "127.0.0.1",
  dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "devhub-test-data-")),
  port: 0,
  tunnelPort: 0,
  tunnelIdleMs: 60 * 60_000,
  tunnelMaxMs: 0,
  token: "test-token",
  cwdRoot: path.resolve(os.tmpdir()),
  maxSessions: 4,
  historyBytes: 64 * 1024,
  compileTimeoutMs: 20_000,
  runTimeoutMaxMs: 30_000,
  outputCapBytes: 64 * 1024,
  allowedOrigins: ["http://localhost:3000"],
  webProxy: null,
  dashboardPath: "/control",
  hooks: false,
  supervisor: {
    enabled: false,
    defaultPolicy: "assist",
    intervalMs: 100_000,
    brain: "heuristic",
    brainModel: null,
    apiKey: null,
    cliTimeoutMs: 1000,
    notifyWebhook: null,
  },
};

let runner: ReturnType<typeof createRunnerServer>;
let port = 0;
const base = () => `http://127.0.0.1:${port}`;

beforeAll(async () => {
  runner = createRunnerServer(cfg);
  port = await runner.listen();
});

afterAll(async () => {
  await runner.close();
});

function connect(token = cfg.token): Promise<{ ws: WebSocket; next: (pred: (m: ServerMessage) => boolean, ms?: number) => Promise<ServerMessage>; send: (m: unknown) => void }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/runner/ws?token=${token}`);
    const queue: ServerMessage[] = [];
    const waiters: Array<{ pred: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }> = [];
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString()) as ServerMessage;
      const i = waiters.findIndex((w) => w.pred(m));
      if (i >= 0) waiters.splice(i, 1)[0].resolve(m);
      else queue.push(m);
    });
    ws.on("error", reject);
    ws.on("open", () =>
      resolve({
        ws,
        send: (m) => ws.send(JSON.stringify(m)),
        next: (pred, ms = 10_000) =>
          new Promise((res, rej) => {
            const qi = queue.findIndex(pred);
            if (qi >= 0) return res(queue.splice(qi, 1)[0]);
            const t = setTimeout(() => rej(new Error("timeout waiting for message")), ms);
            waiters.push({ pred, resolve: (m) => { clearTimeout(t); res(m); } });
          }),
      }),
    );
  });
}

describe("http", () => {
  it("serves /health without a token", async () => {
    const r = await fetch(`${base()}/runner/health`);
    expect(r.status).toBe(200);
    const j = (await r.json()) as { ok: boolean; cwdRoot: string };
    expect(j.ok).toBe(true);
    expect(j.cwdRoot).toBe(cfg.cwdRoot);
  });

  it("rejects protected routes without a token", async () => {
    expect((await fetch(`${base()}/runner/languages`)).status).toBe(401);
    expect((await fetch(`${base()}/runner/languages?token=nope`)).status).toBe(401);
  });

  it("rejects disallowed browser origins", async () => {
    const r = await fetch(`${base()}/runner/health`, { headers: { origin: "https://evil.example" } });
    expect(r.status).toBe(403);
    // Another local port is still a different origin.
    expect((await fetch(`${base()}/runner/health`, { headers: { origin: `http://127.0.0.1:${port + 1}` } })).status).toBe(403);
  });

  it("accepts the dashboard served from the runner itself, on whatever port it took", async () => {
    for (const origin of [base(), `http://localhost:${port}`]) expect((await fetch(`${base()}/runner/health`, { headers: { origin } })).status).toBe(200);
  });

  it("lists languages and presets with a bearer token", async () => {
    const h = { authorization: `Bearer ${cfg.token}` };
    const langs = (await (await fetch(`${base()}/runner/languages`, { headers: h })).json()) as { languages: unknown[] };
    expect(langs.languages.length).toBeGreaterThan(3);
    const presets = (await (await fetch(`${base()}/runner/presets`, { headers: h })).json()) as { presets: { id: string }[] };
    expect(presets.presets.map((p) => p.id)).toContain("claude");
  });

  it("compiles via POST /compile with an expected-output verdict", async () => {
    const r = await fetch(`${base()}/runner/compile?token=${cfg.token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ language: "javascript", code: "console.log(6*7)", expected: "42" }),
    });
    expect(r.status).toBe(200);
    const j = (await r.json()) as { run: { stdout: string }; verdict: boolean };
    expect(j.run.stdout.trim()).toBe("42");
    expect(j.verdict).toBe(true);
  });
});

describe("websocket sessions", () => {
  it("refuses an unauthenticated client", async () => {
    const c = await connect("wrong");
    c.send({ type: "list" });
    const m = await c.next((m) => m.type === "error");
    expect(m.type).toBe("error");
    c.ws.close();
  });

  it("creates a pty session, streams output, and reports exit", async () => {
    const c = await connect();
    await c.next((m) => m.type === "welcome");
    c.send({
      type: "create",
      reqId: "r1",
      req: { preset: "custom", command: process.platform === "win32" ? "echo hello-devhub" : "echo hello-devhub", cwd: cfg.cwdRoot, name: "echo" },
    });
    const created = await c.next((m) => m.type === "created");
    expect(created.type === "created" && created.session.name).toBe("echo");
    const id = created.type === "created" ? created.session.id : "";
    let collected = "";
    for (;;) {
      const m = await c.next((m) => (m.type === "output" && m.id === id) || (m.type === "exit" && m.id === id));
      if (m.type === "output") collected += m.data;
      if (m.type === "exit") break;
    }
    expect(collected).toContain("hello-devhub");
    expect(runner.sessions.get(id)?.status).toBe("exited");

    // history is available to late attachers
    const c2 = await connect();
    await c2.next((m) => m.type === "welcome");
    c2.send({ type: "attach", id });
    const h = await c2.next((m) => m.type === "history");
    expect(h.type === "history" && h.data).toContain("hello-devhub");
    c2.ws.close();
    c.ws.close();
  });

  it("broadcasts input to several sessions and kills them", { retry: 2 }, async () => {
    const c = await connect();
    await c.next((m) => m.type === "welcome");
    const cmd = process.platform === "win32" ? "cmd.exe /q /k" : "cat";
    c.send({ type: "create", reqId: "a", req: { preset: "custom", command: cmd, cwd: cfg.cwdRoot } });
    const a = await c.next((m) => m.type === "created" && m.reqId === "a");
    // A second writer in the same folder is refused until the caller confirms.
    c.send({ type: "create", reqId: "b", req: { preset: "custom", command: cmd, cwd: cfg.cwdRoot } });
    const busy = await c.next((m) => m.type === "error" && m.reqId === "b");
    expect(busy.type === "error" && busy.code).toBe("folder_busy");
    expect(busy.type === "error" && busy.overlaps?.map((o) => o.relation)).toEqual(["same"]);
    c.send({ type: "create", reqId: "b", req: { preset: "custom", command: cmd, cwd: cfg.cwdRoot, allowOverlap: true } });
    const b = await c.next((m) => m.type === "created" && m.reqId === "b");
    const ids = [a, b].map((m) => (m.type === "created" ? m.session.id : ""));
    c.send({ type: "input", ids, data: "echo multi-control\r" });
    // Output arrives in chunks of any size under load: look at what each session printed so far, not at one chunk.
    const printed = new Map<string, string>();
    const seen = new Set<string>();
    while (seen.size < 2) {
      const m = await c.next((m) => m.type === "output" && ids.includes(m.id), 20_000);
      if (m.type !== "output") continue;
      printed.set(m.id, (printed.get(m.id) ?? "") + m.data);
      if (printed.get(m.id)!.includes("multi-control")) seen.add(m.id);
    }
    c.send({ type: "kill", ids });
    for (const id of ids) {
      await c.next((m) => m.type === "exit" && m.id === id);
      expect(runner.sessions.get(id)?.status).toBe("killed");
    }
    c.send({ type: "remove", ids });
    await c.next((m) => m.type === "removed");
    c.ws.close();
  }, 90_000);

  it("rejects a cwd outside the root", async () => {
    const c = await connect();
    await c.next((m) => m.type === "welcome");
    c.send({ type: "create", reqId: "x", req: { preset: "custom", command: "echo hi", cwd: path.resolve(cfg.cwdRoot, "..", "..", "..") } });
    const e = await c.next((m) => m.type === "error");
    expect(e.type === "error" && e.message).toMatch(/cwd/);
    c.ws.close();
  });
});

describe("error contract (docs/errors.md)", () => {
  const h = { authorization: `Bearer ${cfg.token}` };

  it("puts code, fix and retry on HTTP errors", async () => {
    const r = await fetch(`${base()}/runner/languages`, { headers: { authorization: "Bearer wrong" } });
    expect(r.status).toBe(401);
    const j = (await r.json()) as Record<string, unknown>;
    expect(j).toMatchObject({ error: "invalid token", code: "auth_invalid", retry: "after_fix" });
    expect(typeof j.fix).toBe("string");
    expect(typeof j.remainingAttempts).toBe("number");

    const nf = await fetch(`${base()}/runner/nope`, { headers: h });
    expect(nf.status).toBe(404);
    expect(await nf.json()).toMatchObject({ code: "not_found", retry: "no" });

    const bad = await fetch(`${base()}/runner/sessions`, { method: "POST", headers: { ...h, "content-type": "application/json" }, body: "{not json" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "invalid_json" });

    const missing = await fetch(`${base()}/runner/sessions/zzzz/output`, { headers: h });
    expect(await missing.json()).toMatchObject({ code: "session_not_found" });
  });

  it("puts the same fields on WS errors", async () => {
    const c = await connect();
    await c.next((m) => m.type === "welcome");
    c.send({ type: "create", reqId: "r1", req: { preset: "custom", command: "echo hi", cwd: path.resolve(cfg.cwdRoot, "..", "..", "..") } });
    const e = await c.next((m) => m.type === "error");
    expect(e).toMatchObject({ code: "cwd_outside_root", retry: "after_fix", reqId: "r1" });
    c.send({ type: "no_such_thing" });
    expect(await c.next((m) => m.type === "error")).toMatchObject({ code: "unknown_message", retry: "no" });
    c.ws.close();
  });
});
