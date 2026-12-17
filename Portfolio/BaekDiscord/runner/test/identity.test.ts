import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { IdentityStore, fingerprint, fingerprintOfCommit, identityText, parseStamp, readKeys, verifyCommit, verifyRecent } from "../src/identity.js";
import type { TeamMember } from "../src/protocol.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-identity-"));
const repo = path.join(scratch, "mono");
const proj = path.join(repo, "shop");
const run = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8", windowsHide: true }).trim();
const commit = (who: string, msg: string) => {
  run("add", "-A");
  run("-c", `user.name=${who}`, "-c", "user.email=x@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", msg);
  return run("rev-parse", "HEAD");
};
const write = (rel: string, text: string) => (fs.mkdirSync(path.dirname(path.join(proj, rel)), { recursive: true }), fs.writeFileSync(path.join(proj, rel), text));
const member = (name: string): TeamMember => ({ id: name.toLowerCase(), name, aliases: [name], role: "", skills: [], focus: "", hoursPerWeek: null, buddy: null, joinedAt: 0, addedBy: "lead", manual: {} });

afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

describe("identity of a piece of work", () => {
  it("stamps a commit, confirms it on another PC's view, and notices changes after the stamp", () => {
    fs.mkdirSync(proj, { recursive: true });
    run("init", "-q", "-b", "main");
    write("a.ts", "export const a = 1;\n");
    fs.writeFileSync(path.join(repo, "other.txt"), "다른 프로젝트\n");
    commit("Alice", "init");

    const pc = new IdentityStore(path.join(scratch, "data", "identity.json"));
    expect(pc.published(proj)).toBeNull();
    const key = pc.publish(proj, "Alice", "집 PC\n");
    expect(key).toMatchObject({ owner: "Alice", label: "집 PC" });
    expect(fs.readFileSync(path.join(scratch, "data", "identity.json"), "utf8")).toContain("privateKey");
    expect(JSON.stringify(readKeys(proj))).not.toContain("privateKey");
    // The same key again keeps its first date; another store is another key.
    expect(new IdentityStore(path.join(scratch, "data", "identity.json")).keyId()).toBe(pc.keyId());
    commit("Alice", "chore: 서명 키");

    // A change made by an AI, committed by 민수 through his account on Alice's PC.
    write("한글 파일.ts", "export const k = 1;\n");
    write("a.ts", "export const a = 2;\n");
    write(".devhub/reports/r-1/report.json", "{}");
    run("add", "-A");
    // What will be committed: read the staged blobs the way the report snapshot does.
    const staged = run("-c", "core.quotepath=false", "ls-files", "-s", "--", "shop").split("\n").map((l) => [l.split("\t")[1].replace(/^shop\//, ""), l.split(" ")[1]] as [string, string]);
    const { fp, n } = fingerprint(staged.filter(([p]) => p !== ".devhub/keys/" + pc.keyId() + ".json"));
    expect(n).toBe(2);
    const line = pc.stamp({ by: "민수", author: "AI · 맡겨 두기", kind: "ai", agent: "claude", report: "r-1", fp, n });
    expect(parseStamp(`x\n\n${line}\n`)?.payload).toMatchObject({ by: "민수", report: "r-1", key: pc.keyId() });
    const sha = commit("Alice", `feat: 가격\n\nDevHub-Report: .devhub/reports/r-1/index.html\n${line}`);
    expect(fingerprintOfCommit(proj, sha).fp).toBe(fp);

    const team = [member("Alice"), member("민수")];
    const ok = verifyCommit(proj, sha, team);
    expect(ok).toMatchObject({ verdict: "verified", by: "민수", author: "AI · 맡겨 두기", kind: "ai", report: "r-1" });
    expect(ok.key).toMatchObject({ owner: "Alice", label: "집 PC", firstSeen: { author: "Alice" } });
    const text = identityText(ok);
    expect(text).toContain("판정: 확인됨");
    expect(text).toContain("[맞음] Alice의 PC(집 PC) 키로 서명됨");
    expect(text).toContain("[맞음] 커밋한 사람 민수은 팀 명단에 있습니다");
    expect(text).toContain("[참고] AI가 쓴 변경: AI · 맡겨 두기 (claude)");
    expect(text).toContain("[참고] git 서명 없음");

    // Someone not on the list: said, not hidden.
    expect(identityText(verifyCommit(proj, sha, [member("Alice")]))).toContain("[문제] 커밋한 사람 민수이 팀 명단에 없습니다");

    // The same stamp on different content: amended after the stamp.
    write("a.ts", "export const a = 666;\n");
    const amended = (run("add", "-A"), run("-c", "user.name=Mallory", "-c", "user.email=m@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "--amend", "--no-edit"), run("rev-parse", "HEAD"));
    expect(verifyCommit(proj, amended).verdict).toBe("altered");

    // A stamp whose words were changed: the signature no longer fits.
    const p = parseStamp(line)!;
    const forged = `DevHub-Stamp: ${Buffer.from(p.raw.replace("민수", "Mallory")).toString("base64url")}.${p.sig.toString("base64url")}`;
    write("b.ts", "export {};\n");
    expect(verifyCommit(proj, commit("Mallory", `feat: b\n\n${forged}`)).verdict).toBe("bad");

    // A key this repository does not know.
    const stranger = new IdentityStore(path.join(scratch, "other", "identity.json"));
    write("c.ts", "export {};\n");
    const unknown = verifyCommit(proj, commit("Eve", `feat: c\n\n${stranger.stamp({ by: "Eve", author: "Eve", kind: "human", agent: null, report: null, fp: "0".repeat(64), n: 1 })}`));
    expect(unknown.verdict).toBe("bad");
    expect(unknown.checks[0].text).toContain("저장소의 .devhub/keys에 없습니다");

    // A key file posing under another id is ignored.
    fs.writeFileSync(path.join(proj, ".devhub", "keys", "0123456789abcdef.json"), JSON.stringify({ ...key, keyId: "0123456789abcdef" }));
    expect(readKeys(proj).map((k) => k.keyId)).toEqual([pc.keyId()]);

    const recent = verifyRecent(proj, 10);
    expect(recent.map((c) => c.verdict)).toEqual(["bad", "bad", "altered", "none", "none"]);
    expect(() => verifyCommit(proj, "--all")).toThrow("커밋 이름");
    expect(() => verifyCommit(proj, "deadbeef")).toThrow("그 커밋이 없습니다");
  });
});

