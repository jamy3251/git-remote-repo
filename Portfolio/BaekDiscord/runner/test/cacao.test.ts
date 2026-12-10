import { describe, expect, it } from "vitest";
import { answerFields, CacaoBridge, cacaoConfigFromEnv, cacaoConfigProblem, cacaoSignature, type CacaoConfig, type CacaoDeps } from "../src/cacao.js";
import type { SessionInfo } from "../src/protocol.js";

const cfg: CacaoConfig = { url: "http://cacao.local", connectorId: "a".repeat(24), secret: "sign-secret", key: "k".repeat(20), emails: ["me@corp.com"] };

function session(over: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id: "s1", name: "alpha", preset: "claude", command: "claude", cwd: "D:/p/shop", mode: "pty", status: "running", pid: 1, exitCode: null,
    createdAt: 0, endedAt: null, bytes: 0, tags: [], goal: "테스트 고치기", policy: "manual", state: "working", stateReason: "", lastOutputAt: null,
    lastLine: "", suggestion: null, cols: 100, rows: 30, agent: "claude", interactive: true, signal: "hook", claudeSessionId: null, promptLine: null,
    ...over,
  } as SessionInfo;
}

function rig(sessions: SessionInfo[] = [session()]) {
  const posts: { url: string; headers: Record<string, string>; body: string }[] = [];
  const writes: [string, string][] = [];
  const said: string[] = [];
  let permission = false;
  let status = 202;
  const deps: CacaoDeps = {
    list: () => sessions,
    get: (id) => sessions.find((s) => s.id === id),
    tail: () => ["$ npm test", "token=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789", "", "3 passed"],
    write: (id, d) => void writes.push([id, d]),
    isPermission: () => permission,
    say: async (t) => (said.push(t), `했습니다: ${t}`),
    log: () => undefined,
    fetch: (async (url: string, init: RequestInit) => {
      posts.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
      return new Response("{}", { status });
    }) as unknown as typeof fetch,
    now: () => 1_800_000_000_000,
    retryMs: 1,
  };
  return {
    bridge: new CacaoBridge(cfg, deps), posts, writes, said, sessions,
    setPermission: (v: boolean) => void (permission = v),
    setStatus: (v: number) => void (status = v),
    events: () => posts.map((p) => JSON.parse(p.body)),
  };
}
const tick = () => new Promise((r) => setTimeout(r, 10));

describe("CaCaoTalk config", () => {
  it("needs all five values, a 24-digit connection id, a 16+ key and a mail address", () => {
    const env = { CACAO_URL: "http://127.0.0.1:5000/", CACAO_CONNECTOR_ID: "b".repeat(24), CACAO_SECRET: "s", CACAO_KEY: "x".repeat(16), CACAO_EMAILS: "Me@Corp.com, bad" };
    expect(cacaoConfigFromEnv(env)).toEqual({ url: "http://127.0.0.1:5000", connectorId: "b".repeat(24), secret: "s", key: "x".repeat(16), emails: ["me@corp.com"] });
    expect(cacaoConfigFromEnv({ ...env, CACAO_KEY: "short" })).toBeNull();
    expect(cacaoConfigFromEnv({ ...env, CACAO_URL: "ftp://x" })).toBeNull();
    expect(cacaoConfigProblem({})).toBeNull();
    expect(cacaoConfigProblem({ CACAO_URL: "http://x" })).toMatch(/빠진 값/);
    expect(cacaoConfigProblem({ ...env, CACAO_KEY: "short" })).toMatch(/16자/);
    expect(cacaoConfigProblem(env)).toBeNull();
  });
});

describe("CaCaoTalk events out", () => {
  it("signs the exact body the way CaCaoTalk checks it, and sends start, permission card, waiting and done", async () => {
    const r = rig();
    r.bridge.started(r.sessions[0]);
    await tick();
    const first = r.posts[0];
    expect(first.url).toBe(`http://cacao.local/api/v1/connect/${"a".repeat(24)}/events`);
    const t = 1_800_000_000;
    expect(first.headers["x-cacaotalk-signature"]).toBe(`t=${t},v1=${cacaoSignature("sign-secret", t, first.body)}`);
    expect(r.events()[0]).toMatchObject({ topic: "dev.session.started", title: "시작 · alpha", summary: "테스트 고치기", people: ["me@corp.com"] });

    r.setPermission(true);
    r.bridge.updated(session({ state: "waiting_input", stateReason: "권한 요청: Bash · npm test" }));
    r.bridge.updated(session({ state: "waiting_input", stateReason: "권한 요청: Bash · npm test" })); // same state: once
    r.setPermission(false);
    r.bridge.updated(session({ state: "waiting_input", stateReason: "질문: 어느 쪽으로 할까요?" }));
    r.bridge.finished(session({ status: "exited", exitCode: 0 }), "3 passed");
    await tick();
    const ev = r.events();
    expect(ev.map((e) => e.topic)).toEqual(["dev.session.started", "dev.permission", "dev.session.waiting", "dev.session.done"]);
    expect(ev[1]).toMatchObject({ title: "권한 요청 · alpha", approval: { ref: "s1:1", approvers: ["me@corp.com"] } });
    expect(ev[3]).toMatchObject({ title: "끝 · alpha", summary: "3 passed" });
    expect(new Set(ev.map((e) => e.id)).size).toBe(4); // CaCaoTalk takes each id once
  });

  it("retries once on a 5xx, not on a 4xx, and keeps the count", async () => {
    const r = rig();
    r.setStatus(503);
    expect(await r.bridge.send({ id: "x", topic: "dev.t", title: "t", fields: [], people: [], at: "" })).toBe(false);
    expect(r.posts).toHaveLength(2);
    r.setStatus(401);
    expect(await r.bridge.send({ id: "y", topic: "dev.t", title: "t", fields: [], people: [], at: "" })).toBe(false);
    expect(r.posts).toHaveLength(3);
    expect(r.bridge.status()).toMatchObject({ sent: 0, failed: 2, lastError: "CaCaoTalk 401" });
  });
});

