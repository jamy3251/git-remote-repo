import fs from "node:fs";
import path from "node:path";
import { detectDangerText } from "../danger.js";

/**
 * What the supervisor may approve on its own under the `auto` policy when Claude Code asks for a
 * permission (the hook tells which tool and with what input). "No dangerous pattern found" is not a
 * reason to approve; only this list is:
 *
 * - read-only tools, and file edits inside the session's folder;
 * - commands and paths the project allows in its shared `.claude/settings.json`
 *   (`permissions.allow`, the same list Claude Code reads, committed so the team shares it).
 *
 * The project's `permissions.deny` always wins. Everything else goes to a person.
 */

export interface PermissionRules {
  allow: string[];
  deny: string[];
  /** The settings files the rules came from. */
  files: string[];
}

export interface AllowVerdict {
  ok: boolean;
  reason: string;
}

const READ_ONLY = new Set(["Read", "Glob", "Grep", "LS", "NotebookRead", "TodoWrite", "TodoRead", "BashOutput"]);
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const PATH_TOOLS = new Set([...EDIT_TOOLS, "Read", "NotebookRead"]);
/** A command with these could run something the allowed prefix does not cover. */
const SHELL_OPERATORS = /[;&|`<>\n]|\$\(/;

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length < 500) : []);

/** Rules from `.claude/settings.json` in the session folder and every folder above it, up to `stopAt`. */
export function loadPermissionRules(cwd: string, stopAt: string | null = null): PermissionRules {
  const rules: PermissionRules = { allow: [], deny: [], files: [] };
  let dir = path.resolve(cwd);
  const stop = stopAt ? path.resolve(stopAt) : null;
  for (let i = 0; i < 30; i++) {
    const file = path.join(dir, ".claude", "settings.json");
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { permissions?: { allow?: unknown; deny?: unknown } };
      rules.allow.push(...strings(raw.permissions?.allow));
      rules.deny.push(...strings(raw.permissions?.deny));
      rules.files.push(file);
    } catch {
      /* none here, or not JSON */
    }
    if (fs.existsSync(path.join(dir, ".git")) || dir === stop) break;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return rules;
}

/** `Bash(npm test:*)` → { tool: "Bash", spec: "npm test:*" }; `Read` → { tool: "Read", spec: null }. */
export function parseRule(rule: string): { tool: string; spec: string | null } | null {
  const m = rule.trim().match(/^([A-Za-z][\w.-]*)(?:\((.*)\))?$/s);
  if (!m) return null;
  return { tool: m[1], spec: m[2] === undefined || m[2] === "" || m[2] === "*" ? null : m[2] };
}

function globToRegex(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        re += ".*";
        i += 1;
        if (glob[i + 1] === "/") i += 1;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i");
}

/** Claude Code's Bash rule: exact command, `prefix:*`, or a `*` wildcard. */
function commandMatches(spec: string, command: string): boolean {
  const cmd = command.trim().replace(/\s+/g, " ");
  if (spec.endsWith(":*")) {
    const prefix = spec.slice(0, -2).trim();
    return cmd === prefix || cmd.startsWith(`${prefix} `);
  }
  if (spec.includes("*")) return new RegExp(`^${spec.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(cmd);
  return cmd === spec.trim();
}

const slash = (p: string) => p.replace(/\\/g, "/");

/** Path rules: `//abs`, `~/x` is not honoured (no home here), `/x` and `x` are relative to the project root. */
function pathMatches(spec: string, file: string, root: string): boolean {
  const abs = slash(path.resolve(root, file));
  let pattern: string;
  if (spec.startsWith("//")) pattern = spec.slice(1);
  else if (spec.startsWith("~")) return false;
  else pattern = `${slash(root).replace(/\/$/, "")}/${spec.replace(/^\.?\//, "")}`;
  return globToRegex(slash(pattern)).test(abs);
}

function ruleMatches(rule: string, tool: string, target: string, root: string): boolean {
  const r = parseRule(rule);
  if (!r) return false;
  // Claude Code's `Edit(...)` rules cover every file-editing tool.
  const sameTool = r.tool === tool || (r.tool === "Edit" && EDIT_TOOLS.has(tool));
  if (!sameTool) return false;
  if (r.spec === null) return true;
  if (tool === "Bash" || tool === "PowerShell") return commandMatches(r.spec, target);
  if (PATH_TOOLS.has(tool)) return target !== "" && pathMatches(r.spec, target, root);
  if (tool === "WebFetch") {
    const m = r.spec.match(/^domain:(.+)$/);
    if (!m) return false;
    try {
      const host = new URL(target).hostname;
      return host === m[1] || host.endsWith(`.${m[1]}`);
    } catch {
      return false;
    }
  }
  return r.spec === target;
}

function inside(folder: string, file: string): boolean {
  const rel = path.relative(path.resolve(folder), path.resolve(folder, file));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * May the supervisor approve this tool call by itself? `target` is the command for a shell tool,
 * the file path for a file tool, the URL for a web tool (see `toolInputSummary`).
 */
export function autoAllowed(opts: { tool: string | null; target: string; cwd: string; rules: PermissionRules; root?: string }): AllowVerdict {
  const { tool, target, cwd, rules } = opts;
  const root = opts.root ?? cwd;
  if (!tool) return { ok: false, reason: "어떤 도구인지 모름" };
  const denied = rules.deny.find((r) => ruleMatches(r, tool, target, root));
  if (denied) return { ok: false, reason: `프로젝트 금지 목록: ${denied}` };
  const isShell = tool === "Bash" || tool === "PowerShell";
  if (isShell && SHELL_OPERATORS.test(target)) return { ok: false, reason: "명령에 연결·리디렉션 기호가 있음" };
  if (PATH_TOOLS.has(tool) && target && !inside(cwd, target)) {
    const allowed = rules.allow.find((r) => ruleMatches(r, tool, target, root));
    return allowed ? { ok: true, reason: `프로젝트 허용 목록: ${allowed}` } : { ok: false, reason: "세션 폴더 밖의 파일" };
  }
  if (READ_ONLY.has(tool)) return { ok: true, reason: "읽기 전용 도구" };
  if (EDIT_TOOLS.has(tool) && target) return { ok: true, reason: "세션 폴더 안의 편집" };
  const allowed = rules.allow.find((r) => ruleMatches(r, tool, target, root));
  if (allowed) return { ok: true, reason: `프로젝트 허용 목록: ${allowed}` };
  return { ok: false, reason: "허용 목록에 없음" };
}

/** Codex's names for running a command (its hook reports them the way Claude Code reports Bash). */
const CODEX_SHELL = new Set(["Bash", "shell", "local_shell", "exec_command", "shell_command", "unified_exec"]);

/** The Claude Code tool name a rule for this Codex tool is written with (null: no rule, e.g. a patch). */
export function ruleToolFor(agent: string, tool: string | null): string | null {
  if (agent !== "codex") return tool;
  if (tool && CODEX_SHELL.has(tool)) return "Bash";
  return null;
}

/** Files an apply_patch touches: its `*** Add/Update/Delete File:` and `*** Move to:` lines. */
export function patchFiles(patch: string): string[] {
  const out: string[] = [];
  for (const m of patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)) out.push(m[1].trim());
  return out;
}

/**
 * The same list for a Codex permission request: a command is judged as Bash (same project rules, no
 * chaining), a patch only when every file it touches is inside the session folder.
 */
export function codexAutoAllowed(opts: { tool: string | null; target: string; cwd: string; rules: PermissionRules; root?: string }): AllowVerdict {
  const { tool, target, cwd } = opts;
  if (!tool) return { ok: false, reason: "어떤 도구인지 모름" };
  if (CODEX_SHELL.has(tool)) return autoAllowed({ ...opts, tool: "Bash" });
  if (tool === "apply_patch" || tool === "ApplyPatch") {
    const files = patchFiles(target);
    if (!files.length) return { ok: false, reason: "패치가 고칠 파일을 알 수 없음" };
    const outside = files.find((f) => !inside(cwd, f));
    if (outside) return { ok: false, reason: `세션 폴더 밖의 파일: ${outside}` };
    const denied = opts.rules.deny.find((r) => files.some((f) => ruleMatches(r, "Edit", f, opts.root ?? cwd)));
    if (denied) return { ok: false, reason: `프로젝트 금지 목록: ${denied}` };
    return { ok: true, reason: `세션 폴더 안의 편집(${files.length}개 파일)` };
  }
  return autoAllowed(opts);
}

/** The shared settings file a new rule goes into: `.claude/settings.json` at the repository root (or the folder itself). */
export function sharedSettingsFile(cwd: string, stopAt: string | null = null): string {
  let dir = path.resolve(cwd);
  const stop = stopAt ? path.resolve(stopAt) : null;
  for (let i = 0; i < 30; i++) {
    if (fs.existsSync(path.join(dir, ".git"))) return path.join(dir, ".claude", "settings.json");
    if (dir === stop) break;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return path.join(path.resolve(cwd), ".claude", "settings.json");
}

/**
 * The narrowest rule that would have allowed this request, for a person to add with one tap:
 * the exact command, the one file, the one domain. Null when no safe rule fits (chained commands,
 * a file outside the project).
 */
export function proposeRule(tool: string | null, target: string, root: string): string | null {
  if (!tool || !/^[A-Za-z][\w.-]*$/.test(tool)) return null;
  const t = target.trim();
  if (tool === "Bash" || tool === "PowerShell") {
    if (!t || SHELL_OPERATORS.test(t) || /[()]/.test(t) || t.length > 300) return null;
    return `${tool}(${t.replace(/\s+/g, " ")})`;
  }
  if (PATH_TOOLS.has(tool)) {
    if (!t) return null;
    const rel = slash(path.relative(path.resolve(root), path.resolve(root, t)));
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || /[()*?]/.test(rel)) return null;
    return `${EDIT_TOOLS.has(tool) ? "Edit" : tool}(${rel})`;
  }
  if (tool === "WebFetch") {
    try {
      const host = new URL(t).hostname;
      return host ? `WebFetch(domain:${host})` : null;
    } catch {
      return null;
    }
  }
  // Other tools (MCP and the like): the tool as a whole.
  return tool;
}

/** Add a rule to `permissions.allow` of a settings file, keeping everything else. A file that is not JSON is left alone. */
export function addAllowRule(file: string, rule: string): { added: boolean } {
  let doc: Record<string, unknown> = {};
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${file}: JSON 객체가 아닙니다`);
    doc = parsed as Record<string, unknown>;
  }
  const perms = doc.permissions && typeof doc.permissions === "object" && !Array.isArray(doc.permissions) ? (doc.permissions as Record<string, unknown>) : {};
  const allow = strings(perms.allow);
  if (allow.includes(rule)) return { added: false };
  doc.permissions = { ...perms, allow: [...allow, rule] };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return { added: true };
}

export const ALLOW_COMMANDS_MAX = 5;

/**
 * A command a person lets one session run (`--allowedTools "Bash(<cmd>)"`): exact text only, no
 * chaining, quoting or substitution, nothing the danger table flags. Null when it does not qualify.
 */
export function cleanAllowCommand(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cmd = raw.trim().replace(/\s+/g, " ");
  if (!cmd || cmd.length > 200) return null;
  if (SHELL_OPERATORS.test(cmd) || /["'()\\%^]/.test(cmd)) return null;
  if (detectDangerText(cmd).danger) return null;
  return cmd;
}

export function cleanAllowCommands(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map(cleanAllowCommand).filter((c): c is string => !!c))].slice(0, ALLOW_COMMANDS_MAX);
}
