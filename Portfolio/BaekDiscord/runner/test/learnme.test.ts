import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ActivityLog, dayStart } from "../src/activity.js";
import { failureKind, matchNotes, MeNotes, parseChangelog, parseReleasesAtom, patchNotes, proposalsFrom, usageProfile, CLAUDE_CHANGELOG, CODEX_RELEASES, type Fetch } from "../src/learnme.js";
import type { WorkLogEntry } from "../src/protocol.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-learnme-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const NOW = dayStart("2026-12-15") + 12 * 3_600_000;
const H = 3_600_000;
const entry = (o: Partial<WorkLogEntry> & { startedAt: number }): WorkLogEntry => ({
  id: "w",
  name: "s",
  preset: "claude",
  cwd: path.join(scratch, "shop"),
  goal: null,
  prompt: null,
  endedAt: o.startedAt + H,
  status: "exited",
  exitCode: 0,
  bytes: 0,
  tail: [],
  git: null,
  summary: "",
  summarySource: "heuristic",
  ...o,
});

const CHANGELOG = `# Changelog

## 2.1.3

- Added \`--resume\` picker for past sessions
- Hooks: PreToolUse now receives the tool's file path
- Fixed a typo in the welcome screen

## 2.1.2 (2026-12-01)

- MCP servers can be added with a project scope
- Windows: ConPTY output no longer drops colors
`;
const ATOM = `<?xml version="1.0"?><feed><entry><title>rust-v0.70.0</title><link rel="alternate" href="https://github.com/openai/codex/releases/tag/rust-v0.70.0"/><updated>2026-12-10T00:00:00Z</updated><content type="html">&lt;ul&gt;&lt;li&gt;New sandbox approval mode for workspace writes&lt;/li&gt;&lt;li&gt;Faster startup&lt;/li&gt;&lt;/ul&gt;</content></entry></feed>`;

describe("usage profile", () => {
  it("reads working hours, presets, failures, folders and words from this PC's records only", () => {
    const log = new ActivityLog(path.join(scratch, "act"), () => NOW - 2 * H);
    log.record({ who: "나", whoKind: "person", kind: "report.review", text: "동의" });
    log.record({ who: "나", whoKind: "person", kind: "report.review", text: "동의" });
    log.record({ who: "나", whoKind: "person", kind: "share.create", text: "링크", result: "fail" });
    const late = dayStart("2026-12-14") + 23 * H;
    const work: WorkLogEntry[] = [
      entry({ startedAt: late, preset: "claude", goal: "결제 화면 버튼 고치기", git: { branch: "main", insertions: 1, deletions: 0, files: ["web/components/pay.tsx", "web/components/cart.tsx"] } }),
      entry({ startedAt: late + H, preset: "claude", goal: "결제 시험 추가", git: { branch: "main", insertions: 1, deletions: 0, files: ["web/components/pay.test.tsx"] } }),
      entry({ startedAt: late - H, preset: "codex", status: "exited", exitCode: 1, tail: ["Error: rate limit reached (429)"] }),
      entry({ startedAt: late - 2 * H, preset: "codex", status: "killed", exitCode: null }),
      entry({ startedAt: late - 3 * H, preset: "codex", stopReason: "토큰 상한 넘음", status: "killed" }),
      entry({ startedAt: NOW - 40 * 24 * H, preset: "shell" }), // older than the window
    ];
    const p = usageProfile({ activity: log, worklog: work, now: NOW, days: 30 });
    expect(p.sessions).toBe(5);
    expect(p.presets.map((x) => [x.preset, x.count, x.failed])).toEqual([
      ["codex", 3, 3],
      ["claude", 2, 0],
    ]);
    expect(p.features[0]).toEqual({ kind: "report.review", count: 2 });
    expect(p.failures.map((f) => f.kind)).toEqual(expect.arrayContaining(["codex: 사용 한도", "codex: 사람이 멈춤", "codex: 토큰 상한", "share.create"]));
    expect(p.folders[0]).toEqual({ folder: "shop/web/components", count: 3 });
    expect(p.words.find((w) => w.word === "결제")).toEqual({ word: "결제", count: 2 });
    expect(p.peak).not.toBeNull();
    expect(p.hours.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);

    const lines = proposalsFrom(p);
    expect(lines.some((l) => /^주로 \d+시~\d+시에 작업한다$/.test(l))).toBe(true);
    expect(lines).toContain("가장 많이 쓰는 에이전트: codex (30일에 3번)");
    expect(lines.find((l) => l.startsWith("codex 실패가 잦다(3/3)"))).toBeTruthy();
    expect(lines).toContain("자주 고치는 곳: shop/web/components");
  });

  it("buckets failures the person can act on", () => {
    expect(failureKind({ status: "exited", exitCode: 0, tail: [] })).toBeNull();
    expect(failureKind({ status: "exited", exitCode: 1, tail: ["FAIL test/a.test.ts", "1 test failed"] })).toBe("시험 실패");
    expect(failureKind({ status: "exited", exitCode: 2, tail: ["src/a.ts(3,1): error TS2304"] })).toBe("빌드·타입 오류");
    expect(failureKind({ status: "exited", exitCode: 1, tail: ["Permission denied"] })).toBe("권한 거절");
  });
});

