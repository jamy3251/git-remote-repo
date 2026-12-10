import { describe, expect, it } from "vitest";
import type { SessionUsage, WorkLogEntry } from "../lib/runner/protocol";
import { fmtTokens, fmtUsd, usageText, usageTotals, dailyUsage } from "../lib/runner/usage";

const NOW = new Date(2026, 10, 28, 15, 0).getTime();
const u = (costUsd: number, priced = true): SessionUsage => ({ inputTokens: 1000, outputTokens: 500, cacheReadTokens: 8000, cacheWriteTokens: 500, costUsd, models: ["claude-opus-5-5"], priced });
const entry = (over: Partial<WorkLogEntry>): WorkLogEntry => ({
  id: "x",
  name: "n",
  preset: "claude-print",
  cwd: "/p",
  goal: null,
  prompt: null,
  startedAt: NOW - 60_000,
  endedAt: NOW - 1000,
  status: "exited",
  exitCode: 0,
  bytes: 0,
  tail: [],
  git: null,
  summary: "",
  summarySource: "heuristic",
  ...over,
});

describe("usage totals", () => {
  it("splits today and the last 7 days, and ranks people by cost", () => {
    const t = usageTotals(
      [
        entry({ id: "a", usage: u(1.5), author: "kim" }),
        entry({ id: "b", usage: u(0.5), author: "lee", endedAt: NOW - 2 * 24 * 60 * 60_000 }),
        entry({ id: "c", usage: u(9), author: "kim", endedAt: NOW - 10 * 24 * 60 * 60_000 }),
        entry({ id: "d" }),
      ],
      NOW,
    )!;
    expect(t.today).toMatchObject({ sessions: 1, tokens: 10_000, costUsd: 1.5 });
    expect(t.week).toMatchObject({ sessions: 2, costUsd: 2 });
    expect(t.byAuthor.map((a) => [a.author, a.costUsd])).toEqual([
      ["kim", 1.5],
      ["lee", 0.5],
    ]);
    expect(usageTotals([entry({})], NOW)).toBeNull();
  });

  it("formats", () => {
    expect(fmtTokens(950)).toBe("950");
    expect(fmtTokens(12_345)).toBe("12k");
    expect(fmtTokens(1_234_567)).toBe("1.2M");
    expect(fmtUsd(0.004)).toBe("<$0.01");
    expect(fmtUsd(0.42)).toBe("$0.42");
    expect(usageText(u(0.42))).toBe("10k 토큰 · $0.42");
    expect(usageText(u(0, false))).toBe("10k 토큰");
  });
});

describe("daily usage", () => {
  it("puts each session on its day, oldest first, with empty days at 0", () => {
    const day = 24 * 60 * 60_000;
    const got = dailyUsage([entry({ endedAt: NOW, usage: u(1) }), entry({ endedAt: NOW - day, usage: u(2) }), entry({ endedAt: NOW - 30 * day, usage: u(9) }), entry({ endedAt: NOW })], NOW, 3);
    expect(got.map((d) => [d.day, d.costUsd, d.sessions])).toEqual([["11/26", 0, 0], ["11/27", 2, 1], ["11/28", 1, 1]]);
  });
});
