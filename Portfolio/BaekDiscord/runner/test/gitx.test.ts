import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { branchBoard, ciFailure, ciRuns, deleteMergedBranch, releaseNotes, tagsOf, trailersOf, whyLines, whyText, type Exec } from "../src/gitx.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-gitx-"));
const run = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", windowsHide: true }).trim();
const commit = (cwd: string, who: string, msg: string, env: Record<string, string> = {}) =>
  execFileSync("git", ["-c", `user.name=${who}`, "-c", `user.email=${who.toLowerCase()}@example.com`, "commit", "-q", "-m", msg], { cwd, windowsHide: true, env: { ...process.env, ...env } });
const write = (cwd: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
  fs.writeFileSync(path.join(cwd, rel), text);
  run(cwd, "add", "-A");
};

afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

// A project inside a bigger repository, as DevHub often sees.
const mono = path.join(scratch, "mono");
const proj = path.join(mono, "apps", "shop");
fs.mkdirSync(proj, { recursive: true });
run(mono, "init", "-q", "-b", "main");
write(mono, "other/x.txt", "다른 프로젝트\n");
commit(mono, "Zed", "chore: 다른 프로젝트");
write(proj, "web/가격.ts", "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n");
commit(proj, "Alice", "feat: 가격 계산\n\n할인 전 가격을 먼저 구한다.");
write(proj, "web/가격.ts", "export const a = 1;\nexport const b = 20;\nexport const c = 3;\n");
fs.mkdirSync(path.join(proj, ".devhub", "reports", "r-20261214-abc123"), { recursive: true });
fs.writeFileSync(
  path.join(proj, ".devhub", "reports", "r-20261214-abc123", "report.json"),
  JSON.stringify({ id: "r-20261214-abc123", title: "할인율 바로잡기", summary: "b를 20으로", status: "committed", files: [{ path: "web/가격.ts", what: "b 값을 20으로 바꿈", why: "기획서의 할인율이 20%" }], reviews: [{ by: "Carol" }] }),
);
commit(proj, "Bob", "fix(가격): 할인율 바로잡기\n\n기획서 3쪽 기준.\n\nDevHub-Report: .devhub/reports/r-20261214-abc123/index.html\nReviewed-by: Dana\nCo-Authored-By: X <x@example.com>");

describe("K5 why these lines", () => {
  it("reads trailers", () => {
    expect(trailersOf("t\n\nDevHub-Report: .devhub\\reports\\r-1\\index.html\nReviewed-by: A\nReviewed-by: B")).toEqual({ reportId: "r-1", reviewers: ["A", "B"] });
    expect(trailersOf("plain")).toEqual({ reportId: null, reviewers: [] });
  });

  it("finds the commits behind a range and the report the team agreed on, in a sub-folder project with a Korean file name", () => {
    fs.appendFileSync(path.join(proj, "web", "가격.ts"), "export const d = 4;\n");
    const w = whyLines(proj, "web/가격.ts", 1, 4);
    expect(w.commits.map((c) => [c.author, c.lines, c.committed])).toEqual([
      ["Alice", 2, true],
      ["Bob", 1, true],
      ["아직 커밋 안 됨", 1, false],
    ]);
    const alice = w.commits[0];
    expect(alice.body).toBe("할인 전 가격을 먼저 구한다.");
    expect(alice.report).toBeNull();
    const bob = w.commits[1];
    expect(bob.reportId).toBe("r-20261214-abc123");
    expect(bob.reviewers).toEqual(["Dana"]);
    expect(bob.body).toBe("기획서 3쪽 기준.");
    expect(bob.report).toMatchObject({ title: "할인율 바로잡기", status: "committed", file: { what: "b 값을 20으로 바꿈", why: "기획서의 할인율이 20%" }, reviewers: ["Dana", "Carol"] });
    const text = whyText(w);
    expect(text).toContain('변경 보고서 "할인율 바로잡기" (committed) · 동의: Dana, Carol');
    expect(text).toContain("이 파일: b 값을 20으로 바꿈 · 이유: 기획서의 할인율이 20%");
    expect(text).toContain("변경 보고서 없이 들어간 커밋");
    expect(text).toContain("1줄은 아직 커밋하지 않은 변경입니다");
    run(proj, "checkout", "--", "web/가격.ts");
  });

  it("refuses what it cannot answer, in Korean", () => {
    expect(() => whyLines(proj, "web/없음.ts", 1, 2)).toThrow(/파일이 없습니다/);
    expect(() => whyLines(proj, "../../other/x.txt", 1, 1)).toThrow(/프로젝트 안의 파일/);
    expect(() => whyLines(proj, "web/가격.ts", 3, 1)).toThrow(/줄 범위가 잘못/);
    expect(() => whyLines(proj, "web/가격.ts", 9, 12)).toThrow(/파일 길이/);
    expect(whyLines(proj, "web/가격.ts", 2, 99)).toMatchObject({ start: 2, end: 3 });
    fs.writeFileSync(path.join(proj, "new.txt"), "x\n");
    expect(() => whyLines(proj, "new.txt", 1, 1)).toThrow(/git이 모르는 파일/);
    fs.rmSync(path.join(proj, "new.txt"));
    const plain = path.join(scratch, "plain");
    fs.mkdirSync(plain);
    fs.writeFileSync(path.join(plain, "a.txt"), "a\n");
    expect(() => whyLines(plain, "a.txt", 1, 1)).toThrow(/git 저장소가 아닙니다/);
  });
});

