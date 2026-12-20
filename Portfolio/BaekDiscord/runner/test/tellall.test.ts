import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LinkPhase } from "../src/links.js";
import type { OutsideSession, SessionInfo } from "../src/protocol.js";
import { TellBook, tellText } from "../src/tellall.js";

let dir: string;
let now: number;
let all: Array<SessionInfo & { phase: LinkPhase; last: string | null }>;
let typed: Array<[string, string]>;
let out: OutsideSession[];
let failed: { reason: string; at: number } | null;
let book: TellBook;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const session = (id: string, o: object = {}) => ({ id, name: id, agent: "claude", interactive: true, status: "running", cwd: "D:\\x", createdAt: 0, lastOutputAt: 0, phase: "turn_end", last: "옛 답", tags: [], ...o }) as unknown as (typeof all)[number];
const make = () =>
  new TellBook({
    file: path.join(dir, "tells.json"),
    sessions: () => all,
    get: (id) => all.find((s) => s.id === id),
    write: (id, d) => void typed.push([id, d]),
    tail: () => [],
    phase: (id) => all.find((s) => s.id === id)!.phase,
    answer: (s) => (s as (typeof all)[number]).last,
    started: (s) => (s as (typeof all)[number]).last !== null,
    failed: () => failed,
    outside: () => out,
    take: (s) => {
      if (s.name === "bad") throw new Error("세션 자리가 없음");
      const n = session(`new-${s.id}`, { createdAt: now, lastOutputAt: null, phase: "idle", last: "앞 답" });
      all.push(n);
      return n;
    },
    now: () => now,
    enterDelayMs: 1,
    tickMs: 1_000_000,
  });
const term = (id: string, state: "working" | "waiting", name = id) => ({ agent: "claude", id, name, cwd: "D:\\t", state, since: 0, asked: null, said: null }) as OutsideSession;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-tell-"));
  now = 10_000_000;
  all = [];
  typed = [];
  out = [];
  failed = null;
  book = make();
});
afterEach(() => {
  book.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
const states = () => Object.fromEntries(book.recent().at(-1)!.to.map((r) => [r.name, r.state]));

describe("one message to every AI", () => {
  it("reaches those who wait and those at work, text first and Enter after, and gathers the replies", async () => {
    all = [session("a"), session("b", { phase: "working", agent: "codex" }), session("sh", { agent: "shell" })];
    book.send({ text: "지금 하는 일을\n한 줄로", by: "나" });
    await sleep(60);
    expect(typed.filter(([, d]) => d !== "\r")).toEqual([["a", "지금 하는 일을\n한 줄로"], ["b", "지금 하는 일을\n한 줄로"]]);
    expect(typed.filter(([, d]) => d === "\r")).toHaveLength(2);
    now += 5000;
    book.tick();
    expect(states()).toEqual({ a: "sent", b: "sent" }); // the old answer is not a reply
    all[0].last = "주문 화면";
    book.tick();
    expect(states().a).toBe("sent"); // one look more, in case a queued message starts a new turn
    book.tick();
    expect(states()).toEqual({ a: "answered", b: "sent" });
    all[1].status = "exited" as SessionInfo["status"];
    book.tick();
    expect(states().b).toBe("ended");
    expect(tellText(book.recent()[0])).toContain("주문 화면");
  });

  it("never types into a permission question: it waits for the person's answer", async () => {
    all = [session("a", { phase: "permission" })];
    book.send({ text: "1", by: "나", interrupt: true });
    now += 60_000;
    book.tick();
    await sleep(60);
    expect(typed).toEqual([]);
    expect(book.recent()[0].to[0]).toMatchObject({ state: "held" });
    all[0].phase = "working";
    book.tick();
    await sleep(60);
    expect(typed.map(([, d]) => d)).toEqual(["\u001b", "1", "\r"]);
  });

  it("presses Enter again for a Codex that was still loading, and says when its limit is used up", async () => {
    all = [session("c", { agent: "codex", phase: null, last: null })];
    book.send({ text: "안녕", by: "나" });
    await sleep(60);
    book.tick();
    expect(typed.map(([, d]) => d)).toEqual(["안녕", "\r"]);
    now += 3500;
    book.tick();
    book.tick();
    expect(typed.map(([, d]) => d)).toEqual(["안녕", "\r", "\r"]);
    Object.assign(all[0], { phase: "turn_end", last: "" });
    failed = { reason: "Codex 사용 한도를 다 써서 답하지 못함", at: now };
    book.tick();
    expect(book.recent()[0].to[0]).toMatchObject({ state: "ended", why: "Codex 사용 한도를 다 써서 답하지 못함" });
  });

  it("stops only those at work when asked to", async () => {
    all = [session("a"), session("b", { phase: "working" })];
    book.send({ text: "멈춰", by: "나", interrupt: true });
    await sleep(60);
    expect(typed.filter(([, d]) => d === "\u001b")).toEqual([["b", "\u001b"]]);
  });

  it("says who it could not reach and why, and takes terminal conversations over only when asked", async () => {
    all = [session("once", { interactive: false })];
    out = [term("t1", "waiting"), term("t2", "working"), term("t3", "waiting", "bad")];
    expect(book.reach()).toEqual({ now: 0, asking: 0, oneShot: 1, terminalWaiting: 2, terminalWorking: 1 });
    book.send({ text: "정리해 줘", by: "나" });
    expect(Object.values(states())).toEqual(["missed", "missed", "missed", "missed"]);
    expect(book.recent()[0].to.every((r) => r.why)).toBe(true);
    book.send({ text: "정리해 줘", by: "나", take: true });
    expect(states()).toEqual({ once: "missed", t1: "held", t2: "missed", bad: "missed" });
    expect(typed).toEqual([]); // its screen is not drawn yet
    now += 6000;
    all.at(-1)!.lastOutputAt = now - 2000;
    book.tick();
    await sleep(60);
    expect(typed[0]).toEqual(["new-t1", "정리해 줘"]);
  });

  it("asks twice before a destructive order, masks secrets on disk, and survives a restart", async () => {
    all = [session("a")];
    expect(() => book.send({ text: "git push --force 해", by: "나" })).toThrow("파괴적 명령 허용");
    expect(() => book.send({ text: " ", by: "나" })).toThrow();
    const key = "sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123";
    book.send({ text: `키 ${key}`, by: "나" });
    await sleep(60);
    expect(typed[0][1]).toContain(key); // the AI gets what was typed
    expect(fs.readFileSync(path.join(dir, "tells.json"), "utf8")).not.toContain(key);
    book.close();
    book = make();
    expect(book.recent()[0].to[0]).toMatchObject({ state: "ended" });
    all = [];
    expect(() => book.send({ text: "안녕", by: "나" })).toThrow("켜져 있는 AI가 없습니다");
  });
});
