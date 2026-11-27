import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Handoff, HandoffProject } from "../src/protocol.js";
import { JobQueue, QUEUE_MAX } from "../src/queue.js";
import { briefingText, findTemplateRoot, issuePrompt, listTemplates, nextBriefingAt, parseBriefingAt, parseIssues, parseTemplate, saveTemplate } from "../src/teamwork.js";
import { compactHandoffs, initHandoffs, listHandoffs, writeHandoff } from "../src/handoff.js";
import { applyWorktree, createWorktree, discardWorktree } from "../src/worktree.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-team-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const DAY = 24 * 60 * 60_000;
const NOW = Date.parse("2026-11-28T00:00:00Z");

function handoff(over: Partial<Handoff> = {}): Handoff {
  return { id: "h", title: "제목", author: "kim", at: NOW, folder: "", branch: null, agent: "claude-print", source: "agent", files: [], done: [], decisions: [], failed: [], next: [], cautions: [], closed: [], ...over };
}

describe("job queue", () => {
  it("starts jobs in order, stops when full, lets a busy folder wait without blocking", () => {
    const q = new JobQueue();
    const a = q.add({ preset: "x", name: "a" });
    const b = q.add({ preset: "x", name: "b" });
    const c = q.add({ preset: "x", name: "c" });
    expect(a.req.queue).toBe(false);
    let slots = 1;
    const started = q.drain((j) => {
      if (j.id === a.id) return { result: "busy", reason: "폴더 사용 중" };
      if (slots === 0) return { result: "full" };
      slots--;
      return { result: "started" };
    });
    expect(started.map((j) => j.req.name)).toEqual(["b"]);
    expect(q.list().map((j) => [j.req.name, j.waiting])).toEqual([
      ["a", "폴더 사용 중"],
      ["c", null],
    ]);
    expect(q.remove(c.id)).toBe(true);
    expect(q.remove("nope")).toBe(false);
    expect(q.drain(() => ({ result: "failed" }))).toEqual([]);
    expect(q.size).toBe(0);
  });

  it("is bounded", () => {
    const q = new JobQueue();
    for (let i = 0; i < QUEUE_MAX; i++) q.add({ preset: "x" });
    expect(() => q.add({ preset: "x" })).toThrow(/가득/);
  });
});

describe("task templates", () => {
  it("are read from the nearest .devhub/templates and saved without overwriting", () => {
    const proj = path.join(scratch, "tpl");
    const deep = path.join(proj, "api", "src");
    fs.mkdirSync(deep, { recursive: true });
    expect(findTemplateRoot(deep, scratch)).toBeNull();
    const a = saveTemplate(proj, { title: "릴리스 점검", prompt: "버전과 변경 기록을 확인한다", goal: "점검 표 완성", preset: "claude-print" });
    const b = saveTemplate(proj, { title: "릴리스 점검", prompt: "두 번째" });
    expect([a.id, b.id]).toEqual(["릴리스-점검", "릴리스-점검-2"]);
    expect(findTemplateRoot(deep, scratch)).toBe(proj);
    expect(listTemplates(proj)).toEqual([
      { id: "릴리스-점검", title: "릴리스 점검", prompt: "버전과 변경 기록을 확인한다", goal: "점검 표 완성", preset: "claude-print" },
      { id: "릴리스-점검-2", title: "릴리스 점검", prompt: "두 번째", goal: null, preset: null },
    ]);
    expect(() => saveTemplate(proj, { title: "", prompt: "x" })).toThrow();
    expect(saveTemplate(proj, { title: "p", prompt: "x", preset: "../bad" }).preset).toBeNull();
  });

  it("a hand-written file without front matter is the prompt itself", () => {
    expect(parseTemplate("note", "그냥 지시\n둘째 줄\n")).toEqual({ id: "note", title: "note", prompt: "그냥 지시\n둘째 줄", goal: null, preset: null });
  });
});

