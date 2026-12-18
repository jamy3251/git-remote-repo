import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { AskBook, askCode, askLines, asksText, CODEX_UPDATE_SCREEN, messengerAnswer, needsOf, optionsOf, REMIND_AFTER_MS, syncNeeds, TRUST_SCREEN, trustKeys } from "../src/asks.js";
import { telegramReplies } from "../src/replies.js";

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

describe("the answer goes back to the session that asked", () => {
  it("types the answer into a running session, and says when it could not", () => {
    const typed: Array<[string, string]> = [];
    const book = new AskBook({ file: path.join(dir, "d.json"), deliver: (s, t) => (s === "live" ? (typed.push([s, t]), true) : false) });
    const a = book.ask({ title: "결제 키", why: "시험이 막힘", blocking: true, from: "작업반 · 결제", fromKind: "ai", session: "live" });
    const b = book.ask({ title: "배포 날짜", why: "공지 문구", from: "한 번 실행", fromKind: "ai", session: "gone" });
    expect(book.answer(a.id, "done", ".env에 넣어 둠", "정모").delivered).toBe(true);
    expect(typed[0][1]).toContain(".env에 넣어 둠");
    expect(typed[0][1]).toContain("이어서 진행하세요");
    expect(book.answer(b.id, "declined", "", "정모").delivered).toBe(false);
  });

  it("reads asks an AI wrote in its answer, not the instruction's own example", () => {
    const out = ["작업을 반쯤 했습니다.", "[부탁] 결제 시험용 키 / 결제 흐름 시험이 막힘 / .env에 PAY_KEY", "  - [부탁] 실폰 확인 / 소리 / 0.1.2 설치 후 알려 주기", "[부탁] 무엇 / 왜 / 어떻게'로 적으세요"].join("\n");
    expect(askLines(out).map((a) => a.title)).toEqual(["결제 시험용 키", "실폰 확인"]);
  });
});

