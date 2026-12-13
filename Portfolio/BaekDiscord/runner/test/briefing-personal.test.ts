import { describe, expect, it } from "vitest";
import { personalBriefing, type PersonalInput } from "../src/teamwork.js";

const NOW = Date.UTC(2026, 11, 12, 0, 0);
const H = 3_600_000;
const run = (o: Partial<PersonalInput["worklog"][number]>): PersonalInput["worklog"][number] => ({ name: "작업", cwd: "D:/w/shop", endedAt: NOW - H, status: "exited", exitCode: 0, git: { branch: "main", insertions: 10, deletions: 2, files: [] }, usage: null, author: "정모", stopReason: null, ...o });
const item = (title: string, author: string, lane: "quick" | "look" | "commit" | "fix", reviewers?: string[]) => ({ project: "shop", lane, reviewers, report: { title, author } });

describe("personal briefing", () => {
  it("puts what waits on the person first, then their changes and their sessions since yesterday", () => {
    const text = personalBriefing(
      {
        me: ["정모"],
        worklog: [run({}), run({ name: "결제 시험", exitCode: 1, usage: { costUsd: 0.4 } as never }), run({ name: "남의 것", author: "민수" }), run({ name: "옛날", endedAt: NOW - 30 * H })],
        inbox: [item("메뉴 정리", "민수", "look", ["정모"]), item("문구", "지은", "quick"), item("주문 저장", "정모", "commit"), item("환불", "정모", "fix")],
        waiting: [{ title: "계획 확인: 결제 붙이기", kind: "plan" }],
        handoffs: [{ title: "장바구니 반쯤", author: "민수", at: NOW - 2 * H, to: ["정모"], project: "shop" }],
      },
      NOW,
    )!;
    expect(text.split("\n")).toEqual([
      "나를 기다리는 것",
      "- 검토 부탁: 메뉴 정리 (shop, 민수)",
      "- 그 밖의 결재함 1건",
      "- 확인 대기: 계획 확인: 결제 붙이기",
      "- 넘겨받은 일: 장바구니 반쯤 (shop, 민수)",
      "내 변경 2건: 커밋만 남음 1, 고칠 것 1",
      "어제부터 내 세션 2개 (멈춤·실패 1) · 바뀐 줄 24 · 추정 $0.40",
      "- 다시 볼 것: 결제 시험 (shop)",
    ]);
  });

  it("names products that are down or failed, and counts old uncommitted and unpushed work", () => {
    const text = personalBriefing(
      {
        me: ["정모"],
        worklog: [],
        inbox: [],
        waiting: [],
        handoffs: [],
        products: [
          { name: "shop", flags: [{ kind: "down", text: "배포 응답 없음 (502)" }, { kind: "unpushed", text: "푸시 안 한 커밋 3개" }] },
          { name: "blog", flags: [{ kind: "dirty", text: "미커밋 변경 4개" }] },
          { name: "quiet", flags: [] },
        ],
      },
      NOW,
    );
    expect(text).toBe("제품 살필 것\n- shop: 배포 응답 없음 (502)\n- 푸시 안 한 커밋: shop\n- 사흘 넘게 미커밋: blog");
  });

  it("says nothing when nothing concerns the person", () => {
    expect(personalBriefing({ me: ["정모"], worklog: [run({ author: "민수" })], inbox: [], waiting: [], handoffs: [] }, NOW)).toBeNull();
    expect(personalBriefing({ me: ["정모"], worklog: [], inbox: [item("문구", "지은", "quick")], waiting: [], handoffs: [] }, NOW)).toBe("결재함 1건");
  });
});
