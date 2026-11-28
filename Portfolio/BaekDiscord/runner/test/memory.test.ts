import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MEMORY_FILE, PM_AUTHOR, REVIEW_DAYS, confirmMemory, conflicts, isStale, memoryBlock, memoryContext, parseMemory, proposeMemory, readMemory, rejectMemory, renderMemory } from "../src/memory.js";
import { buildCatchup } from "../src/catchup.js";
import { HOOK_RETRY_MS, buildChannels, hookChannel, signHook, verifyHook, Notifier } from "../src/notify.js";
import { parseReview, reviewPrompt } from "../src/pm.js";
import type { HookDelivery, WorkLogEntry } from "../src/protocol.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-mem-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
let n = 0;
const project = () => {
  const p = path.join(scratch, `p${n++}`);
  fs.mkdirSync(p, { recursive: true });
  return p;
};
const DAY = 24 * 60 * 60_000;
const T0 = Date.UTC(2026, 10, 28);

describe("team memory", () => {
  it("round-trips through the markdown file a person can read and edit", () => {
    const root = project();
    const a = proposeMemory(root, { kind: "rule", topic: "금액", text: "금액은 원 단위 정수로 다룬다", source: "decisions/x.md" }, "강정모", T0);
    const file = fs.readFileSync(path.join(root, MEMORY_FILE), "utf8");
    expect(file).toContain(`## ${a.id} · 규칙 · 제안`);
    expect(file).toContain("내용: 금액은 원 단위 정수로 다룬다");
    expect(file).toContain("제안: 강정모 · 2026-11-28");
    const back = readMemory(root);
    expect(back).toEqual([a]);
    expect(parseMemory(renderMemory(back))).toEqual(back);
  });

  it("does not let the proposer confirm their own entry; someone else can", () => {
    const root = project();
    const e = proposeMemory(root, { kind: "fact", text: "결제 모듈은 api/pay 아래에 있다" }, "강정모", T0);
    expect(() => confirmMemory(root, e.id, "강정모", T0)).toThrow(/다른 사람/);
    expect(() => confirmMemory(root, e.id, "  강정모 ", T0)).toThrow(/다른 사람/);
    expect(memoryContext(readMemory(root), T0)).toBe("");
    const c = confirmMemory(root, e.id, "이수민", T0 + DAY);
    expect(c).toMatchObject({ state: "confirmed", confirmedBy: "이수민", reviewBy: T0 + DAY + REVIEW_DAYS * DAY });
    expect(memoryContext(readMemory(root), T0 + 2 * DAY)).toBe("- [사실] 결제 모듈은 api/pay 아래에 있다");
  });

  it("the PM AI proposes, a person confirms; the same content is not proposed twice", () => {
    const root = project();
    const a = proposeMemory(root, { kind: "decision", text: "환불은 7일까지" }, PM_AUTHOR, T0);
    const b = proposeMemory(root, { kind: "decision", text: "  환불은   7일까지 " }, "강정모", T0);
    expect(b.id).toBe(a.id);
    expect(readMemory(root)).toHaveLength(1);
    expect(confirmMemory(root, a.id, "강정모", T0).state).toBe("confirmed");
  });

  it("flags a topic with differing entries, and confirming one sets the rest aside", () => {
    const root = project();
    const a = proposeMemory(root, { kind: "rule", topic: "재시도", text: "결제 재시도는 큐로" }, PM_AUTHOR, T0);
    const b = proposeMemory(root, { kind: "rule", topic: "재시도", text: "결제 재시도는 요청 안에서" }, "이수민", T0);
    const c = proposeMemory(root, { kind: "rule", topic: "로그", text: "로그에 카드 번호를 남기지 않는다" }, PM_AUTHOR, T0);
    expect([...conflicts(readMemory(root)).values()]).toEqual([[a.id, b.id]]);
    confirmMemory(root, a.id, "강정모", T0);
    const after = readMemory(root);
    expect(after.find((e) => e.id === b.id)?.state).toBe("rejected");
    expect(after.find((e) => e.id === c.id)?.state).toBe("proposed");
    expect(conflicts(after).size).toBe(0);
    expect(() => confirmMemory(root, b.id, "강정모", T0)).toThrow(/거절/);
  });

  it("stops passing an entry to the AIs once it is due for review, until confirmed again", () => {
    const root = project();
    const e = proposeMemory(root, { kind: "term", topic: "주문", text: "주문은 결제가 끝난 장바구니" }, PM_AUTHOR, T0);
    confirmMemory(root, e.id, "강정모", T0);
    const later = T0 + (REVIEW_DAYS + 1) * DAY;
    expect(isStale(readMemory(root)[0], later)).toBe(true);
    expect(memoryBlock(readMemory(root), later)).toBe("");
    // Whoever confirmed it before may say it still holds.
    confirmMemory(root, e.id, "강정모", later);
    expect(memoryBlock(readMemory(root), later)).toContain("## 팀 기억");
    expect(memoryBlock(readMemory(root), later)).toContain("[용어] 주문: 주문은 결제가 끝난 장바구니");
    rejectMemory(root, e.id, "이수민", later);
    expect(memoryBlock(readMemory(root), later)).toBe("");
  });

  it("masks secrets and refuses empty content", () => {
    const root = project();
    expect(() => proposeMemory(root, { text: "   " }, "a")).toThrow();
    const e = proposeMemory(root, { text: "테스트 키는 sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 이다" }, "a");
    expect(e.text).not.toContain("abcdefghijklmnop");
  });

  it("the PM gets confirmed memory and may propose up to two entries", () => {
    const prompt = reviewPrompt({ brief: "b", tasks: [], decisions: [], handoffContext: "", entry: null, running: [], openProposals: [], pendingDecisions: [], memory: "- [규칙] 금액은 정수" });
    expect(prompt).toContain("## 팀 기억 (팀이 확정함)\n- [규칙] 금액은 정수");
    const r = parseReview(JSON.stringify({ note: "n", memory: [{ kind: "rule", topic: "t", text: "하나" }, { text: "둘" }, { text: "셋" }, { text: "" }] }));
    expect(r?.memory.map((m) => m.text)).toEqual(["하나", "둘"]);
    expect(parseReview(JSON.stringify({ note: "n" }))?.memory).toEqual([]);
  });
});