describe("CaCaoTalk calls in", () => {
  const me = { user: { email: "ME@corp.com" } };

  it("only listed people look or instruct", async () => {
    const r = rig();
    expect((await r.bridge.handle("/cacaotalk/query", "POST", { kind: "sessions", user: { email: "other@corp.com" } }))?.status).toBe(403);
    expect((await r.bridge.handle("/cacaotalk/query", "POST", { kind: "sessions" }))?.status).toBe(403);
    expect((await r.bridge.handle("/cacaotalk/health", "GET", null))?.body).toEqual({ ok: true, sessions: 1 });
    expect(await r.bridge.handle("/cacaotalk/other", "GET", null)).toBeNull();
  });

  it("lists sessions, shows a screen with secrets masked, and passes an instruction to the control AI", async () => {
    const r = rig([session(), session({ id: "s2", name: "beta", status: "exited" })]);
    const list = await r.bridge.handle("/cacaotalk/query", "POST", { kind: "sessions", q: "", ...me });
    expect(list?.body).toMatchObject({ title: "실행 중인 세션 1개", head: ["번호", "이름", "상태", "폴더"], rows: [["s1", "alpha", "작업 중", "D:/p/shop"]] });
    const screen = await r.bridge.handle("/cacaotalk/query", "POST", { kind: "screen", q: "alp", ...me });
    const rows = (screen?.body as { rows: string[][] }).rows.flat();
    expect(rows).toContain("3 passed");
    expect(rows.join("\n")).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
    expect((await r.bridge.handle("/cacaotalk/query", "POST", { kind: "screen", q: "nope", ...me }))?.status).toBe(404);
    const say = await r.bridge.handle("/cacaotalk/query", "POST", { kind: "say", q: "shop 테스트 돌려 줘", ...me });
    expect(r.said).toEqual(["shop 테스트 돌려 줘"]);
    expect(say?.body).toEqual({ title: "관제 AI", fields: [{ label: "답", value: "했습니다: shop 테스트 돌려 줘" }] });
  });

  it("answers only the permission request still open: 1 for 허락, Esc for 거절, late answers are 'already'", async () => {
    const r = rig();
    r.setPermission(true);
    r.bridge.updated(session({ state: "waiting_input", stateReason: "권한 요청: Bash" }));
    expect((await r.bridge.handle("/cacaotalk/actions", "POST", { ref: "s1:1", action: "approve", user: { email: "x@y.z" } }))?.status).toBe(403);
    expect((await r.bridge.handle("/cacaotalk/actions", "POST", { ref: "s1:1", action: "approve", ...me }))?.body).toMatchObject({ result: "ok" });
    expect(r.writes).toEqual([["s1", "1"]]);
    // the same card again, or after the prompt is gone
    expect((await r.bridge.handle("/cacaotalk/actions", "POST", { ref: "s1:1", action: "reject", ...me }))?.body).toMatchObject({ result: "already" });
    r.bridge.updated(session({ state: "working" }));
    r.bridge.updated(session({ state: "waiting_input", stateReason: "권한 요청: Edit" }));
    expect((await r.bridge.handle("/cacaotalk/actions", "POST", { ref: "s1:1", action: "approve", ...me }))?.body).toMatchObject({ result: "already" }); // an older card
    expect((await r.bridge.handle("/cacaotalk/actions", "POST", { ref: "s1:2", action: "reject", ...me }))?.body).toMatchObject({ result: "ok", message: "거절을 보냈습니다" });
    expect(r.writes).toEqual([["s1", "1"], ["s1", "\x1b"]]);
    expect((await r.bridge.handle("/cacaotalk/actions", "POST", { ref: "bad ref", action: "approve", ...me }))?.status).toBe(422);
  });

  it("splits a long answer into fields CaCaoTalk accepts", () => {
    const f = answerFields("가".repeat(1200));
    expect(f.map((x) => x.label)).toEqual(["답", "이어서", "이어서"]);
    expect(f.every((x) => x.value.length <= 500)).toBe(true);
    expect(answerFields("  ")).toEqual([{ label: "답", value: "(빈 답)" }]);
  });
});