describe("GitHub issues", () => {
  it("are reduced to what a task needs, with secrets masked", () => {
    const json = JSON.stringify([
      { number: 12, title: "로그인 유지 안 됨", body: "키 sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 로 재현", url: "https://github.com/o/r/issues/12", labels: [{ name: "bug" }] },
      { title: "번호 없음" },
    ]);
    const issues = parseIssues(json);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ number: 12, labels: ["bug"] });
    expect(issues[0].body).not.toContain("abcdefghijklmnop");
    const prompt = issuePrompt(issues[0]);
    expect(prompt.startsWith("GitHub 이슈 #12를 처리한다: 로그인 유지 안 됨")).toBe(true);
    expect(prompt).toContain("닫지는 않는다");
  });
});

describe("team briefing", () => {
  it("parses the time and finds the next one", () => {
    expect(parseBriefingAt("9:05")).toBe("09:05");
    expect(parseBriefingAt("25:00")).toBeNull();
    expect(parseBriefingAt(undefined)).toBeNull();
    const now = new Date(2026, 10, 28, 8, 0).getTime();
    expect(new Date(nextBriefingAt("09:00", now)).getHours()).toBe(9);
    expect(nextBriefingAt("09:00", now) - now).toBe(60 * 60_000);
    expect(nextBriefingAt("07:00", now) - now).toBe(23 * 60 * 60_000);
  });

  it("lists the last day's records per project with open work, and says nothing when there are none", () => {
    const projects: HandoffProject[] = [
      { root: "/w/shop", entries: [handoff({ author: "lee", title: "올림으로 변경", next: ["호출부 확인"] }), handoff({ title: "내림으로 수정", next: ["호출부 확인", "커밋"] }), handoff({ title: "옛 기록", at: NOW - 2 * DAY })] },
      { root: "/w/quiet", entries: [handoff({ at: NOW - 3 * DAY })] },
    ];
    const text = briefingText(projects, NOW)!;
    expect(text).toMatch(/^\[DevHub\] 팀 브리핑/);
    expect(text).toContain("shop · 기록 2건 (lee, kim)");
    expect(text).toContain("- lee: 올림으로 변경");
    expect(text).not.toContain("옛 기록");
    expect(text).not.toContain("quiet");
    expect(text.match(/호출부 확인/g)).toHaveLength(1);
    expect(briefingText([projects[1]], NOW)).toBeNull();
  });
});

describe("compacting old records", () => {
  it("folds old records into one, keeping decisions, open work and who wrote them", () => {
    const proj = path.join(scratch, "compact");
    fs.mkdirSync(proj);
    initHandoffs(proj);
    writeHandoff(proj, handoff({ id: "a", at: NOW - 90 * DAY, title: "첫 작업", decisions: ["내림"], next: ["쿠폰", "문서"] }));
    writeHandoff(proj, handoff({ id: "b", at: NOW - 70 * DAY, author: "lee", title: "둘째", closed: ["문서"], cautions: ["운영 DB 금지"] }));
    writeHandoff(proj, handoff({ id: "c", at: NOW - DAY, title: "최근" }));
    const r = compactHandoffs(proj, 60, NOW)!;
    expect(r.folded).toBe(2);
    const left = listHandoffs(proj);
    expect(left.map((h) => h.id)).toEqual(["c", expect.stringMatching(/^archive-/)]);
    const archive = left[1];
    expect(archive.title).toContain("(2건)");
    expect(archive.done).toEqual([expect.stringContaining("lee: 둘째"), expect.stringContaining("kim: 첫 작업")]);
    expect(archive.decisions).toEqual(["kim: 내림"]);
    expect(archive.cautions).toEqual(["lee: 운영 DB 금지"]);
    expect(archive.next).toEqual(["쿠폰"]);
    // Nothing old enough (one record, or the archive itself): no change.
    expect(compactHandoffs(proj, 60, NOW)).toBeNull();
  });
});