describe("choices, the phone and reminders", () => {
  it("reads choices from how, or takes the AI's own", () => {
    expect(optionsOf("(1) 그대로 (2) 소수 둘째 자리")).toEqual(["그대로", "소수 둘째 자리"]);
    expect(optionsOf("1) 오류, 2) Infinity")).toEqual(["오류", "Infinity"]);
    expect(optionsOf("1. 지금 배포\n2. 다음 주\n3. 미룸")).toEqual(["지금 배포", "다음 주", "미룸"]);
    expect(optionsOf("npm 2. 버전을 깔고 1) 끝")).toEqual([]);
    expect(optionsOf(".env에 PAY_KEY를 넣어 주세요")).toEqual([]);
    const book = new AskBook({ file: path.join(dir, "o.json") });
    expect(book.ask({ title: "고르기", why: "w", options: ["A안", "B안"], from: "AI", fromKind: "ai" }).options).toEqual(["A안", "B안"]);
    expect(book.ask({ title: "하나", why: "w", options: ["A안"], from: "AI", fromKind: "ai" }).options).toBeUndefined();
  });

  it("answers from a phone: by number, yes or no, as a reply to the alert, and lists what is open", () => {
    const alerts: string[] = [];
    const book = new AskBook({ file: path.join(dir, "p.json"), alert: (_k, _l, t) => alerts.push(t) });
    const a = book.ask({ title: "소수점 자리", why: "기획에 없음", how: "(1) 그대로 (2) 둘째 자리", blocking: true, from: "Codex", fromKind: "ai" });
    const b = book.ask({ title: "결제 키", why: "시험이 막힘", blocking: true, from: "Claude", fromKind: "ai" });
    const c = book.ask({ title: "배포 날짜", why: "공지", blocking: true, from: "Claude", fromKind: "ai" });
    expect(alerts[0]).toContain("  2. 둘째 자리");
    expect(alerts[0]).toContain(`/a ${askCode(a)} 1`);
    expect(messengerAnswer(book, "/a")!.reply).toContain(`${askCode(b)} 결제 키`);
    expect(messengerAnswer(book, `/a ${askCode(a)} 2`)!.answer).toEqual({ id: a.id, state: "done", text: "둘째 자리" });
    expect(messengerAnswer(book, `/a ${askCode(a)} 7`)!.answer).toBeUndefined();
    expect(messengerAnswer(book, "해 둠 .env에 넣음", alerts[1])!.answer).toEqual({ id: b.id, state: "done", text: ".env에 넣음" });
    expect(messengerAnswer(book, `/a ${askCode(c)} 안 함 이번 주는 못 정함`)!.answer).toEqual({ id: c.id, state: "declined", text: "이번 주는 못 정함" });
    expect(messengerAnswer(book, "오늘 점심 뭐 먹지")).toBeNull();
    expect(messengerAnswer(book, "/a zzzz 해 둠")!.reply).toContain("코드를 알아보지 못했습니다");
    expect(messengerAnswer(book, "/a 0000 해 둠")!.reply).toContain("없습니다");
  });

  it("alerts a blocking ask once more when nobody answered for a while", () => {
    let now = 1_000_000;
    const alerts: string[] = [];
    const book = new AskBook({ file: path.join(dir, "r.json"), alert: (_k, _l, t) => alerts.push(t), now: () => now });
    book.ask({ title: "실폰 확인", why: "소리", blocking: true, from: "AI", fromKind: "ai" });
    book.ask({ title: "참고 자료", why: "있으면 좋음", from: "AI", fromKind: "ai" });
    expect(book.remind()).toHaveLength(0);
    now += REMIND_AFTER_MS;
    expect(book.remind().map((a) => a.title)).toEqual(["실폰 확인"]);
    expect(alerts.at(-1)).toContain("아직 답이 없습니다(30분째)");
    now += REMIND_AFTER_MS;
    expect(book.remind()).toHaveLength(0);
  });

  it("listens to its own chat only, and stops when another program reads the bot", async () => {
    const sent: string[] = [];
    let polls = 0;
    const updates = [
      { update_id: 5, message: { chat: { id: 999 }, text: "/a" } },
      { update_id: 6, message: { chat: { id: 42 }, text: "/a", reply_to_message: { text: "앞 메시지" } } },
    ];
    const seen: Array<{ text: string; replyTo: string | null }> = [];
    const fake = (async (url: string, init: RequestInit) => {
      if (url.endsWith("/sendMessage")) {
        sent.push(JSON.parse(String(init.body)).text);
        return new Response("{}");
      }
      polls++;
      if (polls === 1) return new Response(JSON.stringify({ ok: true, result: updates }));
      expect(JSON.parse(String(init.body)).offset).toBe(7);
      return new Response("conflict", { status: 409 });
    }) as typeof fetch;
    const l = telegramReplies({ token: "t", chatId: "42", fetch: fake, onText: (m) => (seen.push(m), "목록"), holdS: 0 });
    for (let i = 0; i < 50 && l.state === "listening"; i++) await new Promise((r) => setTimeout(r, 20));
    expect(l.state).toBe("taken");
    expect(seen).toEqual([{ text: "/a", replyTo: "앞 메시지" }]);
    expect(sent).toEqual(["목록"]);
  });
});

describe("start screens that would hold a session nobody watches", () => {
  const codexTrust = "> You are in C:\\x\\codextrust\n  Do you trust the contents of this directory? Working with untrusted contents comes with higher\n› 1. Yes, continue\n  2. No, quit\n  Press enter to continue";
  const codexUpdate = "  ✨  Update available! 0.154.0 -> 0.175.0\n  Release notes: https://github.com/openai/codex/releases/latest\n› 1. Update now (runs `npm install -g @openai/codex`)\n  2. Skip\n  3. Skip until next version\n  Press enter to continue";
  it("knows both AIs' trust screens and Codex's update screen", () => {
    expect(TRUST_SCREEN.test(codexTrust)).toBe(true);
    // Codex 0.178 words it differently
    expect(TRUST_SCREEN.test("  Trust this folder? Codex can read, edit, and run files here, subject to your permission\n› 1. Trust and continue\n  2. Back to Agent Command Center")).toBe(true);
    expect(TRUST_SCREEN.test(" ❯ No, exit\n   Yes, I trust this folder")).toBe(true);
    expect(CODEX_UPDATE_SCREEN.exec(codexUpdate)?.[1]).toBe("0.175.0");
    expect(TRUST_SCREEN.test(codexUpdate)).toBe(false);
  });
  it("answers with keys a dropped key cannot turn into the opposite", () => {
    // Claude Code starts on "No, exit": a lost Down exits; Codex starts on "Yes": not trusting ends the session
    expect(trustKeys("claude", true)).toEqual(["\x1b[B", "\r"]);
    expect(trustKeys("claude", false)).toEqual(["\r"]);
    expect(trustKeys("codex", true)).toEqual(["\r"]);
    expect(trustKeys("codex", false)).toBeNull();
  });
});
