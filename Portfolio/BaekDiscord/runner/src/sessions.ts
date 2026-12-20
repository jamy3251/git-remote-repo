import { EventEmitter } from "node:events";
import { cleanAllowCommands } from "./supervisor/allowlist.js";
import { spawn as spawnChild, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as pty from "node-pty";
import type { CreateSessionRequest, Policy, SessionInfo, SessionStatus } from "./protocol.js";
import { findPreset } from "./presets.js";
import { isWindows } from "./config.js";
import { tailLines } from "./supervisor/ansi.js";
import { RunnerError } from "./errors.js";
import { feed } from "./feed.js";
import { canInjectCodexHooks, canInjectHooks, detectAgent, withCodexHooks, withHookSettings, writeCodexHookLauncher, writeHookSettings } from "./hooks.js";
import { registerExactSecret, unregisterExactSecret } from "./security.js";

interface Session {
  info: SessionInfo;
  proc: pty.IPty | ChildProcess | null;
  history: string[];
  historyBytes: number;
  /** The prompt a one-shot preset was started with (for the work log). */
  prompt: string | null;
  crossReview: CreateSessionRequest["crossReview"] | null;
  /** false when the request asked to leave no handoff record. */
  handoff: boolean;
  /** Minutes after which the runner stops it, or null. */
  maxMinutes: number | null;
  /** Cost cap in USD (run-once Claude: passed to the CLI; interactive Claude: watched by the runner). */
  budgetUsd: number | null;
  /** Token cap of a Codex session (watched by the runner), or null. */
  maxTokens: number | null;
  /** Set when Claude Code hooks were attached: what the hook script must present, and its settings file. */
  hook: { secret: string; settingsFile: string } | null;
  /** Pieces of text still to be typed into Codex, one at a time (codexPieces). */
  typing?: string[];
}

export interface SessionHookOptions {
  /** Where per-session settings files go (runner/.data/hooks). */
  dir: string;
  /** runner/bin/devhub-hook.mjs */
  script: string;
  /** `POST` target for the hook script, e.g. http://127.0.0.1:7331/runner/hooks. */
  url: () => string;
}

export interface SessionManagerOptions {
  cwdRoot: string;
  maxSessions: number;
  historyBytes: number;
  defaultPolicy: Policy;
  /** Called synchronously right before the process spawns (e.g. to snapshot the folder's git state). */
  beforeSpawn?: (info: SessionInfo) => void;
  /** An MCP config file to give this Claude session (crew sessions get DevHub's crew tools), or null. */
  mcpConfigFor?: (info: SessionInfo) => string | null;
  /** Text actually sent to a run-once session in place of its instruction. The stored instruction stays as written. */
  wrapPrompt?: (info: SessionInfo, prompt: string, req: CreateSessionRequest) => string;
  /** This PC's model server for "local" presets: Anthropic-compatible base URL (no /v1) and default model. */
  localAgent?: () => { base: string; model: string } | null;
  /** Attach Claude Code hooks to interactive Claude sessions. Off when null or absent. */
  hooks?: SessionHookOptions | null;
}

/** Variables a session's agent must never see: the runner's own admin credential. */
const SESSION_ENV_DENY = [
  "RUNNER_TOKEN",
  // Markers of the Claude Code session that started the runner (e.g. `npm run dev` asked of Claude).
  // Inherited, they make every child `claude` a sub-session: transcript saving turns off, so the
  // session cannot be resumed later. The messaging token is also that parent's credential.
  "CLAUDECODE",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_PID",
  "CLAUDE_EFFORT",
];

/** Ollama-style model names: "qwen3.5:9b", "hf.co/org/model:Q4_K_M". */
export const LOCAL_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

/**
 * Claude Code pointed at a local Anthropic-compatible server: every model tier it asks for (opus, sonnet,
 * haiku, subagents) maps to the one local model, and no Anthropic key is sent.
 */
export function localAgentEnv(base: string, model: string): Record<string, string> {
  return {
    ANTHROPIC_BASE_URL: base.replace(/\/v1\/?$/, "").replace(/\/+$/, ""),
    ANTHROPIC_AUTH_TOKEN: "ollama",
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
    // Nothing goes to Anthropic's servers from a local session (no telemetry, no update checks).
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
}

/** Environment for a spawned session: the runner's environment minus its credentials, plus session markers. */
export function sessionEnv(base: NodeJS.ProcessEnv, id: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    // Windows env names are case-insensitive, so compare upper-cased.
    if (SESSION_ENV_DENY.includes(k.toUpperCase())) continue;
    env[k] = v;
  }
  return { ...env, DEVHUB_SESSION: id, TERM: "xterm-256color", FORCE_COLOR: "1" };
}

/**
 * Wrap a command line in the platform shell. On Windows the PTY path receives a
 * single verbatim string because node-pty re-quotes array arguments (which
 * breaks `cmd /c "..."`); the pipe path uses windowsVerbatimArguments instead.
 */
function shellWrap(command: string): { file: string; args: string[]; ptyArgs: string | string[] } {
  if (isWindows) {
    const line = `/d /s /c "${command}"`;
    return { file: "cmd.exe", args: [line], ptyArgs: line };
  }
  const args = ["-lc", command];
  return { file: "/bin/sh", args, ptyArgs: args };
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function clampDim(v: number | undefined, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 && v < 1000 ? Math.floor(v) : fallback;
}

function isPty(p: pty.IPty | ChildProcess): p is pty.IPty {
  return typeof (p as pty.IPty).onData === "function";
}

export class SessionManager extends EventEmitter {
  private sessions = new Map<string, Session>();

  constructor(private opts: SessionManagerOptions) {
    super();
  }

  list(): SessionInfo[] {
    return [...this.sessions.values()].map((s) => ({ ...s.info }));
  }

  get(id: string): SessionInfo | undefined {
    const s = this.sessions.get(id);
    return s ? { ...s.info } : undefined;
  }

  history(id: string): string {
    return this.sessions.get(id)?.history.join("") ?? "";
  }

  resolveCwd(cwd?: string): string {
    const target = path.resolve(cwd ? cwd : this.opts.cwdRoot);
    // Windows: the root may be a short 8.3 name (C:\Users\RUNNER~1) and git gives the long one; compare real paths too.
    const real = (p: string) => {
      try {
        return fs.realpathSync.native(p);
      } catch {
        return p;
      }
    };
    if (!isInside(this.opts.cwdRoot, target) && !isInside(real(this.opts.cwdRoot), real(target))) {
      throw new RunnerError("cwd_outside_root", `cwd must be inside ${this.opts.cwdRoot}`);
    }
    if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
      throw new RunnerError("folder_missing", `cwd does not exist: ${target}`);
    }
    return target;
  }

  /**
   * `opts.cwd`: a folder the runner made itself (a worktree), used as is. Requests from clients never
   * set it; their folder must be inside the root.
   */
  create(req: CreateSessionRequest, opts: { cwd?: string } = {}): SessionInfo {
    const running = [...this.sessions.values()].filter((s) => s.info.status === "running").length;
    if (running >= this.opts.maxSessions) {
      throw new RunnerError("session_limit", `session limit reached (${this.opts.maxSessions})`);
    }
    const preset = findPreset(req.preset);
    if (!preset) throw new RunnerError("preset_unknown", `unknown preset: ${req.preset}`);
    // Checked before anything is registered, so a missing local server leaves no half-made session.
    let localEnv: Record<string, string> | null = null;
    if (preset.local) {
      const at = this.opts.localAgent?.() ?? null;
      if (!at) throw new RunnerError("bad_request", "이 PC의 로컬 모델 서버(Ollama)가 켜져 있지 않습니다. ollama serve 후 다시 하세요");
      localEnv = localAgentEnv(at.base, typeof req.model === "string" && LOCAL_MODEL_RE.test(req.model) ? req.model : at.model);
    }
    const command = (preset.command || req.command || "").trim();
    if (!command) throw new RunnerError("bad_request", "command is required for custom preset");
    const cwd = opts.cwd ?? this.resolveCwd(req.cwd);
    const prompt = (req.prompt ?? "").trim();
    if (preset.acceptsPrompt && !prompt) throw new RunnerError("bad_request", "prompt is required for this preset");

    const id = randomUUID().slice(0, 8);
    const info: SessionInfo = {
      id,
      name: req.name?.trim() || `${preset.id}-${id}`,
      preset: preset.id,
      command,
      cwd,
      mode: preset.mode,
      status: "running",
      pid: null,
      exitCode: null,
      createdAt: Date.now(),
      endedAt: null,
      bytes: 0,
      tags: req.tags ?? [],
      goal: req.goal?.trim() || null,
      policy: req.policy ?? this.opts.defaultPolicy,
      state: "starting",
      stateReason: "시작 중",
      lastOutputAt: null,
      lastLine: "",
      suggestion: null,
      cols: clampDim(req.cols, 100),
      rows: clampDim(req.rows, 30),
      ...detectAgent(command, preset.mode),
      signal: "output",
      claudeSessionId: null,
      promptLine: prompt ? prompt.split("\n")[0].trim().slice(0, 120) || null : null,
    };
    const session: Session = { info, proc: null, history: [], historyBytes: 0, prompt: prompt || null, crossReview: req.crossReview ?? null, handoff: req.handoff !== false, maxMinutes: typeof req.maxMinutes === "number" && req.maxMinutes > 0 ? Math.min(req.maxMinutes, 24 * 60) : null, budgetUsd: null, maxTokens: null, hook: null };
    this.sessions.set(id, session);

    const env = sessionEnv(process.env, id);
    if (localEnv) Object.assign(env, localEnv);
    // Hooks ride on a per-session settings file; the user's own settings are merged by Claude Code, not replaced.
    let spawnCommand = command;
    const hooks = this.opts.hooks;
    if (hooks && req.hooks !== false && canInjectHooks(command, preset.mode)) {
      try {
        const secret = randomBytes(24).toString("base64url");
        const settingsFile = writeHookSettings(hooks.dir, id, process.execPath, hooks.script);
        session.hook = { secret, settingsFile };
        registerExactSecret(secret);
        env.DEVHUB_HOOK_SECRET = secret;
        env.DEVHUB_HOOK_URL = hooks.url();
        spawnCommand = withHookSettings(command, settingsFile);
      } catch {
        /* no hooks for this session: its state is estimated from output instead */
        session.hook = null;
      }
    } else if (hooks && req.hooks !== false && canInjectCodexHooks(command, preset.mode, cwd, this.opts.cwdRoot)) {
      try {
        const secret = randomBytes(24).toString("base64url");
        const launcher = writeCodexHookLauncher(hooks.dir, id, process.execPath, hooks.script);
        session.hook = { secret, settingsFile: launcher };
        registerExactSecret(secret);
        env.DEVHUB_HOOK_SECRET = secret;
        env.DEVHUB_HOOK_URL = hooks.url();
        spawnCommand = withCodexHooks(command, launcher);
      } catch {
        session.hook = null;
      }
    }
    try {
      this.opts.beforeSpawn?.({ ...info });
    } catch {
      /* a snapshot failure must not block the session */
    }
    // A spending cap only a run-once Claude understands.
    const budget = typeof req.budgetUsd === "number" && Number.isFinite(req.budgetUsd) && req.budgetUsd > 0 ? Math.min(req.budgetUsd, 1000) : null;
    session.budgetUsd = budget;
    session.maxTokens = info.agent === "codex" && typeof req.maxTokens === "number" && Number.isFinite(req.maxTokens) && req.maxTokens >= 1000 ? Math.min(Math.round(req.maxTokens), 1_000_000_000) : null;
    if (budget && info.agent === "claude" && !info.interactive && !/--max-budget-usd/.test(spawnCommand)) spawnCommand = `${spawnCommand} --max-budget-usd ${budget}`;
    // Commands a person allowed for this session only (a one-off "프롬프트 1회" cannot run a shell otherwise).
    const allowed = info.agent === "claude" ? cleanAllowCommands(req.allowCommands) : [];
    const tools = allowed.map((c) => `"Bash(${c})"`);
    // DevHub's own tools (board, notes, team memory) for the AIs it starts, so they can leave notes mid-work.
    const mcpFile = info.agent === "claude" && !/--mcp-config\b/.test(spawnCommand) ? (this.opts.mcpConfigFor?.(info) ?? null) : null;
    if (mcpFile && !/["\r\n]/.test(mcpFile)) {
      spawnCommand = `${spawnCommand} --mcp-config "${mcpFile}"`;
      tools.push('"mcp__devhub"');
    }
    if (tools.length) spawnCommand = `${spawnCommand} --allowedTools ${tools.join(" ")}`;
    // A model chosen for the work (a cheap one for summaries, a strong one for risky code).
    // A local preset gets its model through the environment (names like "qwen3.5:9b" are not CLI-safe as --model here).
    const model = !preset.local && typeof req.model === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(req.model) ? req.model : null;
    if (model && info.agent === "claude" && !/--model\b/.test(spawnCommand)) spawnCommand = `${spawnCommand} --model ${model}`;
    else if (model && info.agent === "codex" && !/\s-m\s|--model\b/.test(spawnCommand)) spawnCommand = spawnCommand.replace(/^codex(\s+exec)?/, (m) => `${m} -m ${model}`);
    // How hard it thinks: kept when taking over deep work, lowered for small work.
    const effort = !preset.local && typeof req.effort === "string" && /^(low|medium|high|xhigh|max)$/.test(req.effort) ? req.effort : null;
    if (effort && info.agent === "claude" && !/--effort\b/.test(spawnCommand)) spawnCommand = `${spawnCommand} --effort ${effort}`;
    else if (effort && info.agent === "codex" && !/model_reasoning_effort/.test(spawnCommand)) spawnCommand = spawnCommand.replace(/^codex(\s+exec)?/, (m) => `${m} -c model_reasoning_effort=${effort === "max" ? "xhigh" : effort}`);
    // Taking over (takeover.ts): the same AI goes on with its own conversation; any AI can be handed a first message.
    if (info.interactive) {
      const resume = typeof req.resume === "string" && /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/.test(req.resume) ? req.resume : null;
      if (resume && info.agent === "claude" && !/(^|\s)(-c|-r|--continue|--resume)(\s|=|$)/.test(spawnCommand)) {
        const id = req.fork === true ? randomUUID() : resume;
        spawnCommand = `${spawnCommand} --resume ${resume}${req.fork === true ? ` --fork-session --session-id ${id}` : ""}`;
        info.claudeSessionId = id;
      } else if (resume && info.agent === "codex" && !/^codex\s+(resume|fork)\b/.test(spawnCommand)) {
        spawnCommand = spawnCommand.replace(/^codex\b/, `codex ${req.fork === true ? "fork" : "resume"} ${resume}`);
      }
      const first = firstMessageArg(req.initialMessage);
      if (first && (info.agent === "claude" || info.agent === "codex")) spawnCommand = `${spawnCommand} ${first}`;
      // Codex asks to update itself on start, with "Update now" chosen: nobody watches this terminal, and one
      // Enter there would reinstall a global npm package. The person updates when they choose (부탁함).
      if (info.agent === "codex" && !/check_for_update_on_startup/.test(spawnCommand)) spawnCommand = spawnCommand.replace(/^codex\b/, "codex -c check_for_update_on_startup=false");
    }
    // A session id of our own, so its transcript (tokens, cost) can be found when it ends.
    const ownId = withClaudeSessionId(spawnCommand, info.agent);
    if (ownId) {
      spawnCommand = ownId.command;
      info.claudeSessionId = ownId.id;
    }
    const { file, args, ptyArgs } = shellWrap(spawnCommand);

    try {
      if (preset.mode === "pty") {
        const p = pty.spawn(file, ptyArgs, {
          name: "xterm-256color",
          cols: info.cols,
          rows: info.rows,
          cwd,
          env,
          useConpty: isWindows,
        });
        session.proc = p;
        info.pid = p.pid;
        p.onData((d) => this.push(session, d));
        p.onExit(({ exitCode }) => this.finish(session, exitCode));
      } else {
        const c = spawnChild(file, args, {
          cwd,
          env,
          windowsHide: true,
          windowsVerbatimArguments: isWindows,
          stdio: ["pipe", "pipe", "pipe"],
        });
        session.proc = c;
        info.pid = c.pid ?? null;
        c.stdout?.setEncoding("utf8");
        c.stderr?.setEncoding("utf8");
        const crlf = (d: string) => d.replace(/\r?\n/g, "\r\n");
        c.stdout?.on("data", (d: string) => this.push(session, crlf(d)));
        c.stderr?.on("data", (d: string) => this.push(session, crlf(d)));
        c.on("error", (e) => {
          this.push(session, `\r\n[runner] spawn error: ${e.message}\r\n`);
          this.finish(session, null, "error");
        });
        c.on("close", (code) => this.finish(session, code));
        if (preset.acceptsPrompt) {
          const firstLine = prompt.split("\n")[0].slice(0, 120);
          const more = prompt.includes("\n") || prompt.length > 120 ? " …" : "";
          this.push(session, `[runner] > ${firstLine}${more}\r\n`);
          let sent = prompt;
          try {
            sent = this.opts.wrapPrompt?.({ ...info }, prompt, req) ?? prompt;
          } catch {
            /* send the instruction as written */
          }
          feed(c.stdin, sent);
        } else {
          feed(c.stdin);
        }
      }
    } catch (e) {
      info.status = "error";
      info.endedAt = Date.now();
      this.push(session, `\r\n[runner] ${(e as Error).message}\r\n`);
      throw e;
    }
    this.emit("created", { ...info });
    this.emit("updated", { ...info });
    return { ...info };
  }

  write(id: string, data: string): void {
    const s = this.sessions.get(id);
    if (!s || s.info.status !== "running" || !s.proc) return;
    const proc = s.proc;
    if (isPty(proc)) {
      // Codex reads text and Enter arriving in one burst as a paste and leaves the line unsent:
      // send the text, then Enter a moment later.
      const pieces = s.info.agent === "codex" && s.info.interactive ? codexPieces(data) : [data];
      if (s.typing) s.typing.push(...pieces);
      else {
        proc.write(pieces[0]);
        if (pieces.length > 1) {
          s.typing = pieces.slice(1);
          const next = () => {
            const piece = s.typing?.shift();
            if (piece === undefined || s.info.status !== "running") {
              s.typing = undefined;
              return;
            }
            proc.write(piece);
            setTimeout(next, CODEX_ENTER_DELAY_MS);
          };
          setTimeout(next, CODEX_ENTER_DELAY_MS);
        }
      }
    } else proc.stdin?.write(data);
    this.emit("input", id, data);
  }

  resize(id: string, cols: number, rows: number): void {
    const s = this.sessions.get(id);
    if (!s || !s.proc || !isPty(s.proc) || s.info.status !== "running") return;
    if (cols > 0 && rows > 0 && cols < 1000 && rows < 1000) {
      try {
        s.proc.resize(cols, rows);
      } catch {
        /* the pty exited between the status check and the resize */
        return;
      }
      if (s.info.cols !== cols || s.info.rows !== rows) {
        s.info.cols = cols;
        s.info.rows = rows;
        this.emit("updated", { ...s.info });
      }
    }
  }

  kill(id: string): void {
    const s = this.sessions.get(id);
    if (!s || !s.proc || s.info.status !== "running") return;
    s.info.status = "killed";
    const pid = s.info.pid;
    if (isWindows && pid) {
      spawnChild("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true }).on("close", () => {
        if (!s.info.endedAt) this.finish(s, null, "killed");
      });
    } else if (isPty(s.proc)) {
      s.proc.kill();
    } else {
      s.proc.kill("SIGTERM");
    }
  }

  remove(id: string): void {
    const s = this.sessions.get(id);
    if (!s) return;
    if (s.info.status === "running") this.kill(id);
    this.sessions.delete(id);
    this.emit("removed", id);
  }

  killAll(): void {
    for (const id of this.sessions.keys()) this.kill(id);
  }

  /** Partial update of supervisor-owned fields; broadcasts "updated". */
  patch(
    id: string,
    partial: Partial<Pick<SessionInfo, "goal" | "policy" | "state" | "stateReason" | "suggestion" | "name" | "tags" | "signal" | "claudeSessionId">>,
  ): SessionInfo | undefined {
    const s = this.sessions.get(id);
    if (!s) return undefined;
    Object.assign(s.info, partial);
    this.emit("updated", { ...s.info });
    return { ...s.info };
  }

  /** Last `n` non-empty ANSI-stripped lines of a session's output. */
  /** Cross-verification requested at creation, if any. */
  crossReviewOf(id: string): CreateSessionRequest["crossReview"] | null {
    return this.sessions.get(id)?.crossReview ?? null;
  }

  budgetOf(id: string): number | null {
    return this.sessions.get(id)?.budgetUsd ?? null;
  }

  maxTokensOf(id: string): number | null {
    return this.sessions.get(id)?.maxTokens ?? null;
  }

  maxMinutesOf(id: string): number | null {
    return this.sessions.get(id)?.maxMinutes ?? null;
  }

  handoffOf(id: string): boolean {
    return this.sessions.get(id)?.handoff ?? false;
  }

  promptOf(id: string): string | null {
    return this.sessions.get(id)?.prompt ?? null;
  }

  /** The secret this session's hook script presents, or null when no hooks were attached. */
  hookSecretOf(id: string): string | null {
    return this.sessions.get(id)?.hook?.secret ?? null;
  }

  tail(id: string, n: number): string[] {
    return tailLines(this.history(id), n);
  }

  private push(s: Session, data: string): void {
    s.info.bytes += Buffer.byteLength(data);
    s.info.lastOutputAt = Date.now();
    const lines = tailLines(data, 1);
    if (lines.length) s.info.lastLine = lines[0].slice(0, 200);
    s.history.push(data);
    s.historyBytes += data.length;
    while (s.historyBytes > this.opts.historyBytes && s.history.length > 1) {
      const dropped = s.history.shift() as string;
      s.historyBytes -= dropped.length;
    }
    this.emit("output", s.info.id, data);
  }

  private finish(s: Session, exitCode: number | null, status?: SessionStatus): void {
    if (s.info.endedAt) return;
    s.info.exitCode = exitCode;
    s.info.status = status ?? (s.info.status === "killed" ? "killed" : "exited");
    s.info.endedAt = Date.now();
    if (s.hook) {
      // A hook that arrives after the process ended is refused; its settings file is no longer needed.
      unregisterExactSecret(s.hook.secret);
      fs.rm(s.hook.settingsFile, { force: true }, () => {});
      s.hook = null;
    }
    const code = exitCode !== null ? ` (code ${exitCode})` : "";
    this.push(s, `\r\n[runner] process ${s.info.status}${code}\r\n`);
    this.emit("exit", s.info.id, exitCode, s.info.status);
    this.emit("updated", { ...s.info });
  }
}

/**
 * Append `--session-id <uuid>` to a plain Claude command that does not pick its own session
 * (resume, continue, an id already given) and is not a shell pipeline.
 */
/**
 * A first message for an interactive Claude or Codex, as one quoted command-line argument (both take a
 * prompt after their options). Kept to one line without characters a shell would read: double quotes,
 * % (cmd.exe expands it even inside quotes), ! and backticks are dropped. Long text belongs in a file
 * the message points to.
 */
export function firstMessageArg(text: unknown): string | null {
  if (typeof text !== "string") return null;
  // a backslash before the closing quote would escape it: paths go with forward slashes
  const clean = text.replace(/[\r\n\t]+/g, " ").replace(/\\/g, "/").replace(/["%!`$]/g, "").replace(/\s{2,}/g, " ").trim().slice(0, 600);
  return clean ? `"${clean}"` : null;
}

export function withClaudeSessionId(command: string, agent: string | null | undefined): { command: string; id: string } | null {
  if (agent !== "claude") return null;
  if (/(^|\s)(-c|-r|--continue|--resume|--session-id|--fork-session)(\s|=|$)/.test(command)) return null;
  if (/[&|;<>`\n]|\$\(/.test(command)) return null;
  const id = randomUUID();
  return { command: `${command} --session-id ${id}`, id };
}

export const CODEX_ENTER_DELAY_MS = 150;

/**
 * What to type into Codex, piece by piece. A "?" that arrives in one burst with other text is taken for its
 * "show shortcuts" key and vanishes from the message, so each one goes as a key of its own, after the text
 * before it is in the line; so does the final Enter. Keys and escape sequences pass as they are.
 */
export function codexPieces(data: string): string[] {
  const end = splitTrailingEnter(data);
  const text = end ? end.text : data;
  if (text.length < 2 || text.includes("\u001b")) return end ? [text, "\r"] : [data];
  // At the very start the line is still empty, and even a lone "?" is the shortcut.
  const parts = (text.startsWith("?") ? ` ${text}` : text).split(/(\?)/).filter(Boolean);
  return end ? [...parts, "\r"] : parts;
}

/** "text\r" → { text }; a lone key, or input without a final Enter, is sent as it is. */
export function splitTrailingEnter(data: string): { text: string } | null {
  const m = data.match(/^([\s\S]*[^\r\n])\r\n?$/);
  if (!m || m[1].length < 2) return null;
  return { text: m[1] };
}
