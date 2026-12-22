import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkPlan, checkText, mustNotAutoRun, runCheck, type CheckResult } from "../src/webcheck.js";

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
});
