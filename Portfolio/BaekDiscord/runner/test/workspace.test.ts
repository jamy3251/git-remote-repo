import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gitChangesSync, gitSummary, newFileLines } from "../src/workspace.js";
import { gitDelta } from "../src/worklog.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-ws-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const repo = path.join(scratch, "repo");
fs.mkdirSync(path.join(repo, "api"), { recursive: true });
const sh = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
sh("init", "-q");
sh("config", "user.name", "t");
sh("config", "user.email", "t@example.com");
sh("config", "core.autocrlf", "false");
fs.writeFileSync(path.join(repo, "api", "a.js"), "one\n");
sh("add", ".");
sh("commit", "-qm", "init");

describe("changed lines", () => {
  it("count the lines of new files git does not track yet", async () => {
    const before = gitChangesSync(path.join(repo, "api"));
    fs.writeFileSync(path.join(repo, "api", "a.js"), "one\ntwo\n");
    fs.writeFileSync(path.join(repo, "api", "a.test.js"), "t1\nt2\nt3\nt4\nt5");
    fs.writeFileSync(path.join(repo, "api", "logo.bin"), Buffer.from([1, 0, 2, 3]));
    const s = (await gitSummary(path.join(repo, "api"), 0))!;
    expect(s.insertions).toBe(1 + 5);
    expect(s.changed.find((f) => f.path === "api/a.test.js")).toMatchObject({ status: "??", insertions: 5 });
    expect(s.changed.find((f) => f.path === "api/logo.bin")?.insertions).toBe(0);
    expect(gitDelta(before, s)).toMatchObject({ insertions: 6, deletions: 0 });
    // A new file that grows during the session counts only the lines it gained.
    const mid = gitChangesSync(path.join(repo, "api"));
    expect(mid?.find((f) => f.path === "api/a.test.js")?.insertions).toBe(5);
    fs.appendFileSync(path.join(repo, "api", "a.test.js"), "\nt6\n");
    expect(gitDelta(mid, (await gitSummary(path.join(repo, "api"), 0))!).insertions).toBe(1);
  });

  it("an empty, missing or huge file counts as 0", () => {
    fs.writeFileSync(path.join(repo, "empty.txt"), "");
    expect(newFileLines(repo, "empty.txt")).toBe(0);
    expect(newFileLines(repo, "nope.txt")).toBe(0);
    expect(newFileLines(repo, "api/a.js")).toBe(2);
  });
});