describe("K6 branch board", () => {
  it("says what each branch needs and deletes only merged local branches", () => {
    const origin = path.join(scratch, "board.git");
    const repo = path.join(scratch, "board");
    fs.mkdirSync(origin);
    run(origin, "init", "-q", "--bare", "-b", "main");
    fs.mkdirSync(repo);
    run(repo, "init", "-q", "-b", "main");
    run(repo, "remote", "add", "origin", origin);
    write(repo, "a.txt", "a\n");
    commit(repo, "Alice", "init");
    run(repo, "push", "-q", "-u", "origin", "main");
    run(repo, "remote", "set-head", "origin", "main");
    // done: merged into main, pushed; gone: pushed then deleted on the remote; wip: pushed and ahead; solo: never pushed; old: 40 days old.
    run(repo, "checkout", "-q", "-b", "done");
    write(repo, "d.txt", "d\n");
    commit(repo, "Alice", "feat: d");
    run(repo, "push", "-q", "-u", "origin", "done");
    run(repo, "checkout", "-q", "main");
    run(repo, "merge", "-q", "--ff-only", "done");
    run(repo, "push", "-q", "origin", "main");
    run(repo, "checkout", "-q", "-b", "gone");
    write(repo, "g.txt", "g\n");
    commit(repo, "Alice", "feat: g");
    run(repo, "push", "-q", "-u", "origin", "gone");
    run(repo, "push", "-q", "origin", "--delete", "gone");
    run(repo, "fetch", "-q", "--prune");
    run(repo, "checkout", "-q", "-b", "wip", "main");
    write(repo, "w.txt", "w\n");
    commit(repo, "Bob", "feat: w1");
    run(repo, "push", "-q", "-u", "origin", "wip");
    write(repo, "w.txt", "w2\n");
    commit(repo, "Bob", "feat: w2");
    run(repo, "checkout", "-q", "-b", "solo", "main");
    write(repo, "s.txt", "s\n");
    commit(repo, "Bob", "feat: s");
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    run(repo, "checkout", "-q", "-b", "old", "main");
    write(repo, "o.txt", "o\n");
    commit(repo, "Bob", "feat: o", { GIT_COMMITTER_DATE: old, GIT_AUTHOR_DATE: old });
    run(repo, "push", "-q", "-u", "origin", "old");
    run(repo, "checkout", "-q", "wip");

    const b = branchBoard(repo);
    expect(b.base).toBe("origin/main");
    expect(b.current).toBe("wip");
    const row = (n: string) => b.rows.find((r) => r.name === n && r.kind === "local")!;
    expect(row("done")).toMatchObject({ merged: true, canDelete: true, advice: ["합쳐졌으니 지워도 됩니다"] });
    expect(row("gone")).toMatchObject({ gone: true, merged: false, canDelete: false });
    expect(row("gone").advice).toContain("원격에서 사라진 브랜치");
    expect(row("wip")).toMatchObject({ current: true, ahead: 1, upstream: "origin/wip", advice: ["푸시 안 한 커밋 1개"] });
    expect(row("solo")).toMatchObject({ upstream: null, ahead: 1, advice: ["원격에 없는 브랜치 · 푸시 안 한 커밋 1개"] });
    expect(row("old")).toMatchObject({ stale: true, advice: ["30일 넘게 손대지 않음"] });
    expect(row("main")).toMatchObject({ merged: false, canDelete: false, advice: [] });
    expect(b.rows.find((r) => r.kind === "remote" && r.name === "origin/done")).toMatchObject({ merged: true, advice: ["원격에서 합쳐진 브랜치 · 원격에서 지워도 됩니다"] });
    expect(b.rows.some((r) => r.kind === "remote" && r.name === "origin/wip")).toBe(false);

    expect(() => deleteMergedBranch(repo, "solo")).toThrow(/합쳐지지 않았습니다/);
    expect(() => deleteMergedBranch(repo, "wip")).toThrow(/지금 쓰는 브랜치/);
    expect(() => deleteMergedBranch(repo, "main")).toThrow(/기준 브랜치/);
    expect(() => deleteMergedBranch(repo, "nope")).toThrow(/로컬 브랜치가 없습니다/);
    expect(() => deleteMergedBranch(repo, "-D")).toThrow(/이름이 잘못/);
    expect(deleteMergedBranch(repo, "done")).toMatchObject({ ok: true, name: "done" });
    expect(run(repo, "branch", "--list", "done")).toBe("");
    expect(run(repo, "branch", "--list", "solo")).toContain("solo");
  });
});

