import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StoryStore } from "../src/story.js";
import { DEFAULT_POLICY } from "../src/governance.js";
import { TeamDesk, addMember, areasOf, buildPack, heuristicGuide, joinNotice, markStep, readTeam, reviewersFor, slugOf, writeGuide } from "../src/team.js";
import type { ChangeReport, CrewBoard, InboxItem } from "../src/protocol.js";
import { newTask } from "../src/board.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-team-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();

/** Alice built the server, Bob the web screens (with Claude), a little of both in docs. */
function repo(): string {
  const dir = fs.mkdtempSync(path.join(scratch, "r-"));
  sh(dir, "init", "-q", "-b", "main");
  const commit = (who: string, file: string, body: string, msg: string, trailer = "") => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), body);
    sh(dir, "add", "-A");
    execFileSync("git", ["-c", `user.name=${who}`, "-c", `user.email=${who.toLowerCase()}@example.invalid`, "commit", "-q", "-m", trailer ? `${msg}\n\n${trailer}` : msg], { cwd: dir, windowsHide: true });
  };
  commit("Alice", "runner/src/server.ts", "export const a = 1;\n".repeat(40), "feat: 서버 시작");
  commit("Alice", "runner/src/queue.ts", "export const q = 1;\n".repeat(30), "feat: 대기열");
  commit("Bob", "web/app/page.tsx", "export default 1;\n".repeat(50), "feat: 첫 화면", "Co-authored-by: Claude <noreply@anthropic.com>");
  commit("Bob", "web/components/nav.tsx", "export const n = 1;\n".repeat(20), "feat: 메뉴");
  commit("Alice", "web/app/page.tsx", "export default 2;\n".repeat(52), "fix: 첫 화면 오타");
  return dir;
}

const GOOD = "## 지금 어디까지 왔나\n- 결제 붙이는 중입니다\n## 지금까지 한 일\n- 주문 저장을 했습니다\n## 당신이 맡을 곳\n- web/app입니다\n## 꼭 지킬 것\n- 동의 후 커밋하세요";
const report = (o: Partial<ChangeReport>): ChangeReport => ({ id: "rp1", title: "변경", author: "Bob", createdAt: Date.now(), files: [], reviews: [], status: "open", committed: null, ...o }) as unknown as ChangeReport;

describe("team list", () => {
  it("adds, updates without losing what was set, and keeps steps only a person can mark", () => {
    const root = repo();
    expect(slugOf("Kim Minji")).toBe("kim-minji");
    expect(slugOf("김민지")).toBe("김민지");
    addMember(root, { name: "Carol", role: "프론트엔드", skills: "react, css", focus: "결제 화면" }, "Alice");
    const again = addMember(root, { name: "Carol", hoursPerWeek: 20, aliases: ["carol-k"] }, "Alice");
    expect(again).toMatchObject({ role: "프론트엔드", skills: ["react", "css"], hoursPerWeek: 20, addedBy: "Alice" });
    expect(again.aliases).toEqual(["Carol", "carol-k"]);
    expect(markStep(root, "carol", "guide", true, 5).manual.guide).toBe(5);
    expect(() => markStep(root, "carol", "commit", true)).toThrow(/직접 표시/);
    expect(readTeam(root)).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(root, ".devhub", "team.json"), "utf8")).members[0].name).toBe("Carol");
  });
});

describe("who knows which part", () => {
  const story = new StoryStore({ brain: null, authorOf: () => "Alice" });

  it("maps folders to the people who did the most there, and marks the ones that fit a role", () => {
    const root = repo();
    const tree = story.build([root], { person: "Carol" }).report.tree;
    const team = [addMember(root, { name: "Alice" }, "x"), addMember(root, { name: "Bob" }, "x")];
    const areas = areasOf(tree, team, { role: "프론트엔드", skills: ["react"], focus: "" });
    const runner = areas.find((a) => a.module === "runner/src")!;
    const web = areas.find((a) => a.module === "web/app")!;
    expect(runner.owner).toBe("Alice");
    expect(web.people).toEqual(expect.arrayContaining(["Alice", "Bob"]));
    expect(web.match).toBe(true);
    expect(runner.match).toBe(false);
    // Fitting folders come first.
    expect(areas[0].match).toBe(true);
    expect(areas.find((a) => a.module === "web/app")!.withAi).toBe(1);
  });

  it("suggests reviewers who know the touched folders, never the author, only team members", () => {
    const root = repo();
    const team = [addMember(root, { name: "Alice" }, "x"), addMember(root, { name: "Bob" }, "x"), addMember(root, { name: "Carol" }, "x")];
    const areas = areasOf(story.build([root]).report.tree, team);
    expect(reviewersFor(["runner/src/server.ts"], areas, "Bob", team)).toEqual(["Alice"]);
    expect(reviewersFor(["runner/src/server.ts"], areas, "Alice", team)).toEqual([]);
    expect(reviewersFor(["web/components/nav.tsx"], areas, "Carol", team)).toEqual(["Bob"]);
    expect(reviewersFor(["nowhere/x.ts"], areas, "Carol", team)).toEqual([]);
  });
});

