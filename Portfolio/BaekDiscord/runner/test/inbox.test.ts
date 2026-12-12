import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ReportStore } from "../src/report.js";
import { DEFAULT_POLICY, writePolicy } from "../src/governance.js";
import { inboxOf, quickBlocker, revertedShas, scorecard } from "../src/inbox.js";
import { AlertBook, RESEND_MS } from "../src/alerts.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-inbox-"));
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
  fs.writeFileSync(path.join(dir, "src", "a.ts"), "export const a = 1;\n");
  fs.writeFileSync(path.join(dir, "src", "b.ts"), "export const b = 1;\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "init");
  return dir;
}
const write = (dir: string, rel: string, text: string) => fs.writeFileSync(path.join(dir, rel), text);

describe("morning inbox", () => {
  const store = new ReportStore({ brain: null });

  it("puts small safe changes in the batch lane and big or protected ones in the look lane", async () => {
    const dir = repo();
    write(dir, "src/a.ts", "export const a = 2;\n");
    const small = await store.create({ cwd: dir, paths: ["src/a.ts"], title: "작은 변경", author: "AI · Claude", source: { kind: "session" }, owner: "Alice" });
    write(dir, "src/b.ts", Array.from({ length: 200 }, (_, i) => `export const b${i} = ${i};`).join("\n") + "\n");
    const big = await store.create({ cwd: dir, paths: ["src/b.ts"], title: "큰 변경", author: "AI · Codex", source: { kind: "session" } });
    expect(small.risk).toBe("low");
    expect(quickBlocker(small, "Bob", DEFAULT_POLICY)).toBeNull();
    expect(quickBlocker(big, "Bob", DEFAULT_POLICY)).toMatch(/줄 바뀜/);
    const items = inboxOf([{ root: dir, project: "p", reports: [small, big], me: "Bob", policy: DEFAULT_POLICY }]);
    expect(items.map((i) => [i.report.title, i.lane])).toEqual([
      ["큰 변경", "look"],
      ["작은 변경", "quick"],
    ]);
    // The author does not see their own report as something to agree to.
    expect(inboxOf([{ root: dir, project: "p", reports: [small], me: "AI · Claude", policy: DEFAULT_POLICY }])).toEqual([]);
  });

  it("a change made after the report sends it to the fix lane, never to the batch", async () => {
    const dir = repo();
    write(dir, "src/a.ts", "export const a = 3;\n");
    const r = await store.create({ cwd: dir, paths: ["src/a.ts"], title: "바뀔 변경", author: "AI · Claude", source: { kind: "session" } });
    write(dir, "src/a.ts", "export const a = 4;\n");
    const fresh = store.get(dir, r.id);
    expect(fresh.freshness?.fresh).toBe(false);
    expect(inboxOf([{ root: dir, project: "p", reports: [fresh], me: "Bob", policy: DEFAULT_POLICY }])[0].lane).toBe("fix");
  });

  it("the person who ran the AI cannot agree to its change when the repo forbids it", async () => {
    const dir = repo();
    writePolicy(dir, { ...DEFAULT_POLICY, aiOwnerCanApprove: false });
    sh(dir, "add", "-A");
    sh(dir, "commit", "-q", "-m", "policy");
    write(dir, "src/a.ts", "export const a = 5;\n");
    const r = await store.create({ cwd: dir, paths: ["src/a.ts"], title: "AI 변경", author: "AI · Claude", source: { kind: "session" }, owner: "Alice" });
    expect(() => store.review(dir, r.id, { by: "Alice", kind: "person", verdict: "approve" })).toThrow(/다른 사람이 동의/);
    expect(quickBlocker(r, "Alice", { ...DEFAULT_POLICY, aiOwnerCanApprove: false })).toBe("내가 맡긴 AI의 변경");
    expect(store.review(dir, r.id, { by: "Bob", kind: "person", verdict: "approve" }).status).toBe("approved");
  });

  it("scorecard counts first-time agreement, objections, commits and reverts per author", async () => {
    const dir = repo();
    write(dir, "src/a.ts", "export const a = 6;\n");
    const r1 = await store.create({ cwd: dir, paths: ["src/a.ts"], title: "feat: a", author: "AI · Claude", source: { kind: "session" } });
    store.review(dir, r1.id, { by: "Bob", kind: "person", verdict: "approve" });
    const done = await store.commit(dir, r1.id, "Bob");
    write(dir, "src/b.ts", "export const b = 7;\n");
    const r2 = await store.create({ cwd: dir, paths: ["src/b.ts"], title: "feat: b", author: "AI · Claude", source: { kind: "session" } });
    store.review(dir, r2.id, { by: "Bob", kind: "person", verdict: "reject", note: "범위 검사 없음" });
    sh(dir, "add", "-A");
    sh(dir, "commit", "-q", "-m", "reports");
    sh(dir, "commit", "-q", "--allow-empty", "-m", `Revert "feat: a"\n\nThis reverts commit ${done.committed!.sha}.`);
    const reverted = revertedShas(dir);
    expect(reverted.size).toBe(1);
    const [row] = scorecard([{ reports: store.list(dir), reverted }]);
    expect(row).toMatchObject({ author: "AI · Claude", kind: "ai", reports: 2, approvedFirstTime: 1, rejected: 1, committed: 1, reverted: 1 });
    expect(row.medianToCommitMin).not.toBeNull();
  });
});

describe("alerts that must arrive", () => {
  it("keeps an alert until seen, does not repeat the same key, and sends an unseen urgent one again once", async () => {
    const sent: string[] = [];
    const book = new AlertBook({ file: path.join(scratch, "alerts.json"), send: async (t) => (sent.push(t), [{ channel: "telegram", ok: true }]), channels: () => 1, noTimers: true });
    const a = await book.raise("freeze", "high", "전체 멈춤", 1000);
    await book.raise("freeze", "high", "전체 멈춤", 2000);
    expect(sent).toHaveLength(1);
    expect(a.sends[0]).toMatchObject({ channel: "telegram", ok: true });
    expect(await book.tick(1000 + RESEND_MS - 1)).toBe(0);
    expect(await book.tick(1000 + RESEND_MS)).toBe(1);
    expect(await book.tick(1000 + RESEND_MS * 3)).toBe(0);
    expect(sent[1]).toMatch(/^다시 알림/);
    expect(book.ack(a.id, "Alice")).toBe(1);
    expect(book.open()).toEqual([]);
    // Saved: a restart still shows what was raised.
    const again = new AlertBook({ file: path.join(scratch, "alerts.json"), send: async () => [], channels: () => 0, noTimers: true });
    expect(again.all()[0]).toMatchObject({ key: "freeze", ackedBy: "Alice" });
  });

  it("with no messenger the alert still exists and records that nothing was sent", async () => {
    const book = new AlertBook({ file: path.join(scratch, "alerts2.json"), send: async () => { throw new Error("no"); }, channels: () => 0, noTimers: true });
    const a = await book.raise("k", "mid", "주의");
    expect(a.sends).toEqual([]);
    expect(book.open()).toHaveLength(1);
  });

  it("records a failing channel instead of hiding it", async () => {
    const book = new AlertBook({ file: path.join(scratch, "alerts3.json"), send: async () => [{ channel: "kakao", ok: false, error: "토큰 만료" }], channels: () => 1, noTimers: true });
    const a = await book.raise("k", "high", "급함");
    expect(a.sends[0]).toMatchObject({ channel: "kakao", ok: false, error: "토큰 만료" });
  });
});