describe("K7 release notes", () => {
  it("groups commits between tags by type and lists those without a report", () => {
    run(proj, "tag", "v0.1", "HEAD~1");
    write(proj, "web/cart.ts", "x\n");
    commit(proj, "Alice", "feat(cart)!: 장바구니 새 구조");
    write(proj, "README.md", "# 가게\n");
    commit(proj, "Alice", "docs: 소개");
    write(proj, "web/x.ts", "y\n");
    commit(proj, "Bob", "그냥 고침");
    run(proj, "tag", "-a", "v0.2", "-m", "v0.2");
    expect(tagsOf(proj).map((t) => t.name)).toEqual(expect.arrayContaining(["v0.1", "v0.2"]));

    const n = releaseNotes(proj, null, "v0.2");
    expect(n.from).toBe("v0.1");
    expect(n.counts).toEqual({ total: 4, withReport: 1, withoutReport: 3, byGroup: { fix: 1, feat: 1, docs: 1, other: 1 } });
    expect(n.markdown).toContain("# 릴리스 노트: v0.1 → v0.2");
    expect(n.markdown).toMatch(/## 새 기능\n- cart: 장바구니 새 구조 \(호환 깨짐\)/);
    expect(n.markdown).toMatch(/## 고친 것\n- 가격: 할인율 바로잡기 \([0-9a-f]{7}, Bob\) · 보고서 "할인율 바로잡기"/);
    expect(n.markdown).toMatch(/## 보고서 없이 들어간 커밋\n- 그냥 고침 .*\n- docs: 소개 .*\n- feat\(cart\)!: 장바구니 새 구조/);
    // Only this project's commits: the other project's chore never shows.
    const all = releaseNotes(proj, null, "v0.1");
    expect(all.from).toBeNull();
    expect(all.markdown).not.toContain("다른 프로젝트");
    expect(all.counts.total).toBe(1);
    expect(() => releaseNotes(proj, "v9", "HEAD")).toThrow(/없는 지점/);
  });
});

describe("K8 CI through gh", () => {
  const gh = path.join(scratch, "gh");
  fs.mkdirSync(gh);
  run(gh, "init", "-q", "-b", "main");

  it("needs a GitHub remote, gh and a login, and says which is missing", async () => {
    expect(await ciRuns(gh, { exec: async () => ({ stdout: "[]" }) })).toEqual({ available: false, reason: "GitHub 원격이 없습니다" });
    run(gh, "remote", "add", "origin", "https://github.com/someone/shop.git");
    const missing: Exec = async () => {
      throw Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
    };
    expect(await ciRuns(gh, { exec: missing })).toEqual({ available: false, reason: "gh가 설치되어 있지 않습니다" });
    const loggedOut: Exec = async () => {
      throw Object.assign(new Error("exit 4"), { code: 4, stderr: "To get started with GitHub CLI, please run:  gh auth login" });
    };
    expect(await ciRuns(gh, { exec: loggedOut })).toEqual({ available: false, reason: "gh auth login이 필요합니다" });
  });

  it("lists runs, marks failures, and returns the end of a failed log with secrets hidden", async () => {
    const calls: string[][] = [];
    const exec: Exec = async (cmd, args) => {
      calls.push([cmd, ...args]);
      if (args[1] === "list")
        return {
          stdout: JSON.stringify([
            { databaseId: 11, displayTitle: "fix: 결제", status: "completed", conclusion: "failure", headBranch: "main", event: "push", createdAt: "2026-12-14T01:00:00Z", url: "https://github.com/x/y/actions/runs/11", workflowName: "CI" },
            { databaseId: 10, displayTitle: "feat: 카트", status: "in_progress", conclusion: "", headBranch: "feat/cart", event: "pull_request", createdAt: "2026-12-13T01:00:00Z", url: "u", workflowName: "CI" },
          ]),
        };
      const log = Array.from({ length: 120 }, (_, i) => `test\tstep\tline ${i}`);
      log[110] = "Error: token ghp_abcdefghijklmnopqrstuvwxyz0123456789 rejected";
      return { stdout: log.join("\n") + "\n\n" };
    };
    const r = await ciRuns(gh, { exec });
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.runs.map((x) => [x.id, x.failed, x.branch, x.workflow])).toEqual([
      [11, true, "main", "CI"],
      [10, false, "feat/cart", "CI"],
    ]);
    expect(r.runs[0].at).toBe(Date.parse("2026-12-14T01:00:00Z"));
    const f = await ciFailure(gh, 11, { exec });
    expect(f.available).toBe(true);
    if (!f.available) return;
    const lines = f.log.split("\n");
    expect(lines).toHaveLength(80);
    expect(lines[79]).toBe("test\tstep\tline 119");
    expect(f.log).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(calls[1]).toEqual(["gh", "run", "view", "11", "--log-failed"]);
    await expect(ciFailure(gh, "1; rm", { exec })).rejects.toThrow(/실행 번호/);
  });
});