describe("patch notes", () => {
  it("parses the Claude Code changelog and the Codex releases feed", () => {
    const c = parseChangelog(CHANGELOG);
    expect(c.map((n) => n.version)).toEqual(["2.1.3", "2.1.2"]);
    expect(c[1].at).toBe(Date.parse("2026-12-01"));
    expect(c[0].lines).toHaveLength(3);
    const x = parseReleasesAtom(ATOM);
    expect(x[0]).toMatchObject({ tool: "codex", version: "0.70.0", url: "https://github.com/openai/codex/releases/tag/rust-v0.70.0" });
    expect(x[0].lines).toEqual(["New sandbox approval mode for workspace writes", "Faster startup"]);
  });

  it("fetches only the two public addresses, and one failing source does not stop the other", async () => {
    const asked: Array<{ url: string; body: unknown }> = [];
    const f: Fetch = async (url, init) => {
      asked.push({ url, body: init?.body ?? null });
      if (url === CLAUDE_CHANGELOG) return new Response(CHANGELOG);
      return new Response("down", { status: 503 });
    };
    const r = await patchNotes(f, NOW);
    expect(asked.map((a) => a.url).sort()).toEqual([CLAUDE_CHANGELOG, CODEX_RELEASES].sort());
    expect(asked.every((a) => a.body === null)).toBe(true);
    expect(r.notes.map((n) => n.version)).toEqual(["2.1.3", "2.1.2"]);
    expect(r.sources).toEqual(expect.arrayContaining([{ name: "Claude Code", ok: true, count: 2, error: null }, { name: "Codex", ok: false, count: 0, error: "HTTP 503" }]));
  });

  it("keeps the lines that touch what the person uses, newest first", () => {
    const work = [entry({ startedAt: NOW - H, preset: "codex", status: "exited", exitCode: 1, tail: ["Permission denied"] }), entry({ startedAt: NOW - 2 * H, preset: "claude" })];
    const p = usageProfile({ worklog: work, now: NOW });
    const notes = [...parseChangelog(CHANGELOG), ...parseReleasesAtom(ATOM)];
    const m = matchNotes(p, notes);
    expect(m.find((x) => x.line.includes("typo"))).toBeUndefined();
    expect(m.find((x) => x.line.startsWith("Hooks"))?.topic).toBe("hook");
    expect(m.find((x) => x.line.includes("sandbox approval"))).toMatchObject({ tool: "codex", topic: "권한" });
    expect(m.find((x) => x.line.includes("sandbox approval"))!.why).toContain("Codex 0.70.0의 권한 변경");
    // A person who never uses Codex gets no Codex lines.
    const claudeOnly = usageProfile({ worklog: [entry({ startedAt: NOW - H, preset: "claude" })], now: NOW });
    expect(matchNotes(claudeOnly, notes).some((x) => x.tool === "codex")).toBe(false);
    expect(matchNotes(p, notes, 1)).toHaveLength(1);
  });
});

describe("notes about me", () => {
  it("proposes, lets the person keep, edit or drop, and puts only kept lines in the prompt", () => {
    let t = 1000;
    const me = new MeNotes(path.join(scratch, "me", "me.json"), () => t++);
    expect(me.promptBlock()).toBe("");
    const added = me.propose(["주로 22시~1시에 작업한다", "자주 고치는 곳: shop/web", "토큰 sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789 메모"]);
    expect(added).toHaveLength(3);
    expect(added.every((n) => n.state === "proposed")).toBe(true);
    expect(added[2].text).not.toContain("ABCDEFGHIJKLMNOP");
    expect(me.propose(["주로 22시~1시에 작업한다"])).toHaveLength(0);
    expect(me.promptBlock()).toBe("");
    me.confirm(added[0].id);
    me.edit(added[1].id, "  결제 화면을 주로 맡는다 ");
    me.reject(added[2].id);
    expect(me.propose(["토큰 sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789 메모"])).toHaveLength(0); // dropped stays dropped
    expect(me.promptBlock()).toBe("[이 사람의 작업 방식 (본인이 확인한 메모)]\n- 주로 22시~1시에 작업한다\n- 결제 화면을 주로 맡는다");
    expect(me.propose(["리뷰는 Codex에 맡긴다"], "사람")[0].state).toBe("confirmed");
    expect(() => me.edit(added[0].id, "   ")).toThrow();
    expect(() => me.confirm("me-nope")).toThrow();
    // The block stays under its size.
    me.propose(Array.from({ length: 30 }, (_, i) => `${i}번째 아주 긴 메모 ${"가".repeat(80)}`), "사람");
    expect(me.promptBlock().length).toBeLessThanOrEqual(1200);
  });
});