describe("the pack for a person who joins", () => {
  const story = new StoryStore({ brain: null, authorOf: () => "Alice" });

  function facts(root: string) {
    const team = [addMember(root, { name: "Alice", role: "백엔드" }, "x"), addMember(root, { name: "Bob", role: "프론트" }, "x")];
    const carol = addMember(root, { name: "Carol", role: "프론트엔드", skills: ["react"], focus: "첫 화면 다듬기" }, "Alice");
    const board: CrewBoard = { root, name: "r", goal: "결제 붙이기", createdAt: 0, tasks: [{ ...newTask({ id: "t1", title: "결제 API", role: "code", detail: "", done: "", deps: [], risk: "high" }) }, { ...newTask({ id: "t2", title: "결제 버튼 문구", role: "docs", detail: "", done: "", deps: [], risk: "low" }) }], estUsd: 0, estTopUsd: 0, spentUsd: 0, ready: [], planning: false, error: null, thread: [], auto: false };
    const inbox = [{ root, project: "r", lane: "look", reason: "큼", report: report({ id: "rp1", title: "메뉴 정리", author: "Bob", files: [{ path: "web/components/nav.tsx" }] as never }) }] as unknown as InboxItem[];
    const { report: st, commits } = story.build([root], { person: "Carol", aliases: carol.aliases });
    return {
      root,
      member: carol,
      team: [...team, carol],
      story: st,
      board,
      errands: [],
      checkpoints: [],
      inbox,
      reports: [report({ id: "rp0", author: "Carol", createdAt: 100, reviews: [] }), report({ id: "rp1", author: "Bob", reviews: [{ by: "Carol", kind: "person", verdict: "approve", note: "", at: 200, commit: "x" }] as never })],
      memory: [{ id: "m1", kind: "rule", state: "confirmed", topic: "t", text: "공개 API 이름은 바꾸지 않는다", source: null, proposedBy: "Alice", proposedAt: 0, confirmedBy: "Bob", confirmedAt: 1 }] as never,
      decisions: ["2026-12-01 결제는 토스로"],
      handoffs: [{ title: "메뉴 반쯤 함", author: "Bob", at: 1, to: ["Carol"] }],
      policy: { ...DEFAULT_POLICY, requiredApprovals: 1, protectedPaths: ["runner/src/protocol.ts"], protectedApprovals: 2 },
      running: [{ name: "작업반 · 결제 API", goal: "결제", state: "working" }],
      firstCommitAt: commits.find((c) => c.author === "Carol")?.at ?? null,
      now: 1_000_000,
    };
  }

  it("has where things stand, what was done, the map, rules, buddy, first tasks and the checklist", () => {
    const root = repo();
    const p = buildPack(facts(root));
    expect(p.progress.goal).toBe("결제 붙이기");
    expect(p.progress.running).toHaveLength(1);
    // Carol has no commits yet; the history still starts at the project's first commit.
    expect(p.history.since).toBeTypeOf("number");
    expect(p.history.people).toEqual(expect.arrayContaining(["Alice", "Bob"]));
    expect(p.history.decisions).toEqual(expect.arrayContaining(["규칙 · 공개 API 이름은 바꾸지 않는다", "2026-12-01 결제는 토스로"]));
    expect(p.history.openHandoffs[0].forMe).toBe(true);
    expect(p.rules[0]).toContain("runner/src/protocol.ts는 2명");
    // Buddy: the team member who knows the fitting (web) folders best.
    expect(["Alice", "Bob"]).toContain(p.buddy);
    expect(p.areas.filter((a) => a.match).map((a) => a.module)).toEqual(expect.arrayContaining(["web/app"]));
    // First work: a review in the person's area, the safe board task (not the risky one), something to read.
    expect(p.firstTasks.map((t) => t.kind)).toEqual(expect.arrayContaining(["review", "task", "read"]));
    expect(p.firstTasks.some((t) => t.title === "결제 API")).toBe(false);
    const c = Object.fromEntries(p.checklist.map((x) => [x.id, x.done]));
    expect(c).toMatchObject({ guide: null, review: 200, report: 100, commit: null });
    const g = heuristicGuide(p);
    for (const h of ["## 지금 어디까지 왔나", "## 지금까지 한 일", "## 당신이 맡을 곳", "## 첫 주에 할 일", "## 물어볼 사람", "## 꼭 지킬 것"]) expect(g).toContain(h);
    expect(joinNotice(p)).toMatch(/Carol님 합류 \(프론트엔드\)\. 맡을 곳 .*web\/app.*버디/);
  });

  it("the AI writes the guide from the facts; without an answer in the right shape the plain guide stays", async () => {
    const root = repo();
    const p = buildPack(facts(root));
    let seen = "";
    const ok = await writeGuide({ kind: "local", model: "m", judge: async () => null, complete: async (_s, m) => ((seen = String(m[0].content)), GOOD) }, p);
    expect(ok.by).toBe("ai");
    expect(JSON.parse(seen).member.name).toBe("Carol");
    const bad = await writeGuide({ kind: "api", model: "m", judge: async () => null, complete: async () => "잘 모르겠습니다" }, p);
    expect(bad.by).toBe("heuristic");
    // Third-person "~다" prose is not a guide for the person.
    const plain = await writeGuide({ kind: "local", model: "m", judge: async () => null, complete: async () => GOOD.replace(/입니다|했습니다|하세요/g, "이다") }, p);
    expect(plain.by).toBe("heuristic");
    // A line that repeats the instructions is dropped.
    const echo = await writeGuide({ kind: "local", model: "m", judge: async () => null, complete: async () => GOOD + "\n- 과장이나 칭찬 없이 쓰고 이모지는 사용하지 마세요." }, p);
    expect(echo.by).toBe("ai");
    expect(echo.guide).not.toContain("이모지");
  });

  it("the desk: adding someone writes and saves the pack and tells the team; steps keep a written guide", async () => {
    const root = repo();
    addMember(root, { name: "Alice" }, "x");
    addMember(root, { name: "Bob" }, "x");
    const notes: string[] = [];
    const told: string[] = [];
    const desk = new TeamDesk({
      brain: { kind: "local", model: "m", judge: async () => null, complete: async () => GOOD },
      story: (r, person, aliases) => story.build([r], { person, aliases }),
      board: () => null,
      duet: () => ({ errands: [], checkpoints: [] }),
      inbox: () => [],
      reports: () => [],
      memory: () => [],
      decisions: () => [],
      handoffs: () => [],
      policy: () => DEFAULT_POLICY,
      running: () => [],
      notify: (t) => notes.push(t),
      tell: async (_r, who, text) => {
        told.push(`${who.name}: ${text}`);
        return ["telegram"];
      },
      log: () => {},
    });
    const m = desk.add(root, { name: "Carol", role: "프론트엔드" }, "Alice");
    await new Promise((r) => setTimeout(r, 50));
    expect(notes[0]).toContain("Carol님 합류");
    expect(notes[0]).toContain("본인에게도 보냈습니다");
    expect(told[0]).toMatch(/^Carol: Carol님, .* 환영합니다/);
    expect(told[0]).toContain("결제 붙이는 중입니다");
    const saved = fs.readFileSync(path.join(root, ".devhub", "onboarding", "carol.md"), "utf8");
    expect(saved).toContain("# Carol님 합류 안내");
    expect(saved).toContain("결제 붙이는 중입니다");
    expect(saved).toContain("## 코드 지도");
    const after = desk.step(root, m.id, "guide", true);
    expect(after.by).toBe("ai");
    expect(after.checklist.find((c) => c.id === "guide")?.done).not.toBeNull();
    expect(desk.reviewers(root, ["runner/src/server.ts"], "Bob")).toEqual(["Alice"]);
    expect(desk.summary(root)).toContain("Carol (프론트엔드)");
  });
});
