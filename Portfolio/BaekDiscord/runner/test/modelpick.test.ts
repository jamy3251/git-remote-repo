import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StrengthBook, autoPick, budgetOf, classify, depthOfModel, parsePickTag, pickTag } from "../src/modelpick.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-pick-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const both = { claude: true, codex: true };
const u = (week: number | null, win: number | null, extra: { projectedPercent?: number; resetsAt?: number } = {}) => ({ week: { percent: week, ...extra }, window: { percent: win } });

describe("picking the model for the work", () => {
  it("reads the kind of work and how deep it needs", () => {
    expect(classify("결제 모듈 구조를 바꾸는 설계를 해 줘")).toMatchObject({ kind: "design", depth: "deep" });
    expect(classify("로그인하면 가끔 500 오류가 나는 원인 찾아줘")).toMatchObject({ kind: "debug", depth: "deep" });
    expect(classify("README 설명 정리해 줘")).toMatchObject({ kind: "docs", depth: "light" });
    expect(classify("버튼 문구 오타 고쳐")).toMatchObject({ kind: "small", depth: "light" });
    expect(classify("장바구니에 쿠폰 기능 추가해 줘")).toMatchObject({ kind: "code", depth: "normal" });
    const big = `쿠폰 기능 추가\n${Array.from({ length: 6 }, (_, i) => `- 단계 ${i}`).join("\n")}`;
    expect(classify(big)).toMatchObject({ kind: "code", depth: "deep" });
  });

  it("knows how deep a model thinks", () => {
    expect(depthOfModel("claude-opus-5-5", "medium")).toBe("deep");
    expect(depthOfModel("claude-haiku-5-5", null)).toBe("light");
    expect(depthOfModel("claude-sonnet-5-5", "high")).toBe("deep");
    expect(depthOfModel("claude-sonnet-5-5", "low")).toBe("light");
    expect(depthOfModel("gpt-6-mini", "xhigh")).toBe("normal");
    expect(depthOfModel(null, null)).toBeNull();
  });

  it("reads the room left in the limits, and tokens about to be lost", () => {
    const now = Date.parse("2026-12-17T00:00:00Z");
    expect(budgetOf(null).budget).toBe("normal");
    expect(budgetOf(u(97, 10)).budget).toBe("out");
    expect(budgetOf(u(80, 10)).budget).toBe("tight");
    expect(budgetOf(u(50, 10, { projectedPercent: 130 })).budget).toBe("tight");
    expect(budgetOf(u(20, 10)).budget).toBe("plenty");
    expect(budgetOf(u(45, 50, { resetsAt: now + 10 * 3_600_000 }), now)).toMatchObject({ budget: "plenty", why: expect.stringContaining("곧 초기화") });
  });

  it("steps down when tokens are short, but never below what the work needs", () => {
    expect(autoPick({ prompt: "README 문서 정리", available: both, usage: u(50, 50) })).toMatchObject({ agent: "claude", model: "haiku", effort: "low", depth: "light" });
    const design = autoPick({ prompt: "인증 구조 설계 다시 잡아줘", available: both, usage: u(85, 10) })!;
    expect(design).toMatchObject({ depth: "normal", model: "sonnet" });
    expect(design.why.join(" ")).toContain("빠듯");
    const out = autoPick({ prompt: "인증 구조 설계 다시 잡아줘", available: both, usage: u(98, 10) })!;
    expect(out.depth).toBe("normal");
    expect(out.warn).toContain("한도");
    expect(autoPick({ prompt: "쿠폰 기능 추가해 줘", available: both, usage: u(10, 10) })).toMatchObject({ depth: "deep", model: "opus" });
    expect(autoPick({ prompt: "오타 고쳐", available: both, usage: u(90, 10), floor: "deep" })).toMatchObject({ depth: "deep" });
    expect(autoPick({ prompt: "x", available: { claude: false, codex: false }, usage: null })).toBeNull();
    expect(autoPick({ prompt: "쿠폰 기능 추가해 줘", agent: "codex", available: both, usage: u(50, 50) })).toMatchObject({ agent: "codex", model: null, effort: "medium", preset: "codex" });
  });

  it("learns what works here: a depth that keeps failing steps up, the AI that does a kind better is picked", () => {
    const book = StrengthBook.at(scratch);
    book.record("claude", "light", "docs", false);
    book.record("claude", "light", "docs", false);
    const up = autoPick({ prompt: "README 문서 정리", available: both, usage: u(50, 50), book })!;
    expect(up).toMatchObject({ depth: "normal", model: "sonnet" });
    expect(up.why.join(" ")).toContain("2번 실패");
    for (let i = 0; i < 4; i++) {
      book.record("codex", "normal", "code", true);
      book.record("claude", "normal", "code", i === 0);
    }
    const p = autoPick({ prompt: "장바구니에 쿠폰 기능 추가해 줘", available: both, usage: u(50, 50), book })!;
    expect(p.agent).toBe("codex");
    expect(p.why.join(" ")).toContain("codex가 더 잘함(4/4 대 1/4)");
    // kept on disk
    expect(StrengthBook.at(scratch).get("codex", "normal", "code").done).toBe(4);
    expect(parsePickTag(["x", pickTag(p)])).toEqual({ agent: "codex", depth: "normal", kind: "code" });
    expect(parsePickTag(["pick:gpt:deep:code"])).toBeNull();
  });
});