describe("worktrees", () => {
  const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const repo = path.join(scratch, "repo");
  fs.mkdirSync(path.join(repo, "app"), { recursive: true });
  fs.mkdirSync(path.join(repo, "other"), { recursive: true });
  fs.writeFileSync(path.join(repo, "app", "a.txt"), "one\n");
  fs.writeFileSync(path.join(repo, "other", "big.txt"), "not needed\n");
  sh(repo, "init", "-q");
  sh(repo, "config", "user.name", "t");
  sh(repo, "config", "user.email", "t@example.com");
  sh(repo, "config", "core.autocrlf", "false");
  sh(repo, "add", ".");
  sh(repo, "commit", "-qm", "init");

  it("checks out only the session's folder on a new branch, and applies its changes back", () => {
    const wt = createWorktree(path.join(repo, "app"), "s1");
    expect(wt.branch).toBe("devhub/s1");
    expect(wt.path.startsWith(path.join(scratch, ".devhub-worktrees"))).toBe(true);
    expect(fs.readFileSync(path.join(wt.cwd, "a.txt"), "utf8")).toBe("one\n");
    expect(fs.existsSync(path.join(wt.path, "other", "big.txt"))).toBe(false);
    fs.writeFileSync(path.join(wt.cwd, "a.txt"), "two\n");
    fs.writeFileSync(path.join(wt.cwd, "new.txt"), "added\n");
    // The original folder is untouched until applied.
    expect(fs.readFileSync(path.join(repo, "app", "a.txt"), "utf8")).toBe("one\n");
    const done = applyWorktree(wt);
    expect(done).toMatchObject({ state: "applied", error: null });
    expect(fs.readFileSync(path.join(repo, "app", "a.txt"), "utf8")).toBe("two\n");
    expect(fs.readFileSync(path.join(repo, "app", "new.txt"), "utf8")).toBe("added\n");
    expect(fs.existsSync(wt.path)).toBe(false);
    expect(sh(repo, "branch", "--list", "devhub/s1").trim()).toBe("");
    expect(() => applyWorktree(done)).toThrow();
    fs.rmSync(path.join(repo, "app", "new.txt"));
    sh(repo, "checkout", "--", ".");
  });

  it("keeps the worktree when its patch no longer applies, and discards on request", () => {
    const wt = createWorktree(path.join(repo, "app"), "s2");
    fs.writeFileSync(path.join(wt.cwd, "a.txt"), "from worktree\n");
    fs.writeFileSync(path.join(repo, "app", "a.txt"), "changed meanwhile\n");
    const r = applyWorktree(wt);
    expect(r.state).toBe("kept");
    expect(r.error).toMatch(/적용되지 않습니다/);
    expect(fs.readFileSync(path.join(repo, "app", "a.txt"), "utf8")).toBe("changed meanwhile\n");
    const gone = discardWorktree(r);
    expect(gone.state).toBe("discarded");
    expect(fs.existsSync(wt.path)).toBe(false);
    sh(repo, "checkout", "--", ".");
  });

  it("starts from the folder as it is, so uncommitted work is in it and the result applies back", () => {
    fs.writeFileSync(path.join(repo, "app", "a.txt"), "uncommitted\n");
    const wt = createWorktree(path.join(repo, "app"), "s4");
    expect(fs.readFileSync(path.join(wt.cwd, "a.txt"), "utf8")).toBe("uncommitted\n");
    // The original is left exactly as it was.
    expect(fs.readFileSync(path.join(repo, "app", "a.txt"), "utf8")).toBe("uncommitted\n");
    fs.appendFileSync(path.join(wt.cwd, "a.txt"), "and more\n");
    expect(applyWorktree(wt)).toMatchObject({ state: "applied", error: null });
    expect(fs.readFileSync(path.join(repo, "app", "a.txt"), "utf8")).toBe("uncommitted\nand more\n");
    sh(repo, "checkout", "--", ".");
  });

  it("refuses a folder outside git", () => {
    const plain = path.join(scratch, "plain");
    fs.mkdirSync(plain);
    expect(() => createWorktree(plain, "s3")).toThrow(/git 저장소/);
  });
});
