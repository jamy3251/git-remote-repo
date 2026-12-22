import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { killTree } from "./preview.js";
import { redactSecrets } from "./security.js";
import type { WebCheck } from "./protocol.js";

/**
 * After a person applies a web AI's change, the project's own check runs and its result goes back to that web AI
 * (devhub_code_status), so it learns whether the change works without anyone copying a log.
 *
 * The command comes from the project: `.devhub/check.json` ({"command": "..."}) when a person wrote one, else
 * what the project already declares (package.json "test", pytest, cargo, go). A change that touches the file
 * the command comes from does not run by itself: that would run what the web AI just wrote as the command.
 */

export interface CheckPlan {
  command: string;
  /** The file it was read from, relative to the project. */
  from: string;
}

/** Its `note` says why it did not run or how it ended; `tail` is the end of what it printed, secrets masked. */
export type CheckResult = WebCheck;

const TAIL = 4000;
export const CHECK_TIMEOUT_MS = 10 * 60_000;
const NPM_NO_TEST = /no test specified/i;

const read = (f: string) => {
  try {
    return fs.readFileSync(f, "utf8");
  } catch {
    return null;
  }
};

/** The check this project declares, or null with nothing to run. */
export function checkPlan(root: string): CheckPlan | null {
  const own = read(path.join(root, ".devhub", "check.json"));
  if (own) {
    try {
      const c = (JSON.parse(own) as { command?: unknown }).command;
      if (typeof c === "string" && c.trim()) return { command: c.trim().slice(0, 300), from: ".devhub/check.json" };
    } catch {
      /* fall through to what the project declares */
    }
  }
  const pkg = read(path.join(root, "package.json"));
  if (pkg) {
    try {
      const scripts = ((JSON.parse(pkg) as { scripts?: Record<string, unknown> }).scripts ?? {}) as Record<string, unknown>;
      const runner = fs.existsSync(path.join(root, "pnpm-lock.yaml")) ? "pnpm" : fs.existsSync(path.join(root, "yarn.lock")) ? "yarn" : "npm";
      if (typeof scripts.test === "string" && !NPM_NO_TEST.test(scripts.test)) return { command: runner === "npm" ? "npm test" : `${runner} test`, from: "package.json" };
      for (const name of ["typecheck", "check", "lint"]) if (typeof scripts[name] === "string") return { command: `${runner} run ${name}`, from: "package.json" };
    } catch {
      /* unreadable package.json: try the others */
    }
  }
  const py = read(path.join(root, "pyproject.toml")) ?? "";
  if (/\[tool\.pytest/.test(py) || fs.existsSync(path.join(root, "pytest.ini")) || (py && fs.existsSync(path.join(root, "tests")))) return { command: "python -m pytest -q", from: fs.existsSync(path.join(root, "pytest.ini")) ? "pytest.ini" : "pyproject.toml" };
  if (fs.existsSync(path.join(root, "Cargo.toml"))) return { command: "cargo test", from: "Cargo.toml" };
  if (fs.existsSync(path.join(root, "go.mod"))) return { command: "go test ./...", from: "go.mod" };
  return null;
}

/** Files whose change can change what the check runs. */
const COMMAND_FILES = /^(package\.json|pyproject\.toml|pytest\.ini|setup\.cfg|tox\.ini|conftest\.py|Cargo\.toml|go\.mod|Makefile|\.npmrc|\.yarnrc(\.yml)?)$/i;

/** Why this change must not start the check by itself, or null. */
export function mustNotAutoRun(changed: string[]): string | null {
  const hit = changed.filter((f) => {
    const p = f.replace(/\\/g, "/");
    return COMMAND_FILES.test(p.split("/").pop() ?? "") || /(^|\/)\.devhub\/check\.json$/i.test(p);
  });
  return hit.length ? `고침이 시험 명령을 정하는 파일(${hit.join(", ")})을 바꿔 저절로 돌리지 않았습니다. 화면에서 확인하고 직접 돌리세요` : null;
}

/** Runs the check in the project and calls back once with the result. */
export function runCheck(root: string, plan: CheckPlan, done: (r: CheckResult) => void, opts: { timeoutMs?: number; now?: () => number } = {}): CheckResult {
  const now = opts.now ?? Date.now;
  const r: CheckResult = { command: plan.command, state: "running", note: null, tail: "", startedAt: now(), endedAt: null };
  let out = "";
  const child = spawn(plan.command, { cwd: root, shell: true, windowsHide: true, detached: process.platform !== "win32", env: { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" } });
  const take = (b: Buffer) => {
    out = (out + b.toString("utf8")).slice(-TAIL * 4);
  };
  child.stdout?.on("data", take);
  child.stderr?.on("data", take);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    if (child.pid) killTree(child.pid);
  }, opts.timeoutMs ?? CHECK_TIMEOUT_MS);
  timer.unref?.();
  const finish = (code: number | null, err?: Error) => {
    if (r.endedAt) return;
    clearTimeout(timer);
    // eslint-disable-next-line no-control-regex
    r.tail = redactSecrets(out.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r\n?/g, "\n")).slice(-TAIL);
    r.endedAt = now();
    r.state = timedOut ? "timeout" : code === 0 ? "passed" : "failed";
    r.note = timedOut ? `${Math.round((opts.timeoutMs ?? CHECK_TIMEOUT_MS) / 60_000)}분이 넘어 멈췄습니다` : err ? `시작하지 못했습니다: ${err.message}` : code === 0 ? null : `끝 코드 ${code}`;
    done({ ...r });
  };
  child.on("error", (e) => finish(null, e));
  child.on("close", (code) => finish(code));
  return { ...r };
}

/** For the web AI: what ran and how it ended, with the end of its output when it failed. */
export function checkText(c: CheckResult | null | undefined): string {
  if (!c) return "";
  if (c.state === "skipped") return `시험: 돌리지 않음 — ${c.note ?? ""}`;
  if (c.state === "running") return `시험: ${c.command} 돌리는 중`;
  const head = `시험: ${c.command} → ${c.state === "passed" ? "통과" : c.state === "timeout" ? "시간 초과" : "실패"}${c.note ? ` (${c.note})` : ""}`;
  return c.state === "passed" ? head : `${head}\n출력 끝:\n${c.tail.slice(-2500)}`;
}
