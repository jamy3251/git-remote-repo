import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { AskBook, asksText, needsOf, syncNeeds } from "../src/asks.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-asks-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("asking a person for what only they can give", () => {
  it("asks once per need, alerts only when work is stopped, and gives the answer back", () => {
    const alerts: string[] = [];
    const said: string[] = [];
    const book = new AskBook({ file: path.join(dir, "a.json"), alert: (_k, _l, t) => alerts.push(t), say: (_r, t) => said.push(t) });
    expect(() => book.ask({ title: "키", from: "AI", fromKind: "ai" })).toThrow(/왜/);
    const a = book.ask({ root: dir, kind: "key", title: "결제 시험용 API 키", why: "결제 흐름 시험이 막힘", how: ".env에 PAY_KEY를 넣어 주세요", blocking: true, from: "Codex", fromKind: "ai" });
    const again = book.ask({ root: dir, kind: "key", title: "결제 시험용 API 키", why: "다시", from: "Codex", fromKind: "ai" });
    expect(again.id).toBe(a.id);
    const b = book.ask({ root: dir, kind: "decision", title: "0으로 나누면 오류? Infinity?", why: "시험 기대값이 달라짐", how: "(1) 오류 (2) Infinity", from: "Claude", fromKind: "ai" });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain("이게 있어야 계속합니다");
    expect(said).toHaveLength(2);
    expect(book.open().map((x) => x.id)).toEqual([a.id, b.id]);
    book.answer(b.id, "done", "오류로. 조용히 틀리는 게 더 나쁨", "정모");
    expect(() => book.answer(b.id, "declined", "", "정모")).toThrow(/이미/);
    expect(asksText(book.all(dir))).toContain("오류로. 조용히 틀리는 게 더 나쁨");
    // a secret pasted into the reason is not kept
    const c = book.ask({ title: "토큰 확인", why: "이 토큰이 맞나요 sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789", from: "AI", fromKind: "ai" });
    expect(c.why).not.toContain("abcdefghijklmnop");
    // kept across restarts
    expect(new AskBook({ file: path.join(dir, "a.json") }).get(b.id).answer).toContain("오류로");
  });

  it("DevHub asks for missing tools itself, and closes the ask once the tool is there", () => {
    const book = new AskBook({ file: path.join(dir, "n.json") });
    const none = { has: { claude: false, codex: false, git: true, tunnel: false }, gitName: null, guests: 1 };
    expect(needsOf(none).map((n) => n.key)).toEqual(["need:agent", "need:git-name", "need:tunnel-tool"]);
    syncNeeds(book, none);
    syncNeeds(book, none);
    expect(book.open()).toHaveLength(3);
    syncNeeds(book, { has: { claude: true, codex: false, git: true, tunnel: true }, gitName: "정모", guests: 1 });
    expect(book.open()).toHaveLength(0);
    expect(book.all()[0]).toMatchObject({ state: "done", answeredBy: "DevHub" });
    expect(needsOf({ has: { claude: true, codex: true, git: true, tunnel: true }, gitName: "x", tunnelError: "ngrok: 다른 프로그램이 쓰고 있습니다", guests: 2 })[0]).toMatchObject({ key: "need:tunnel", blocking: true });
  });
});