describe("catch-up", () => {
  const entry = (over: Partial<WorkLogEntry>): WorkLogEntry =>
    ({ id: "w", name: "세션", preset: "claude-print", cwd: "/p", goal: null, prompt: null, startedAt: 0, endedAt: 0, status: "exited", exitCode: 0, bytes: 0, tail: [], summary: "요약", summarySource: "heuristic", git: null, ...over }) as WorkLogEntry;

  it("lists what others did since you looked, not your own and not review sessions", () => {
    const since = T0 + 10 * 60 * 60_000;
    const c = buildCatchup({
      since,
      now: since + 3 * 60 * 60_000,
      me: () => "강정모",
      worklog: [entry({ id: "a", endedAt: since + 1000, author: "이수민" }), entry({ id: "b", endedAt: since - 1000 }), entry({ id: "c", endedAt: since + 2000, preset: "codex-review" }), entry({ id: "d", endedAt: since + 3000, status: "error" })],
      handoffs: [
        {
          root: "/x/shop",
          entries: [
            { id: "h1", title: "환불 API", author: "이수민", at: since + 500, folder: "", branch: null, agent: "claude", source: "agent", files: [], done: [], decisions: [], failed: [], next: ["테스트 보강"], cautions: [], closed: [] },
            { id: "h2", title: "내 기록", author: "강정모", at: since + 600, folder: "", branch: null, agent: "claude", source: "agent", files: [], done: [], decisions: [], failed: [], next: [], cautions: [], closed: [] },
          ],
        },
      ],
      memory: [
        {
          root: "/x/shop",
          entries: [
            { id: "m1", kind: "rule", state: "proposed", topic: "", text: "제안된 것", source: null, proposedBy: PM_AUTHOR, proposedAt: T0, confirmedBy: null, confirmedAt: null, reviewBy: null },
            { id: "m2", kind: "rule", state: "proposed", topic: "", text: "내가 제안", source: null, proposedBy: "강정모", proposedAt: T0, confirmedBy: null, confirmedAt: null, reviewBy: null },
            { id: "m3", kind: "rule", state: "confirmed", topic: "", text: "옛날 것", source: null, proposedBy: "a", proposedAt: T0 - 9 * DAY, confirmedBy: "b", confirmedAt: T0 - 8 * DAY, reviewBy: null },
          ],
        },
      ],
      waiting: 1,
    });
    expect(c.finished.map((f) => f.id)).toEqual(["d", "a"]);
    expect(c.handoffs).toEqual([{ project: "shop", title: "환불 API", author: "이수민", at: since + 500, next: ["테스트 보강"] }]);
    expect(c.memory.map((m) => m.id)).toEqual(["m1"]);
    expect(c.text).toBe("끝난 세션 2개(실패·중단 1) · 다른 사람 인계 기록 1개 · 확인할 팀 기억 1개 · 지금 사람을 기다리는 세션 1개");
  });

  it("says nothing when nothing happened", () => {
    expect(buildCatchup({ since: T0, now: T0 + 1, me: () => null, worklog: [], handoffs: [], memory: [], waiting: 0 }).text).toBe("");
  });
});

