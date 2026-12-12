import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Handoff, HandoffProject } from "../src/protocol.js";
import { JobQueue, QUEUE_MAX } from "../src/queue.js";
import { pruneDiffs } from "../src/worklog.js";
import { briefingText, findTemplateRoot, issuePrompt, listTemplates, nextBriefingAt, parseBriefingAt, parseIssues, parseTemplate, saveTemplate, templateVars, fillTemplate } from "../src/teamwork.js";
import { compactHandoffs, initHandoffs, listHandoffs, writeHandoff } from "../src/handoff.js";
import { applyWorktree, branchWorktree, createWorktree, discardWorktree, pushWorktreeBranch } from "../src/worktree.js";

// Real path: on Windows CI the temp folder is an 8.3 short name (RUNNER~1); results come back long.
const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "devhub-team-")));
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

  it("survives a restart through its file, and a broken file is an empty queue", () => {
    const file = path.join(scratch, "q", "queue.json");
    const q = new JobQueue(file);
    const a = q.add({ preset: "x", name: "a" });
    q.add({ preset: "x", name: "b" });
    q.drain((j) => (j.id === a.id ? { result: "busy", reason: "폴더 사용 중" } : { result: "full" }));
    const again = new JobQueue(file);
    expect(again.list().map((j) => [j.req.name, j.waiting])).toEqual([
      ["a", "폴더 사용 중"],
      ["b", null],
    ]);
    again.remove(a.id);
    expect(new JobQueue(file).list().map((j) => j.req.name)).toEqual(["b"]);
    fs.writeFileSync(file, "{not json");
    expect(new JobQueue(file).size).toBe(0);
    fs.writeFileSync(file, JSON.stringify([{ id: "x" }, { id: "y", req: { preset: "p" }, queuedAt: 1, waiting: null }]));
    expect(new JobQueue(file).list().map((j) => j.id)).toEqual(["y"]);
  });

  it("is bounded", () => {
    const q = new JobQueue();
    for (let i = 0; i < QUEUE_MAX; i++) q.add({ preset: "x" });
    expect(() => q.add({ preset: "x" })).toThrow(/가득/);
  });
});

