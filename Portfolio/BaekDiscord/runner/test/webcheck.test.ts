import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkPlan, checkPlans, checkText, MAX_PACKAGES, mustNotAutoRun, runCheck, runChecks, type CheckResult } from "../src/webcheck.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-webcheck-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
let n = 0;
const project = (files: Record<string, string>) => {
  const root = path.join(scratch, `p${n++}`);
  for (const [f, t] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), t);
  }
  fs.mkdirSync(root, { recursive: true });
  return root;
};
const run = (root: string, command: string, timeoutMs?: number) => new Promise<CheckResult>((res) => runCheck(root, { command, from: "x" }, res, { timeoutMs }));

describe("the project's own check after a web AI's change", () => {
  it("takes the command a person wrote first, then what the project declares", () => {
    expect(checkPlan(project({ ".devhub/check.json": '{"command":"make check"}', "package.json": '{"scripts":{"test":"vitest"}}' }))).toEqual({ command: "make check", from: ".devhub/check.json" });
    expect(checkPlan(project({ "package.json": '{"scripts":{"test":"vitest run"}}', "pnpm-lock.yaml": "" }))?.command).toBe("pnpm test");
    // npm's placeholder is no test; a typecheck is better than nothing.
    expect(checkPlan(project({ "package.json": '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1","typecheck":"tsc"}}' }))?.command).toBe("npm run typecheck");
    expect(checkPlan(project({ "pyproject.toml": "[tool.pytest.ini_options]\n" }))?.command).toBe("python -m pytest -q");
    expect(checkPlan(project({ "go.mod": "module x\n" }))?.command).toBe("go test ./...");
    expect(checkPlan(project({ "README.md": "# x\n" }))).toBeNull();
  });

  it("does not start by itself when the change touched where the command comes from", () => {
    expect(mustNotAutoRun(["src/a.ts", "README.md"])).toBeNull();
    expect(mustNotAutoRun(["package.json"])).toContain("package.json");
    expect(mustNotAutoRun(["web/package.json", "src/a.ts"])).toContain("web/package.json");
    expect(mustNotAutoRun([".devhub/check.json"])).toContain("저절로 돌리지 않았습니다");
    expect(mustNotAutoRun(["docs/check.json"])).toBeNull();
  });

  it("tells passed, failed with the end of the output, and stopped when it runs too long", async () => {
    const root = project({ "ok.mjs": "console.log('12 passed')", "bad.mjs": "console.log('token ghp_' + 'a1B2'.repeat(9)); console.error('calc broke'); process.exit(3)" });
    const ok = await run(root, "node ok.mjs");
    expect(ok).toMatchObject({ state: "passed", note: null });
    expect(checkText(ok)).toBe("시험: node ok.mjs → 통과");
    const bad = await run(root, "node bad.mjs");
    expect(bad).toMatchObject({ state: "failed", note: "끝 코드 3" });
    expect(bad.tail).toContain("calc broke");
    expect(bad.tail).not.toContain("a1B2a1B2");
    expect(checkText(bad)).toContain("출력 끝:\n");
    const slow = await run(root, 'node -e "setTimeout(() => {}, 60000)"', 600);
    expect(slow.state).toBe("timeout");
  }, 30_000);

  it("in a monorepo, runs only the packages the change touched, each in its own folder", async () => {
    const ok = "console.log(process.cwd().split(/[\\\\/]/).pop() + ' ok')";
    const root = project({
      "package.json": '{"scripts":{"test":"node all.mjs"}}',
      "all.mjs": "console.log('whole')",
      "web/package.json": '{"scripts":{"test":"node t.mjs"}}',
      "web/t.mjs": ok,
      "web/src/a.tsx": "x",
      "api/package.json": '{"scripts":{"test":"node t.mjs"}}',
      "api/t.mjs": "console.error('api broke'); process.exit(1)",
      "docs/guide.md": "x",
      // a package.json without a check is not a package to test: its files go to the root's
      "tools/package.json": '{"name":"tools"}',
    });
    const pick = (files: string[]) => checkPlans(root, files).plans.map((p) => `${p.dir}|${p.command}`);
    expect(pick(["web/src/a.tsx", "web/src/b.tsx"])).toEqual(["web|npm test"]);
    expect(pick(["web/src/a.tsx", "api/x.js", "docs/guide.md", "tools/x.js"])).toEqual(["|npm test", "api|npm test", "web|npm test"]);
    expect(pick(["node_modules/web/x.js"])).toEqual(["|npm test"]);
    expect(pick(["README.md"])).toEqual(["|npm test"]);

    const one = await new Promise<CheckResult>((res) => runChecks(root, checkPlans(root, ["web/src/a.tsx"]).plans, res));
    expect(one).toMatchObject({ state: "passed", note: "1개 패키지 모두 통과" });
    expect(one.parts).toEqual([expect.objectContaining({ dir: "web", state: "passed" })]);
    const two = await new Promise<CheckResult>((res) => runChecks(root, checkPlans(root, ["web/src/a.tsx", "api/x.js"]).plans, res));
    expect(two.state).toBe("failed");
    expect(two.note).toContain("실패: api");
    expect(two.tail).toContain("── api: npm test ──");
    expect(two.tail).toContain("api broke");
    expect(checkText(two)).toContain("- web: npm test → 통과");
    expect(checkText(two)).toContain("- api: npm test → 실패");
  }, 60_000);

  it("runs the whole project's check when too many packages changed", () => {
    const files: Record<string, string> = { "package.json": '{"scripts":{"test":"node all.mjs"}}' };
    for (let i = 0; i <= MAX_PACKAGES; i++) files[`p${i}/package.json`] = '{"scripts":{"test":"x"}}';
    const root = project(files);
    const r = checkPlans(root, Object.keys(files).filter((f) => f !== "package.json").map((f) => f.replace("package.json", "a.js")));
    expect(r.plans).toEqual([expect.objectContaining({ dir: "", command: "npm test" })]);
    expect(r.note).toContain("프로젝트 전체 시험");
  });
});
