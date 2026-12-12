import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { changedFiles, checkFreshness, listSnapshots, restoreSnapshot, takeSnapshot } from "../src/snapshot.js";
import { ReportStore, captureSvg, changedNames, parseUnifiedDiff } from "../src/report.js";
import { approvalsNeeded, cleanPolicy, globToRegExp, writePolicy } from "../src/governance.js";
import { SkillStore, lineDiff } from "../src/skills.js";
import { radar, signatureOf } from "../src/radar.js";
import type { SupervisorEvent } from "../src/protocol.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-review-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
let n = 0;
function repo(): string {
  const dir = path.join(scratch, `repo${n++}`);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.name", "Alice");
  sh(dir, "config", "user.email", "alice@example.com");
  sh(dir, "config", "core.autocrlf", "false");
  fs.writeFileSync(path.join(dir, "src", "price.ts"), "export function totalPrice(a: number, b: number) {\n  return a + b;\n}\n");
  fs.writeFileSync(path.join(dir, "src", "cart.ts"), 'import { totalPrice } from "./price";\nexport const sum = totalPrice(1, 2);\n');
  fs.writeFileSync(path.join(dir, "old.txt"), "old\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "init");
  return dir;
}
const write = (dir: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};

describe("git scratch snapshots", () => {
  it("pins changes on a hidden ref without touching branch, index or files", () => {
    const dir = repo();
    write(dir, "src/price.ts", "export function totalPrice(a: number, b: number) {\n  return Math.round(a + b);\n}\n");
    write(dir, "src/new.ts", "export const x = 1;\n");
    fs.rmSync(path.join(dir, "old.txt"));
    const head = sh(dir, "rev-parse", "HEAD");
    const status = sh(dir, "status", "--porcelain");
    const s = takeSnapshot(dir, { message: "작업 중", author: "Alice" });
    expect(s.paths.sort()).toEqual(["old.txt", "src/new.ts", "src/price.ts"]);
    expect(sh(dir, "rev-parse", "HEAD")).toBe(head);
    expect(sh(dir, "status", "--porcelain")).toBe(status);
    expect(sh(dir, "show", `${s.commit}:src/new.ts`)).toBe("export const x = 1;");
    expect(listSnapshots(dir).map((x) => x.id)).toContain(s.id);
    expect(checkFreshness(dir, s, s.paths).fresh).toBe(true);
    write(dir, "src/new.ts", "export const x = 2;\n");
    expect(checkFreshness(dir, s, s.paths).changed).toEqual(["src/new.ts"]);
    // Restoring keeps a backup of what was on disk.
    const r = restoreSnapshot(dir, s.id, ["src/new.ts"], "Alice");
    expect(fs.readFileSync(path.join(dir, "src/new.ts"), "utf8")).toBe("export const x = 1;\n");
    expect(r.backup).not.toBeNull();
    expect(sh(dir, "show", `${r.backup!.commit}:src/new.ts`)).toBe("export const x = 2;");
  });

  it("refuses an empty change", () => {
    const dir = repo();
    expect(() => takeSnapshot(dir, { message: "x", author: "A" })).toThrow(/바뀐 파일이 없습니다/);
  });
});

describe("change reports", () => {
  let dir = "";
  const store = new ReportStore({ brain: null });
  beforeEach(() => {
    dir = repo();
  });

  it("writes report.json, captures and a self-contained page; author cannot approve; commit is exactly what was read", async () => {
    write(dir, "src/price.ts", "export function totalPrice(a: number, b: number) {\n  return Math.round(a + b);\n}\n");
    write(dir, "src/new.ts", "export const 새값 = 1;\n");
    const r = await store.create({ cwd: dir, title: "fix(price): 반올림", author: "Alice" });
    expect(r.files.map((f) => f.path).sort()).toEqual(["src/new.ts", "src/price.ts"]);
    expect(r.status).toBe("open");
    expect(r.requiredApprovals).toBe(1);
    const folder = path.join(dir, ".devhub", "reports", r.id);
    const caps = fs.readdirSync(path.join(folder, "captures"));
    expect(caps.length).toBeGreaterThan(0);
    const html = fs.readFileSync(path.join(folder, "index.html"), "utf8");
    expect(html).toContain("<svg");
    expect(html).toContain("src/price.ts");
    expect(html).not.toMatch(/<script/i);
    // Reports themselves never show up as changes to report.
    expect(changedFiles(dir).some((c) => c.path.startsWith(".devhub/reports"))).toBe(false);

    expect(() => store.review(dir, r.id, { by: "alice", kind: "person", verdict: "approve" })).toThrow(/작성자/);
    expect(() => store.review(dir, r.id, { by: "Bot", kind: "ai", verdict: "approve" })).toThrow(/AI는/);
    expect(() => store.review(dir, r.id, { by: "Bob", kind: "person", verdict: "reject" })).toThrow(/이유/);
    store.review(dir, r.id, { by: "Codex", kind: "ai", verdict: "comment", note: "경계값 확인함" });
    expect(() => store.commit(dir, r.id, "Alice")).toThrow(/동의가 모자랍니다/);
    const ok = store.review(dir, r.id, { by: "Bob", kind: "person", verdict: "approve", note: "좋음" });
    expect(ok.status).toBe("approved");

    const done = store.commit(dir, r.id, "Alice");
    expect(done.status).toBe("committed");
    const msg = sh(dir, "log", "-1", "--format=%B");
    expect(msg).toContain("fix(price): 반올림");
    expect(msg).toContain("Reviewed-by: Bob");
    expect(msg).toContain(`DevHub-Report: .devhub/reports/${r.id}/index.html`);
    const files = sh(dir, "show", "--name-only", "--format=", "HEAD").split("\n");
    expect(files).toContain("src/price.ts");
    expect(files).toContain(`.devhub/reports/${r.id}/report.json`);
    expect(files).toContain(".devhub/reports/log.jsonl");
    expect(store.log(dir).map((l) => l.event)).toEqual(["created", "review", "review", "saved", "committed"]);
  });

  it("lists a caller changed in the same report as a place that uses the changed name", async () => {
    write(dir, "src/price.ts", "export function totalPrice(a: number, b: number, rate = 0) {\n  return (a + b) * (1 - rate);\n}\n");
    write(dir, "src/cart.ts", 'import { totalPrice } from "./price";\nexport const sum = totalPrice(1, 2, 0.1);\n');
    const r = await store.create({ cwd: dir, title: "rate", author: "Alice" });
    expect(r.crossCheck.symbols.find((s) => s.name === "totalPrice")?.usedIn).toEqual(["src/cart.ts"]);
    expect(r.crossCheck.symbols.find((s) => s.name === "sum")?.usedIn).toEqual([]);
  });

  it("refuses approval and commit when the files changed after the report", async () => {
    write(dir, "src/price.ts", "export function totalPrice(a: number, b: number) {\n  return a + b + 0;\n}\n");
    const r = await store.create({ cwd: dir, title: "t", author: "Alice" });
    write(dir, "src/price.ts", "export function totalPrice() {\n  return 0;\n}\n");
    expect(store.get(dir, r.id).freshness?.fresh).toBe(false);
    expect(() => store.review(dir, r.id, { by: "Bob", kind: "person", verdict: "approve" })).toThrow(/다시 만든/);
    const next = await store.rebuild(dir, r.id, "Alice");
    expect(store.get(dir, r.id).status).toBe("superseded");
    expect(next.files[0].path).toBe("src/price.ts");
  });

  it("finds a removed name still used elsewhere, secrets, and protected paths", async () => {
    write(dir, "src/price.ts", "export function addUp(a: number, b: number) {\n  return a + b;\n}\nconst k = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz';\n");
    write(dir, "package.json", "{}\n");
    writePolicy(dir, { requiredApprovals: 1, protectedApprovals: 2, protectedPaths: ["package.json"] });
    const r = await store.create({ cwd: dir, paths: ["src/price.ts", "package.json"], title: "rename", author: "Alice" });
    const dangling = r.crossCheck.symbols.find((s) => s.name === "totalPrice");
    expect(dangling?.change).toBe("removed");
    expect(dangling?.usedIn).toContain("src/cart.ts");
    expect(r.findings.some((f) => f.kind === "dangling" && f.level === "high")).toBe(true);
    expect(r.findings.some((f) => f.kind === "secret" && f.blocks)).toBe(true);
    expect(r.requiredApprovals).toBe(2);
    expect(r.risk).toBe("high");
    // The capture never shows the secret.
    const svg = fs.readdirSync(path.join(dir, ".devhub/reports", r.id, "captures")).map((c) => fs.readFileSync(path.join(dir, ".devhub/reports", r.id, "captures", c), "utf8")).join("");
    expect(svg).not.toContain("abcdefghijklmnopqrstuvwxyz");
    store.review(dir, r.id, { by: "Bob", kind: "person", verdict: "approve" });
    expect(store.get(dir, r.id).status).toBe("open");
    store.review(dir, r.id, { by: "Carol", kind: "person", verdict: "approve" });
    expect(() => store.commit(dir, r.id, "Alice")).toThrow(/커밋을 막는/);
  });
});

describe("diff, names, captures", () => {
  it("parses hunks with line numbers and finds changed declarations", () => {
    const d = parseUnifiedDiff("diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1,2 +1,2 @@\n-function oldName() {}\n+function newName() {}\n const keep = 1;\n");
    expect(d[0].insertions).toBe(1);
    expect(d[0].hunks[0].lines[1]).toMatchObject({ t: "+", n: 1, o: null });
    expect(changedNames(d)).toEqual([
      { name: "oldName", change: "removed" },
      { name: "newName", change: "added" },
    ]);
    const svg = captureSvg("x.ts", d[0].hunks[0]);
    expect(svg).toMatch(/^<svg/);
    expect(svg).toContain("newName");
  });
});

describe("governance", () => {
  it("matches globs and raises approvals on protected paths", () => {
    expect(globToRegExp("**/migrations/**").test("db/migrations/001.sql")).toBe(true);
    expect(globToRegExp(".env*").test("api/.env.local")).toBe(true);
    expect(globToRegExp("src/*.ts").test("src/a/b.ts")).toBe(false);
    const p = cleanPolicy({ requiredApprovals: 1, protectedApprovals: 3 });
    expect(approvalsNeeded(p, ["src/a.ts"]).needed).toBe(1);
    expect(approvalsNeeded(p, ["api/.env"]).needed).toBe(3);
    expect(cleanPolicy({ requiredApprovals: 2, protectedApprovals: 1 }).protectedApprovals).toBe(2);
  });
});

describe("shared skills", () => {
  it("versions, two-person approval, install for Claude Code, personal import/export", () => {
    const dir = repo();
    const personal = path.join(scratch, "personal");
    process.env.DEVHUB_PERSONAL_SKILLS = personal;
    write(personal, "deploy-check/SKILL.md", "---\nname: deploy-check\ndescription: 배포 전에 확인할 것\n---\n\n1. 시험\n");
    const s = new SkillStore();
    const a = s.propose(dir, { name: "Test Runner", description: "시험을 돌릴 때", content: "npm test 로 돌린다" }, "Alice", "person");
    expect(a.name).toBe("test-runner");
    expect(() => s.approve(dir, "test-runner", 1, "Alice", "person")).toThrow(/올린 사람/);
    expect(() => s.approve(dir, "test-runner", 1, "Claude", "ai")).toThrow(/AI는/);
    const ok = s.approve(dir, "test-runner", 1, "Bob", "person");
    expect(ok.installed).toBe(true);
    expect(fs.readFileSync(path.join(dir, ".claude/skills/test-runner/SKILL.md"), "utf8")).toContain("name: test-runner");
    // Same content again is not a new version.
    expect(s.propose(dir, { name: "test-runner", content: "npm test 로 돌린다" }, "Codex", "ai").versions).toHaveLength(1);
    s.propose(dir, { name: "test-runner", content: "npm test -- --run 으로 돌린다" }, "Codex", "ai");
    expect(s.diff(dir, "test-runner", 2).some((r) => r.t === "+" && r.text.includes("--run"))).toBe(true);
    expect(s.list(dir)[0].versions[1].state).toBe("proposed");
    s.importPersonal(dir, "deploy-check", "Alice");
    expect(s.list(dir).map((x) => x.name)).toContain("deploy-check");
    expect(s.log(dir).map((l) => l.event)).toEqual(["proposed", "approved", "installed", "proposed", "proposed", "imported"]);
    const file = s.exportPersonal(dir, "test-runner", "Alice");
    expect(fs.existsSync(file)).toBe(true);
    expect(() => s.propose(dir, { name: "x-skill", description: "d", content: "token=abcdefghijk" }, "A", "person")).toThrow(/비밀값/);
    delete process.env.DEVHUB_PERSONAL_SKILLS;
  });

  it("line diff", () => {
    expect(lineDiff("a\nb\nc", "a\nc\nd")).toEqual([
      { t: " ", text: "a" },
      { t: "-", text: "b" },
      { t: " ", text: "c" },
      { t: "+", text: "d" },
    ]);
  });
});

describe("friction radar", () => {
  const ev = (id: number, sessionId: string, message: string, ts = Date.now()): SupervisorEvent => ({ id, ts, sessionId, level: "error", actor: "supervisor", message });
  it("groups by signature and counts at most three per session", () => {
    expect(signatureOf("Cannot find module 'D:\\a\\b.ts' at line 12")).toBe(signatureOf("Cannot find module 'C:\\x.ts' at line 99"));
    const events = [
      ...Array.from({ length: 8 }, (_, i) => ev(i, "s1", `npm ERR! code ELIFECYCLE exit ${i}`)),
      ev(20, "s2", "npm ERR! code ELIFECYCLE exit 1"),
      ev(21, "s3", "단발성 오류 하나"),
    ];
    const items = radar({ events, worklog: [] });
    expect(items).toHaveLength(1);
    expect(items[0].rawCount).toBe(9);
    expect(items[0].count).toBe(4);
    expect(items[0].sessions).toBe(2);
    expect(items[0].peakShare).toBe(1);
  });
});