describe("task templates", () => {
  it("find blanks (with defaults, once each, not the built-ins) and fill them", () => {
    const raw = "---\ntitle: 버그 고치기\ngoal: {{화면}} 오류 해결\n---\n{{화면}}에서 {{증상|버튼이 안 눌림}}. {{오늘}} {{폴더}} 기준으로 고치고 {{ 시험 }}을 돌리세요.";
    const tp = parseTemplate("bug", raw);
    expect(tp.vars).toEqual([{ name: "화면", default: null }, { name: "증상", default: "버튼이 안 눌림" }, { name: "시험", default: null }]);
    expect(templateVars("고정 지시")).toEqual([]);
    const out = fillTemplate(tp.prompt, { 화면: "장바구니", 시험: "npm test" }, { folder: "D:/work/shop", now: Date.UTC(2026, 11, 12) });
    expect(out).toBe("장바구니에서 버튼이 안 눌림. 2026-12-12 shop 기준으로 고치고 npm test을 돌리세요.");
    // Left empty with no default: stays visible so nobody sends a half-filled instruction unknowingly.
    expect(fillTemplate("{{화면}} 확인", {})).toBe("{{화면}} 확인");
    expect(parseTemplate("plain", "그냥").vars).toBeUndefined();
  });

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
    expect(r.error).toMatch(/충돌/);
    expect(r.conflicts).toEqual(["app/a.txt (같은 줄이 양쪽에서 바뀜)"]);
    expect(fs.readFileSync(path.join(repo, "app", "a.txt"), "utf8")).toBe("changed meanwhile\n");
    const gone = discardWorktree(r);
    expect(gone.state).toBe("discarded");
    expect(fs.existsSync(wt.path)).toBe(false);
    sh(repo, "checkout", "--", ".");
  });

  it("merges 3-way when the original changed other lines meanwhile, without touching its index", () => {
    fs.writeFileSync(path.join(repo, "app", "m.txt"), "1\n2\n3\n4\n5\n6\n7\n");
    sh(repo, "add", "app/m.txt");
    sh(repo, "commit", "-qm", "m");
    const wt = createWorktree(path.join(repo, "app"), "s5");
    fs.writeFileSync(path.join(wt.cwd, "m.txt"), "1 worktree\n2\n3\n4\n5\n6\n7\n");
    fs.writeFileSync(path.join(wt.cwd, "added.txt"), "new\n");
    // within the hunk's context lines (so the patch alone fails), but not the same line
    fs.writeFileSync(path.join(repo, "app", "m.txt"), "1\n2\n3 original\n4\n5\n6\n7\n");
    fs.writeFileSync(path.join(repo, "app", "staged.txt"), "staged by a person\n");
    sh(repo, "add", "app/staged.txt");
    const r = applyWorktree(wt);
    expect(r).toMatchObject({ state: "applied", error: null, conflicts: [] });
    expect(r.note).toMatch(/3-way/);
    expect(fs.readFileSync(path.join(repo, "app", "m.txt"), "utf8")).toBe("1 worktree\n2\n3 original\n4\n5\n6\n7\n");
    expect(fs.readFileSync(path.join(repo, "app", "added.txt"), "utf8")).toBe("new\n");
    // the person's staged file is still the only thing in the index
    expect(sh(repo, "diff", "--cached", "--name-only").trim()).toBe("app/staged.txt");
    expect(fs.existsSync(wt.path)).toBe(false);
    sh(repo, "reset", "-q");
    fs.rmSync(path.join(repo, "app", "staged.txt"));
    fs.rmSync(path.join(repo, "app", "added.txt"));
    sh(repo, "checkout", "--", ".");
  });

  it("applies with conflict markers only when asked, and keeps the branch", () => {
    const wt = createWorktree(path.join(repo, "app"), "s6");
    fs.writeFileSync(path.join(wt.cwd, "a.txt"), "from worktree\n");
    fs.writeFileSync(path.join(wt.cwd, "b.txt"), "clean new file\n");
    fs.writeFileSync(path.join(repo, "app", "a.txt"), "changed meanwhile\n");
    const first = applyWorktree(wt);
    expect(first.state).toBe("kept");
    expect(fs.existsSync(path.join(repo, "app", "b.txt"))).toBe(false); // nothing written while a file conflicts
    const r = applyWorktree(first, { markers: true });
    expect(r).toMatchObject({ state: "applied", conflicts: ["app/a.txt (같은 줄이 양쪽에서 바뀜)"] });
    const text = fs.readFileSync(path.join(repo, "app", "a.txt"), "utf8");
    expect(text).toContain("<<<<<<< 원래 폴더");
    expect(text).toContain("changed meanwhile");
    expect(text).toContain("from worktree");
    expect(text).toContain(">>>>>>> 작업 공간");
    expect(fs.readFileSync(path.join(repo, "app", "b.txt"), "utf8")).toBe("clean new file\n");
    expect(fs.existsSync(wt.path)).toBe(false);
    expect(sh(repo, "branch", "--list", "devhub/s6").trim()).toContain("devhub/s6");
    expect(sh(repo, "show", "devhub/s6:app/a.txt")).toBe("from worktree\n");
    sh(repo, "branch", "-D", "devhub/s6");
    fs.rmSync(path.join(repo, "app", "b.txt"));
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

  it("carries new files git does not know yet (not ignored ones), and they do not come back as changes", () => {
    fs.writeFileSync(path.join(repo, ".gitignore"), "*.log\n");
    sh(repo, "add", ".gitignore");
    sh(repo, "commit", "-qm", "ignore");
    fs.writeFileSync(path.join(repo, "app", "draft.txt"), "not added yet\n");
    fs.writeFileSync(path.join(repo, "app", "debug.log"), "ignored\n");
    fs.writeFileSync(path.join(repo, "other", "elsewhere.txt"), "outside the session folder\n");
    const wt = createWorktree(path.join(repo, "app"), "s5");
    expect(fs.readFileSync(path.join(wt.cwd, "draft.txt"), "utf8")).toBe("not added yet\n");
    expect(fs.existsSync(path.join(wt.cwd, "debug.log"))).toBe(false);
    expect(fs.existsSync(path.join(wt.path, "other", "elsewhere.txt"))).toBe(false);
    fs.appendFileSync(path.join(wt.cwd, "draft.txt"), "edited in worktree\n");
    expect(applyWorktree(wt)).toMatchObject({ state: "applied", error: null });
    expect(fs.readFileSync(path.join(repo, "app", "draft.txt"), "utf8")).toBe("not added yet\nedited in worktree\n");
    // Still an untracked file in the original: applying did not stage or commit anything.
    expect(sh(repo, "status", "--porcelain", "--", "app").trim()).toBe("?? app/draft.txt");
    for (const f of ["app/draft.txt", "app/debug.log", "other/elsewhere.txt"]) fs.rmSync(path.join(repo, f));
  });

  it("pushes a kept branch and opens a pull request, or says what is left", () => {
    const remote = path.join(scratch, "remote.git");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    sh(repo, "remote", "add", "origin", remote);
    try {
      const wt = createWorktree(path.join(repo, "app"), "s8");
      fs.writeFileSync(path.join(wt.cwd, "a.txt"), "for review\n");
      const kept = branchWorktree(wt, "검토용 변경");
      expect(() => pushWorktreeBranch(wt, "t", "b")).toThrow(/브랜치로 남겨야/);
      const calls: string[][] = [];
      const run = (cmd: string, args: string[], cwd: string) => {
        calls.push([cmd, ...args]);
        if (cmd === "gh") return "Creating pull request...\nhttps://github.com/o/r/pull/12\n";
        return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      };
      const done = pushWorktreeBranch(kept, "검토용  변경", "본문", run);
      expect(done).toMatchObject({ pushed: true, prUrl: "https://github.com/o/r/pull/12", error: null });
      expect(execFileSync("git", ["--git-dir", remote, "show", "devhub/s8:app/a.txt"], { encoding: "utf8" })).toBe("for review\n");
      expect(calls[1]).toEqual(["gh", "pr", "create", "--head", "devhub/s8", "--title", "검토용 변경", "--body", "본문"]);
      // Already has a PR: nothing runs again.
      expect(pushWorktreeBranch(done, "x", "y", () => { throw new Error("should not run"); })).toBe(done);
      // No gh: the push stays, the error says the PR is left.
      const noGh = pushWorktreeBranch(kept, "t", "b", (cmd, args, cwd) => {
        if (cmd === "gh") throw Object.assign(new Error("not found"), { stderr: "gh: command not found" });
        return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      });
      expect(noGh.pushed).toBe(true);
      expect(noGh.prUrl ?? null).toBeNull();
      expect(noGh.error).toMatch(/PR을 만들지 못했습니다/);
      sh(repo, "branch", "-D", "devhub/s8");
    } finally {
      sh(repo, "remote", "remove", "origin");
    }
  });

  it("keeps the work as a commit on its branch when asked, and removes the folder", () => {
    const wt = createWorktree(path.join(repo, "app"), "s6");
    fs.writeFileSync(path.join(wt.cwd, "a.txt"), "on a branch\n");
    const kept = branchWorktree(wt, "로그인 버그 수정\n두 줄");
    expect(kept).toMatchObject({ state: "branched", error: null });
    expect(fs.existsSync(wt.path)).toBe(false);
    expect(sh(repo, "log", "-1", "--format=%s", "devhub/s6").trim()).toBe("로그인 버그 수정 두 줄");
    expect(sh(repo, "rev-parse", "devhub/s6").trim()).toBe(kept.commit);
    expect(sh(repo, "show", "devhub/s6:app/a.txt")).toBe("on a branch\n");
    expect(fs.readFileSync(path.join(repo, "app", "a.txt"), "utf8")).toBe("one\n");
    expect(() => branchWorktree(kept, "x")).toThrow();
    const empty = createWorktree(path.join(repo, "app"), "s7");
    expect(branchWorktree(empty, "x").error).toMatch(/바뀐 것이 없어/);
    discardWorktree(empty);
    sh(repo, "branch", "-D", "devhub/s6");
  });

  it("refuses a folder outside git", () => {
    const plain = path.join(scratch, "plain");
    fs.mkdirSync(plain);
    expect(() => createWorktree(plain, "s3")).toThrow(/git 저장소/);
  });
});

describe("diff copies", () => {
  it("of entries gone from the work log are deleted", () => {
    const dir = path.join(scratch, "diffs");
    fs.mkdirSync(dir, { recursive: true });
    for (const n of ["keep.diff", "old.diff", "notes.txt"]) fs.writeFileSync(path.join(dir, n), "x");
    expect(pruneDiffs(dir, new Set(["keep"]))).toBe(1);
    expect(fs.readdirSync(dir).sort()).toEqual(["keep.diff", "notes.txt"]);
    expect(pruneDiffs(path.join(scratch, "missing"), new Set())).toBe(0);
  });
});
