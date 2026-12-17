import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { areaOf, fetchRemote, pulseFor, pulseText, teamPulse, tryMerge } from "../src/pulse.js";
import type { TeamMember } from "../src/protocol.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-pulse-"));
const origin = path.join(scratch, "origin.git");
const repo = path.join(scratch, "shop");
const bobPc = path.join(scratch, "bob");
const run = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", windowsHide: true }).trim();
const as = (cwd: string, who: string, file: string, text: string, msg: string) => {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.appendFileSync(path.join(cwd, file), text);
  run(cwd, "add", "-A");
  run(cwd, "-c", `user.name=${who}`, "-c", `user.email=${who.toLowerCase()}@example.com`, "commit", "-q", "-m", msg);
};
const member = (id: string, name: string, aliases: string[] = [name]): TeamMember => ({ id, name, aliases, role: "", skills: [], focus: "", hoursPerWeek: null, buddy: null, joinedAt: 0, addedBy: "lead", manual: {} });

afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

describe("team pulse", () => {
  it("names folders two levels deep", () => {
    expect(areaOf("web/components/cart.tsx")).toBe("web/components");
    expect(areaOf("server/a.ts")).toBe("server");
    expect(areaOf("README.md")).toBe("(맨 위)");
  });

  it("shows who is doing what from git, finds the same file in two people's branches, and reads the remote after a fetch", () => {
    fs.mkdirSync(origin);
    run(origin, "init", "-q", "--bare", "-b", "main");
    fs.mkdirSync(repo);
    run(repo, "init", "-q", "-b", "main");
    run(repo, "remote", "add", "origin", origin);
    as(repo, "Alice", "web/components/cart.tsx", "export const cart = 1;\n", "feat: 장바구니 뼈대");
    run(repo, "push", "-q", "-u", "origin", "main");
    run(repo, "remote", "set-head", "origin", "main");
    // Carol (not on the team list) commits on main; Alice works on a branch.
    as(repo, "Carol", "server/api.ts", "export {};\n", "fix: 서버 응답");
    run(repo, "push", "-q", "origin", "main");
    run(repo, "checkout", "-q", "-b", "feat/coupon");
    as(repo, "Alice", "web/components/cart.tsx", "export const coupon = 1;\n", "feat: 쿠폰 칸");
    as(repo, "alice-laptop", "web/lib/가격.ts", "export const p = 1;\n", "feat: 가격 계산");
    as(repo, "Alice", ".devhub/handoffs/x.md", "# 기록\n", "chore: 인계 기록");
    run(repo, "checkout", "-q", "main");
    // Bob works on another PC and pushes his branch.
    run(scratch, "clone", "-q", origin, bobPc);
    run(bobPc, "checkout", "-q", "-b", "feat/cart-ui");
    as(bobPc, "Bob", "web/components/cart.tsx", "export const ui = 1;\n", "feat: 장바구니 화면");
    run(bobPc, "push", "-q", "-u", "origin", "feat/cart-ui");
    // A report waiting for agreement.
    fs.mkdirSync(path.join(repo, ".devhub", "reports", "r-1"), { recursive: true });
    fs.writeFileSync(path.join(repo, ".devhub", "reports", "r-1", "report.json"), JSON.stringify({ id: "r-1", author: "Bob", title: "장바구니 화면", status: "open" }));

    const team = [member("alice", "Alice", ["Alice", "alice-laptop"]), member("bob", "Bob"), member("dana", "Dana")];
    const handoffs = [{ id: "h", title: "결제 이어서", author: "Bob", at: 0, folder: "", branch: null, agent: "claude", source: "agent" as const, to: ["Alice"], files: [], done: [], next: [], notes: "" }] as never;

    // Before a fetch this PC does not know Bob's branch.
    const before = teamPulse({ root: repo, team, handoffs });
    expect(before.base).toBe("origin/main");
    expect(before.members.find((m) => m.id === "bob")!.branches).toEqual([]);
    expect(before.overlaps).toEqual([]);

    expect(fetchRemote(repo)).toEqual({ ok: true, error: null });
    const p = teamPulse({ root: repo, team, handoffs });
    const alice = p.members.find((m) => m.id === "alice")!;
    expect(alice.commits).toBe(4); // her two names count as one person
    expect(alice.branches).toEqual([expect.objectContaining({ name: "feat/coupon", remote: false, ahead: 3, areas: ["web/components", "web/lib"] })]);
    expect(alice.handed).toEqual(["결제 이어서 (Bob)"]);
    const bob = p.members.find((m) => m.id === "bob")!;
    expect(bob.branches).toEqual([expect.objectContaining({ name: "feat/cart-ui", remote: true, ahead: 1 })]);
    expect(bob.waiting).toEqual(["장바구니 화면"]);
    expect(p.members.find((m) => m.name === "Carol")).toMatchObject({ id: null, commits: 1, areas: ["server"] });
    expect(p.members.find((m) => m.id === "dana")).toMatchObject({ commits: 0, branches: [] });
    expect(p.overlaps).toEqual([{ level: "file", areas: ["web/components"], files: ["web/components/cart.tsx"], conflicts: ["web/components/cart.tsx"], who: [expect.objectContaining({ name: expect.any(String) }), expect.anything()] }]);
    expect(p.overlaps[0].who.map((w) => w.branch).sort()).toEqual(["feat/cart-ui", "feat/coupon"]);
    expect(p.fetchedAt).not.toBeNull();

    const text = pulseText(p);
    expect(text).toContain("- Dana: 최근 7일 기록 없음");
    expect(text).toMatch(/! 겹침: .*같은 파일 web\/components\/cart\.tsx/);
    const forAlice = pulseFor(p, "alice");
    expect(forAlice[0]).toBe("- Bob의 feat/cart-ui가 내 feat/coupon와 같은 파일(web/components/cart.tsx)를 고칩니다 (지금 합치면 충돌: web/components/cart.tsx). 먼저 이야기해 두세요");
    expect(forAlice.some((l) => l.startsWith("- Bob: feat/cart-ui"))).toBe(true);
    expect(forAlice.some((l) => l.includes("Dana"))).toBe(false);

    // Once Alice's branch is merged it is no longer in progress.
    run(repo, "-c", "user.name=Alice", "-c", "user.email=a@example.com", "merge", "-q", "--no-ff", "--no-edit", "feat/coupon");
    run(repo, "push", "-q", "origin", "main");
    expect(teamPulse({ root: repo, team, handoffs: [] }).members.find((m) => m.id === "alice")!.branches).toEqual([]);
  });

  it("tries a merge without touching anyone's files", () => {
    run(repo, "checkout", "-q", "-b", "try/a", "main");
    as(repo, "Alice", "web/new-a.ts", "a\n", "a");
    run(repo, "checkout", "-q", "-b", "try/b", "main");
    as(repo, "Bob", "web/new-b.ts", "b\n", "b");
    const before = run(repo, "status", "--porcelain") + run(repo, "rev-parse", "HEAD");
    expect(tryMerge(repo, "try/a", "try/b")).toEqual([]);
    expect(tryMerge(repo, "try/a", "no-such-branch")).toBeNull();
    expect(run(repo, "status", "--porcelain") + run(repo, "rev-parse", "HEAD")).toBe(before);
  });

  it("outside git there is nothing to read, and a fetch says why it failed", () => {
    const plain = path.join(scratch, "plain");
    fs.mkdirSync(plain);
    const p = teamPulse({ root: plain, team: [member("x", "X")], handoffs: [] });
    expect(p.base).toBeNull();
    expect(p.members).toEqual([expect.objectContaining({ id: "x", commits: 0 })]);
    const f = fetchRemote(plain);
    expect(f.ok).toBe(false);
    expect(f.error).toBeTruthy();
  });
});
