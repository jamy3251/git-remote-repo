import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OutsideWatch, outsideText } from "../src/outside.js";
import type { OutsideSession } from "../src/protocol.js";

const ID = "11111111-2222-3333-4444-555555555555";
let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-outside-"));
  fs.mkdirSync(path.join(home, ".claude", "sessions"), { recursive: true });
  fs.mkdirSync(path.join(home, ".claude", "projects", "shop"), { recursive: true });
  const line = (o: object) => `${JSON.stringify({ sessionId: ID, cwd: "D:\\shop", timestamp: "2026-12-19T00:00:00Z", ...o })}\n`;
  fs.writeFileSync(path.join(home, ".claude", "projects", "shop", `${ID}.jsonl`), line({ type: "user", message: { content: "주문 화면 고쳐 줘" } }) + line({ type: "assistant", message: { content: [{ type: "text", text: "고쳤습니다. 키는 sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123" }] } }));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const put = (pid: number, o: object = {}) => fs.writeFileSync(path.join(home, ".claude", "sessions", `${pid}.json`), JSON.stringify({ pid, sessionId: ID, cwd: "D:\\shop", kind: "interactive", name: "shop-1", status: "busy", statusUpdatedAt: 1000, ...o }));
const watch = (o: { own?: string[]; dead?: number[]; stopped?: (s: OutsideSession, ms: number) => void; changed?: () => void; allowed?: (c: string) => void } = {}) =>
  new OutsideWatch({ home, claude: path.join(home, ".claude"), codex: path.join(home, ".codex"), own: () => ({ claude: new Set(o.own), codexFolders: new Set() }), allowed: o.allowed ?? (() => {}), alive: (p) => !o.dead?.includes(p), stopped: o.stopped, changed: o.changed });

describe("conversations opened outside DevHub", () => {
  it("are shown with what was asked and said, secrets masked", () => {
    put(1);
    const [s] = watch().list();
    expect(s).toMatchObject({ agent: "claude", id: ID, name: "shop-1", state: "working", asked: "주문 화면 고쳐 줘" });
    expect(s.said).toContain("고쳤습니다");
    expect(JSON.stringify(s)).not.toContain("sk-ant-api03-ABCDEFGHIJ");
    expect(outsideText([s], 61_000)).toContain("일하는 중, 1분째");
  });

  it("show what the person asked, not the CLI's own notes put in their place", () => {
    const f = path.join(home, ".claude", "projects", "shop", `${ID}.jsonl`);
    fs.appendFileSync(f, `${JSON.stringify({ type: "queue-operation", operation: "enqueue", content: "<task-notification> <task-id>x</task-id>" })}\n${JSON.stringify({ type: "user", message: { content: "[SYSTEM NOTIFICATION - NOT USER INPUT] ended" } })}\n`);
    put(1);
    expect(watch().list()[0].asked).toBe("주문 화면 고쳐 줘");
  });

  it("know the last request of a long conversation, far behind the work that followed it", () => {
    const f = path.join(home, ".claude", "projects", "shop", `${ID}.jsonl`);
    const work = `${JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: "x".repeat(400_000) }] } })}\n`;
    fs.appendFileSync(f, `${JSON.stringify({ type: "user", message: { content: "결제 화면도 고쳐 줘" } })}\n${work.repeat(10)}${JSON.stringify({ type: "last-prompt", lastPrompt: "결제 화면도 고쳐 줘" })}\n`);
    put(1);
    expect(watch().list()[0].asked).toBe("결제 화면도 고쳐 줘");
  });

  it("leave out closed windows, DevHub's own sessions, helpers and folders out of reach", () => {
    put(1);
    expect(watch({ dead: [1] }).list()).toEqual([]);
    expect(watch({ own: [ID] }).list()).toEqual([]);
    expect(watch({ allowed: () => { throw new Error("no"); } }).list()).toEqual([]);
    put(1, { kind: "print" });
    expect(watch().list()).toEqual([]);
    fs.writeFileSync(path.join(home, ".claude", "sessions", "2.json"), '{"pid":2,');
    expect(watch().list()).toEqual([]);
  });

  it("say whether a conversation is still open, so taking over never writes into it", () => {
    const at = { agent: "claude" as const, id: ID, updatedAt: 0 };
    expect(watch().openState(at)).toBeNull();
    put(1);
    expect(watch().openState(at)).toBe("working");
    put(1, { status: "idle" });
    expect(watch().openState(at)).toBe("waiting");
    expect(watch({ dead: [1] }).openState(at)).toBeNull();
    const ago = (ms: number) => watch().openState({ agent: "codex", id: "x", updatedAt: Date.now() - ms });
    expect([ago(5_000), ago(5 * 60_000), ago(3_600_000)]).toEqual(["working", "waiting", null]);
  });

  it("tell once when one stops, with how long it worked, and nothing at the first look", () => {
    const stops: number[] = [];
    let changes = 0;
    const w = watch({ stopped: (_s, ms) => stops.push(ms), changed: () => changes++ });
    put(1, { status: "idle" });
    w.tick();
    put(1, { status: "busy", statusUpdatedAt: 10_000 });
    w.tick();
    put(1, { status: "shell", statusUpdatedAt: 240_000 }); // still the same work
    w.tick();
    expect(stops).toEqual([]);
    expect(changes).toBe(2);
    put(1, { status: "idle", statusUpdatedAt: 250_000 });
    w.tick();
    w.tick();
    expect(stops).toEqual([240_000]);
    expect(changes).toBe(3);
  });
});
