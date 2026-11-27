import { describe, expect, it } from "vitest";
import type { Handoff } from "@/lib/runner/protocol";
import { authorsOf, continuePrompt, openWork, preview, projectName, projectSummary, recordFolder, takeoverPrompt } from "@/lib/runner/handoff";

function handoff(over: Partial<Handoff> = {}): Handoff {
  return {
    id: "20261128-0300-kim-abcd1234",
    title: "환불 금액 계산 수정",
    author: "kim",
    at: 0,
    folder: "api",
    branch: "main",
    agent: "claude-print",
    source: "agent",
    files: [],
    done: ["정수로 계산"],
    decisions: [],
    failed: [],
    next: [],
    cautions: [],
    closed: [],
    ...over,
  };
}

describe("handoff helpers", () => {
  it("names a project by its last folder, for either slash", () => {
    expect(projectName("D:\\Projects\\Shop")).toBe("Shop");
    expect(projectName("/home/kim/shop/")).toBe("shop");
  });

  it("summarizes a project: count, people when more than one, open work when any", () => {
    expect(projectSummary({ root: "/p", entries: [] })).toBe("아직 기록 없음");
    expect(projectSummary({ root: "/p", entries: [handoff()] })).toBe("기록 1건");
    expect(projectSummary({ root: "/p", entries: [handoff({ next: ["a", "b"] }), handoff({ author: "lee", next: ["c"] })] })).toBe("기록 2건 · 2명 · 남은 일 3개");
  });

  it("previews open work first, then what was done", () => {
    expect(preview(handoff({ next: ["쿠폰 환불", "문서"] }))).toBe("쿠폰 환불 / 문서");
    expect(preview(handoff())).toBe("정수로 계산");
    expect(preview(handoff({ done: [] }))).toBe("");
  });

  it("turns open work into an instruction that carries the cautions", () => {
    expect(continuePrompt(handoff({ next: ["쿠폰 환불"], cautions: ["고정 날짜 유지"] }))).toBe('"환불 금액 계산 수정" 작업에서 남은 일을 이어서 한다.\n\n남은 일:\n- 쿠폰 환불\n\n주의:\n- 고정 날짜 유지');
    expect(continuePrompt(handoff({ next: ["쿠폰 환불"] }))).not.toContain("주의");
  });

  it("rebuilds the folder a record's session worked in", () => {
    expect(recordFolder("D:\\Projects\\Shop", handoff({ folder: "api/src" }))).toBe("D:\\Projects\\Shop\\api\\src");
    expect(recordFolder("/home/kim/shop", handoff({ folder: "api" }))).toBe("/home/kim/shop/api");
    expect(recordFolder("/home/kim/shop", handoff({ folder: "" }))).toBe("/home/kim/shop");
  });
});

describe("taking over for someone who is away", () => {
  const entries = [
    handoff({ id: "a", author: "kim", at: 3, title: "환불", next: ["쿠폰 환불", "커밋"], cautions: ["고정 날짜 유지"] }),
    handoff({ id: "b", author: "lee", at: 2, title: "로그인", next: ["세션 만료 확인"] }),
    handoff({ id: "c", author: "kim", at: 1, title: "정산", next: ["커밋", "정산 배치"], cautions: ["고정 날짜 유지", "운영 DB 금지"] }),
    handoff({ id: "d", author: "park", at: 0, title: "문서" }),
  ];

  it("lists one person's open items newest first, the same text once", () => {
    expect(openWork(entries, "kim").map((w) => [w.item, w.from.id])).toEqual([
      ["쿠폰 환불", "a"],
      ["커밋", "a"],
      ["정산 배치", "c"],
    ]);
    expect(openWork(entries, "park")).toEqual([]);
  });

  it("counts people by recent activity", () => {
    expect(authorsOf(entries)).toEqual([
      { author: "kim", open: 3, records: 2, lastAt: 3 },
      { author: "lee", open: 1, records: 1, lastAt: 2 },
      { author: "park", open: 0, records: 1, lastAt: 0 },
    ]);
  });

  it("writes an instruction that checks each item first and carries the cautions once", () => {
    const text = takeoverPrompt("kim", entries);
    expect(text).toContain("이미 끝났는지");
    expect(text).toContain("- 쿠폰 환불 (환불)");
    expect(text).toContain("- 정산 배치 (정산)");
    expect(text).not.toContain("세션 만료 확인");
    expect(text.match(/고정 날짜 유지/g)).toHaveLength(1);
    expect(text).toContain("- 운영 DB 금지");
  });
});