describe("signed webhook", () => {
  const SECRET = "s3cret-for-the-hook-123";
  it("signs like CaCaoTalk (t=, v1=HMAC of t.body) and a receiver can check it", async () => {
    const seen: Array<{ headers: Record<string, string>; body: string }> = [];
    const f = (async (_url: string, init: RequestInit) => {
      seen.push({ headers: init.headers as Record<string, string>, body: String(init.body) });
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    const ch = hookChannel("https://hook.example/in", SECRET, f, { now: () => 1_800_000_000_000 });
    await ch.send("[DevHub PM] shop\n다음 작업 제안: 환불 테스트", "pm");
    const { headers, body } = seen[0];
    const d = JSON.parse(body) as HookDelivery;
    expect(d).toMatchObject({ source: "devhub", event: "pm", project: "shop", at: 1_800_000_000_000 });
    expect(headers["x-devhub-event"]).toBe("pm");
    expect(headers["x-devhub-delivery"]).toBe(d.delivery);
    expect(headers["x-devhub-signature"]).toBe(signHook(SECRET, body, 1_800_000_000));
    expect(verifyHook(SECRET, body, headers["x-devhub-signature"], 1_800_000_000 + 60)).toBe(true);
    expect(verifyHook(SECRET, body + " ", headers["x-devhub-signature"], 1_800_000_000)).toBe(false);
    expect(verifyHook("other-secret-xxxxxxxx", body, headers["x-devhub-signature"], 1_800_000_000)).toBe(false);
    // Too old: a replayed delivery is refused.
    expect(verifyHook(SECRET, body, headers["x-devhub-signature"], 1_800_000_000 + 3600)).toBe(false);
  });

  it("retries a failed delivery with the same id, then gives up", async () => {
    const ids: string[] = [];
    const f = (async (_u: string, init: RequestInit) => {
      ids.push((JSON.parse(String(init.body)) as HookDelivery).delivery);
      return new Response(null, { status: 503 });
    }) as typeof fetch;
    const waits: number[] = [];
    const queue: Array<() => void> = [];
    let gaveUp = "";
    const ch = hookChannel("https://hook.example/in", SECRET, f, { later: (fn, ms) => (waits.push(ms), queue.push(fn)), onGiveUp: (d) => (gaveUp = d) });
    await expect(ch.send("x", "done")).rejects.toThrow(/503/);
    while (queue.length) {
      queue.shift()!();
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(waits).toEqual(HOOK_RETRY_MS);
    expect(ids).toHaveLength(1 + HOOK_RETRY_MS.length);
    expect(new Set(ids).size).toBe(1);
    expect(gaveUp).toBe(ids[0]);
  });

  it("is only built with a long enough secret, and the event travels through the notifier", async () => {
    const base = { webhook: null, telegramToken: null, telegramChatId: null, kakaoRestKey: null, kakaoClientSecret: null, kakaoTokenFile: "k", digestMin: 0, events: [], linkUrl: null };
    expect(buildChannels({ ...base, hookUrl: "https://h", hookSecret: null })).toEqual([]);
    expect(buildChannels({ ...base, hookUrl: "https://h", hookSecret: "short" })).toEqual([]);
    const events: string[] = [];
    const f = (async (_u: string, init: RequestInit) => (events.push((init.headers as Record<string, string>)["x-devhub-event"]), new Response(null, { status: 204 }))) as typeof fetch;
    const chans = buildChannels({ ...base, hookUrl: "https://h", hookSecret: SECRET }, f);
    expect(chans.map((c) => c.name)).toEqual(["hook"]);
    const n = new Notifier(chans, ["done"]);
    await n.emit("done", "끝");
    await n.emit("start", "시작");
    expect(events).toEqual(["done"]);
  });
});
