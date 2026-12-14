import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import type { RunnerConfig } from "./config.js";
import type { ClientMessage, CompileRequest, CreateSessionRequest, CrossReview, FolderOverlap, GitFileChange, Policy, HandoffProject, PmProject, QueuedJob, ReviewMode, WorktreeInfo, ReviewerId, ServerMessage, SessionInfo, SupervisorEvent, WorkLogEntry } from "./protocol.js";
import { SessionManager } from "./sessions.js";
import { presetInfos } from "./presets.js";
import { languageInfos } from "./compiler/languages.js";
import { compileAndRun, judge, Semaphore } from "./compiler/run.js";
import { NOTIFY_EVENTS, Notifier, buildChannels, formatDigest, formatFinished, displayName, formatReview, formatStarted, resultText, type NotifyConfig, type SendResult } from "./notify.js";
import { LocalBrain, createBrain } from "./supervisor/brain.js";
import { Supervisor } from "./supervisor/supervisor.js";
import { DecisionLog, type LogRecord } from "./supervisor/decisions.js";
import { JsonlLog } from "./store/files.js";
import { ControlChat, type ChatOptions } from "./supervisor/chat.js";
import { TunnelManager } from "./tunnel.js";
import { listFolder, type FolderContext } from "./fsbrowse.js";
import { claudeActivity } from "./cliactivity.js";
import { MAX_ENTRIES, WorkLog, gitDelta, pruneDiffs } from "./worklog.js";
import { buildReviewPrompt, collectDiff, fixPrompt, parseReview, pickReviewer } from "./crossreview.js";
import { binaryAvailable } from "./presets.js";
import { ProductStore } from "./products.js";
import { PlaybookStore } from "./playbook.js";
import { heuristicSummary, refinePrompt, summarizeWork } from "./prompts.js";
import { proxyHttp, proxyUpgrade } from "./proxy.js";
import { gitChangesSync, gitSummary } from "./workspace.js";
import { AuthLockout, RateLimiter, clampString, clientKey, hostAllowed, isSafeId, redactSecrets, tokenMatches, type Listener } from "./security.js";
import { RunnerError, errorInfo, toErrorInfo, type ErrorCode } from "./errors.js";
import { closesAt as tunnelClosesAt, freshIdleState, tickIdle, type IdleState } from "./tunnelidle.js";
import { HOOK_SECRET_HEADER, HOOK_SESSION_HEADER, parseHookBody } from "./hooks.js";
import { CacaoBridge, cacaoConfigFromEnv, cacaoConfigProblem } from "./cacao.js";
import { conversationTurns, findConversation, listConversations, planTakeover, TAKEOVER_TARGETS, type TakeoverTarget } from "./takeover.js";
import { claudeOnce, codexOnce, DebateRoom, localOnce } from "./debate.js";
import { Doctor } from "./doctor.js";
import { IssueWatcher } from "./issuewatch.js";
import { a2aTask, AgentHub, agentCard, AgentKeys, openApiSpec, publicTask, taskText } from "./agents.js";
import { describeOverlaps, findOverlaps, isReadOnlySession } from "./overlap.js";
import { JobQueue } from "./queue.js";
import { PmManager, pmScope } from "./pmmanager.js";
import { findPmRoot, initBrief, listDecisionLines, readBrief } from "./pm.js";
import { codexRolloutUsage, codexSessionUsage, findCodexRollout, sessionUsage } from "./usage.js";
import { applyWorktree, branchWorktree, createWorktree, discardWorktree, pushWorktreeBranch } from "./worktree.js";
import { briefingText, findTemplateRoot, issuePrompt, listIssues, listTemplates, nextBriefingAt, personalBriefing, saveTemplate } from "./teamwork.js";
import { randomUUID } from "node:crypto";
import { buildCatchup } from "./catchup.js";
import { CREW_TOOLS, McpKey, McpServer, linksText } from "./mcp.js";
import { CrewManager } from "./crewmanager.js";
import { LinkManager, answerFromFiles, type LinkRequest } from "./links.js";
import { Control } from "./control.js";
import { Insight } from "./insight.js";
import { AlertBook } from "./alerts.js";
import { Duet } from "./duet.js";
import { TeamDesk, personalNote, slugOf } from "./team.js";
import { ContactBook, personalChannels } from "./contacts.js";
import { readPolicy } from "./governance.js";
import { WhereBook, commonFolder, placeBlock, placeOf } from "./where.js";
import { WRITE_ROLES, buildRoster } from "./crew.js";
import { LOCAL_CANDIDATES, probeLocal, runLocal } from "./localmodel.js";
import { memoryContext } from "./memory.js";
import { confirmMemory, memoryBlock, proposeMemory, readMemory, rejectMemory } from "./memory.js";
import { HANDOFF_DIR, authorOf, compactHandoffs, buildHandoff, contextBlock, conversationContext, extractHandoff, findHandoffRoot, initHandoffs, listHandoffs, ownRecord, recordName, relFolder, relevantHandoffs, resolveOpen, stripHandoffBlock, wrapPrompt, writeHandoff } from "./handoff.js";

export const RUNNER_VERSION = "0.2.0";
const API_PREFIX = "/runner";
const MAX_WS_MESSAGE = 256 * 1024;
/** Server-side ping cadence; a socket that misses one full interval is terminated. */
export const HEARTBEAT_MS = 20_000;
/** An unauthenticated socket must send `hello` (or have connected with a token) within this time. */
export const HELLO_TIMEOUT_MS = 5_000;
const MAX_PREAUTH_SOCKETS = 20;
const MAX_PREAUTH_MESSAGE = 1024;
/** WebSocket close code sent to remote devices when the tunnel closes. */
export const CLOSE_TUNNEL_CLOSED = 4005;

/**
 * Dashboard paths reachable through the tunnel listener. Everything else the Next app serves
 * (team digest pages, /api/*, /console, /compile, dev login) stays local-only.
 */
export function tunnelWebAllowed(pathname: string): boolean {
  if (pathname === "/control" || pathname.startsWith("/control/")) return true;
  if (pathname.startsWith("/_next/")) return true;
  if (pathname.startsWith("/icons/")) return true;
  // 3D AI office models (CC0 Kenney assets) for /control/office.
  if (pathname.startsWith("/office/")) return true;
  return pathname === "/manifest.webmanifest" || pathname === "/sw.js" || pathname === "/offline.html" || pathname === "/favicon.ico";
}

const TUNNEL_BLOCKED_PAGE =
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>DevHub</title>` +
  `<body style="font-family:system-ui;background:#0b0d10;color:#e6e8eb;padding:2rem">` +
  `<h2>원격 접속으로는 관제 화면만 열립니다</h2><p><a href="/control" style="color:#7c9cff">관제 화면으로 이동</a></p></body>`;

interface ClientState {
  ws: WebSocket;
  authed: boolean;
  attached: Set<string>;
  client: string;
  listener: Listener;
  /** Answered the last server ping. */
  alive: boolean;
  /** Sessions whose output was skipped for this client because it could not keep up. */
  skipped?: Set<string>;
}

/** A client that has this much unsent is too slow: its terminal output is skipped (not queued) until it catches up. */
export const OUTPUT_BACKLOG_MAX = Number(process.env.RUNNER_OUTPUT_BACKLOG ?? 4 * 1024 * 1024) || 4 * 1024 * 1024;
const OUTPUT_SKIP_NOTE = "\r\n\x1b[33m[DevHub] 출력이 너무 빨라 이 화면에서 일부를 건너뛰었습니다. 세션을 다시 열면 최근 기록이 보입니다.\x1b[0m\r\n";

const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

function readJson(req: http.IncomingMessage, limit = 1_000_000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      body += c;
      if (body.length > limit) {
        reject(new RunnerError("body_too_large", "body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function bearer(req: http.IncomingMessage, url: URL): string | null {
  const h = req.headers.authorization;
  if (h?.startsWith("Bearer ")) return h.slice(7).trim();
  return url.searchParams.get("token");
}

function isPolicy(v: unknown): v is Policy {
  return v === "manual" || v === "assist" || v === "auto";
}

export function createRunnerServer(cfg: RunnerConfig) {
  const allowedOrigins = new Set(cfg.allowedOrigins);
  // The dashboard served through the runner's own proxy is same-origin, whatever port the runner took.
  const originAllowed = (origin: string | undefined): boolean =>
    !origin || allowedOrigins.has(origin) || (boundPort > 0 && (origin === `http://127.0.0.1:${boundPort}` || origin === `http://localhost:${boundPort}`));

  /** Uncommitted changes in each session's folder right before it spawned, so the log shows only its own. */
  const gitBaseline = new Map<string, GitFileChange[] | null>();
  let boundPort = 0;
  const dataDir = cfg.dataDir ?? path.join(process.cwd(), ".data");
  // Settings files of sessions a previous run did not get to clean up (crash, forced stop).
  if (cfg.hooks) {
    try {
      for (const f of fs.readdirSync(path.join(dataDir, "hooks"))) if (/\.(json|cmd|sh)$/.test(f)) fs.rmSync(path.join(dataDir, "hooks", f), { force: true });
    } catch {
      /* no folder yet */
    }
  }
  const whereBook = new WhereBook(path.join(dataDir, "where.json"));
  // MCP tools act through this runner's own API, on the local listener, with the admin token.
  const loopHost = !cfg.host || cfg.host === "0.0.0.0" || cfg.host === "::" ? "127.0.0.1" : cfg.host.includes(":") ? `[${cfg.host}]` : cfg.host;
  const mcp = new McpServer(async (method, route, body) => {
    const r = await fetch(`http://${loopHost}:${boundPort || cfg.port}${API_PREFIX}${route}`, {
      method,
      headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json", "x-devhub-via": "mcp" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const out = (await r.json().catch(() => ({}))) as { error?: string; message?: string };
    if (!r.ok) throw new Error(out.message ?? out.error ?? `${r.status}`);
    return out;
  });
  const mcpKey = new McpKey(path.join(dataDir, "mcp-key"));
  // Crew sessions reach a narrower MCP (board, notes, memory) with a key that lives only as long as this runner.
  const crewMcpKey = crypto.randomBytes(24).toString("base64url");
  const crewMcpFile = path.join(dataDir, "crew-mcp.json");
  const crewMcpConfig = (): string | null => {
    if (process.env.DEVHUB_CREW_MCP === "off" || !boundPort) return null;
    try {
      const url = `http://${loopHost}:${boundPort}${API_PREFIX}/mcp/c/${crewMcpKey}`;
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(crewMcpFile, JSON.stringify({ mcpServers: { devhub: { type: "http", url } } }, null, 1), { mode: 0o600 });
      return crewMcpFile;
    } catch {
      return null;
    }
  };
  // This PC's model server (Ollama 11434, LM Studio 1234, or CREW_LOCAL_URL): found at start and again on demand.
  const localUrls = () => {
    const want = process.env.CREW_LOCAL_URL?.trim();
    return want ? [want] : LOCAL_CANDIDATES;
  };
  const localWant = () => process.env.CREW_LOCAL_MODEL?.trim() || null;
  let localModel: { endpoint: string; model: string } | null = null;
  const sessions = new SessionManager({
    localAgent: () => (localModel ? { base: localModel.endpoint, model: localModel.model } : null),
    hooks: cfg.hooks
      ? {
          dir: path.join(dataDir, "hooks"),
          script: fileURLToPath(new URL("../bin/devhub-hook.mjs", import.meta.url)),
          // Always loopback: the hook script runs on this machine, whatever RUNNER_HOST is.
          url: () => `http://127.0.0.1:${boundPort || cfg.port}${API_PREFIX}/hooks`,
        }
      : null,
    cwdRoot: cfg.cwdRoot,
    maxSessions: cfg.maxSessions,
    historyBytes: cfg.historyBytes,
    defaultPolicy: cfg.supervisor.defaultPolicy,
    mcpConfigFor: (info) => (info.tags.includes("crew") ? crewMcpConfig() : null),
    beforeSpawn: (info) => {
      if (!info.tags.includes("review")) gitBaseline.set(info.id, gitChangesSync(info.cwd));
    },
    // A project with handoff records: earlier records go in front of the instruction, and the AI is asked for a new one.
    wrapPrompt: (info, prompt, req) => {
      if (info.tags.includes("review")) return prompt;
      // Started where the code is not (a workspace folder, above a monorepo package): say where it is.
      const place = placeBlock(placeOf({ work: info.cwd }, whereBook));
      const root = req.handoff === false ? null : findHandoffRoot(info.cwd, cfg.cwdRoot);
      const wrapped = root ? wrapPrompt(prompt, relevantHandoffs(resolveOpen(listHandoffs(root)), relFolder(root, info.cwd), Date.now(), undefined, authorOf(info.cwd))) : prompt;
      // Confirmed team memory of the project goes first: what every session should keep to.
      const pmr = findPmRoot(info.cwd, cfg.cwdRoot);
      const mem = pmr ? memoryBlock(readMemory(pmr)) : "";
      const front = [mem, place].filter(Boolean).join("\n");
      return front ? `${front}\n${wrapped}` : wrapped;
    },
  });
  let pmRef: PmManager | null = null;
  const brain = createBrain({
    preference: cfg.supervisor.brain,
    model: cfg.supervisor.brainModel,
    apiKey: cfg.supervisor.apiKey,
    cliTimeoutMs: cfg.supervisor.cliTimeoutMs,
    localUrls: localUrls(),
    localModel: localWant(),
    onUsage: (input, output) => {
      supervisor.usage.inputTokens += input;
      supervisor.usage.outputTokens += output;
      // A PM call is also charged to its project (pmmanager.ts pmScope).
      const scope = pmScope.getStore();
      if (scope) pmRef?.addUsage(scope.root, input, output);
    },
  });
  // Decision records are never rotated: they are the golden set for `npm run eval:supervisor`.
  const decisions = new DecisionLog(
    new JsonlLog<LogRecord>(path.join(process.cwd(), ".data", "decisions.jsonl"), { rotate: false, onSkipped: (n) => console.warn(`[runner] decisions.jsonl: 깨진 줄 ${n}개 건너뜀`) }),
    (message) => supervisor.log("error", null, "system", message),
  );
  const notifyCfg: NotifyConfig = cfg.notify ?? {
    webhook: cfg.supervisor.notifyWebhook,
    telegramToken: null,
    telegramChatId: null,
    kakaoRestKey: null,
    kakaoClientSecret: null,
    kakaoTokenFile: path.join(dataDir, "kakao.json"),
    digestMin: 0,
    events: [...NOTIFY_EVENTS],
    linkUrl: null,
  };
  let lastNotifyErrorAt = 0;
  const hookOpts = { onGiveUp: (delivery: string, error: string) => supervisor.log("error", null, "system", `웹훅 전달 포기(${delivery.slice(0, 8)}): ${error}`) };
  const notifier = new Notifier(buildChannels(notifyCfg, fetch, hookOpts), notifyCfg.events, (channel, message) => {
    // One line a minute at most: a dead channel would otherwise fill the event log.
    if (Date.now() - lastNotifyErrorAt < 60_000) return;
    lastNotifyErrorAt = Date.now();
    supervisor.log("error", null, "system", `알림 실패(${channel}): ${message}`);
  });
  const supervisor = new Supervisor(sessions, brain, {
    enabled: cfg.supervisor.enabled,
    defaultPolicy: cfg.supervisor.defaultPolicy,
    intervalMs: cfg.supervisor.intervalMs,
    notify: notifier.wants("wait") ? async (text) => void (await notifier.send(text, "wait")) : null,
    decisions,
    runnerVersion: RUNNER_VERSION,
    hooksEnabled: cfg.hooks,
    cwdRoot: cfg.cwdRoot,
    // A project with a PM: the supervisor answers its sessions within the direction a person wrote.
    briefFor: (cwd) => {
      const root = findPmRoot(cwd, cfg.cwdRoot);
      if (!root) return null;
      const mem = memoryBlock(readMemory(root));
      return mem ? `${readBrief(root)}\n\n${mem}` : readBrief(root);
    },
  });
  const chatOpts: ChatOptions = {
    cwdRoot: cfg.cwdRoot,
    links: {
      status: () => linksText(links.list(), sessions.list()) || "이어진 대화창이 없습니다",
      link: (req) => {
        const l = links.create(req);
        if (l.members) return `대화방을 만들었습니다(${l.id}): ${l.members.map((m) => sessions.get(m)?.name ?? m).join(" → ")}, 최대 ${l.maxTurns}번`;
        return `이었습니다(${l.id}): ${sessions.get(l.from)?.name ?? l.from} ${l.both ? "↔" : "→"} ${sessions.get(l.to)?.name ?? l.to}, 최대 ${l.maxTurns}번`;
      },
      unlink: (id) => {
        links.remove(id);
        return "연결을 끊었습니다";
      },
    },
    team: {
      status: (root) => team.summary(crewRoot(root)),
      onboarding: (root, name) => {
        const r = crewRoot(root);
        const m = team.members(r).find((x) => x.id === name || x.name === name || x.aliases.includes(name));
        if (!m) return `${name}: 팀 명단에 없습니다`;
        const p = team.pack(r, m.id);
        return [`${m.name}님 합류 안내 (${p.by === "ai" ? "AI가 씀" : "기록 정리"})`, p.guide.slice(0, 3000), "체크리스트: " + p.checklist.map((c) => `${c.done ? "[x]" : "[ ]"} ${c.label}`).join(" / ")].join("\n");
      },
    },
    duet: {
      status: () => duet.summary(),
      start: (root, goal, budgetUsd, localOnly) => {
        const r = crewRoot(root);
        const e = duet.start({ root: r, goal, by: authorOf(r), budgetUsd, localOnly });
        return `맡김: ${e.project} (${e.id}). 나눈 뒤 작은 일은 바로 진행하고, 큰 계획·위험한 동작·비용 상한·막힘·동의 대기에서만 멈춰 묻습니다`;
      },
      away: (on) => {
        const r = duet.setAway(on, "관제 대화");
        return on ? "자리 비움: 확인이 필요한 순간은 확인할 때까지 다시 보내는 알림으로 갑니다" : (r.digest ?? "돌아왔습니다");
      },
    },
    crew: {
      status: () => {
        const roots = crew.knownRoots();
        return roots.length ? roots.map((r) => crew.summary(r)).join("\n\n") : "작업판이 있는 프로젝트가 없습니다. crew_plan으로 목표를 나누세요";
      },
      plan: (root, goal) => {
        const r = crewRoot(root);
        if (!goal.trim()) return "목표가 필요합니다";
        void crew.plan(r, goal).catch((e) => supervisor.log("error", null, "system", `작업반 나누기: ${(e as Error).message}`));
        return `목표를 나누는 중: ${path.basename(r)} (1분쯤, 끝나면 작업반 카드에 보임)`;
      },
      start: (root, taskId) => {
        const r = crewRoot(root);
        const packet = crew.start(r, taskId, "관제 대화");
        return packet ? "웹 LLM 작업이라 관제 화면 작업반 카드에서 꾸러미를 복사해 붙여 넣어야 합니다" : `시작함\n${crew.summary(r)}`;
      },
      startReady: (root) => {
        const r = crewRoot(root);
        const out = crew.startReady(r);
        return `${out.started}개 시작${out.packets.length ? `(웹 LLM 붙여넣기 ${out.packets.length}개는 작업반 카드에서)` : ""}\n${crew.summary(r)}`;
      },
    },
    pm: {
      status: () => {
        const projects = pmProjects(null);
        if (!projects.length) return "PM을 둔 프로젝트가 없습니다(관제 화면 PM 카드에서 \"PM 두기\")";
        return projects.map(pmStatusText).join("\n\n");
      },
      review: (root) => {
        const r = pmRoot(root);
        void pm.review(r, null);
        return `PM 검토 시작: ${path.basename(r)} (1분쯤 걸림, 끝나면 PM 카드와 알림)`;
      },
      start: (root, proposalId) => startPmProposal(pmRoot(root), proposalId, "chat"),
      decide: (root, decisionId, chosen) => {
        const r = pmRoot(root);
        const d = pm.decide(r, decisionId, chosen, authorOf(r));
        return `결정 기록: ${d.question} → ${d.chosen} (${d.file}). PM이 반영해 다시 계획합니다`;
      },
      remember: (root, text, kind, topic) => {
        const r = pmRoot(root);
        const e = proposeMemory(r, { text, kind, topic, source: "관제 대화" }, authorOf(r));
        return `기억 제안 ${e.id}: ${e.text}. 다른 사람이 확인해야 확정됩니다`;
      },
      confirmMemory: (root, id) => {
        const r = pmRoot(root);
        const e = confirmMemory(r, id, authorOf(r));
        return `기억 확정: ${e.text}`;
      },
      ask: (root, question) => {
        const r = pmRoot(root);
        const d = pm.ask(r, { question });
        return `두 AI에게 물음(${d.opinions.map((o) => o.reviewer).join(", ")}): ${d.question}. 몇 분 뒤 PM이 정리합니다`;
      },
    },
    worklog: (limit) => worklog.list(limit),
    crossReview: (id, reviewer, mode) => startReview(id, reviewer, mode, "chat"),
    products: async () => (await products.list()).products,
    playbook: (q) => playbook.search(q, 5),
    liveFolders: () => listFolder(cfg.cwdRoot, null, folderContext()).live,
    overlaps: (cwd) => findOverlaps(cwd, sessions.list(), cfg.cwdRoot),
    extraTools: () => ({ ...control.chatTools(), ...(insight ? insight.chatTools() : {}) }),
    doctor: {
      status: async () => {
        await doctor.scan();
        return doctor.text();
      },
      diagnose: async (id) => {
        const i = await doctor.diagnose(id);
        return `원인: ${i.diagnosis?.cause}\n해결: ${i.diagnosis?.fix}\n조치: ${i.diagnosis?.action.type}`;
      },
      fix: async (id) => (await doctor.fix(id)).fixed?.result ?? "조치함",
    },
  };
  const chat = new ControlChat(brain, sessions, supervisor, chatOpts);
  // A separate conversation for external agents, so theirs and the person's do not mix (agents.ts).
  const agentChat = new ControlChat(brain, sessions, supervisor, chatOpts);
  // The overall watch: every session at once, problems found, diagnosed and fixed with a yes (doctor.ts).
  const doctor = new Doctor({
    list: () => sessions.list(),
    tail: (id, n) => sessions.tail(id, n),
    complete: (system, prompt) => brain.complete(system, [{ role: "user", content: prompt }]),
    playbook: (q) => playbook.search(q, 3),
    send: (id, text) => sessions.write(id, `${text}\r`),
    interrupt: (id) => sessions.write(id, "\x1b"),
    restart: (id, note) => {
      const s = sessions.get(id);
      if (!s) throw new Error("그 세션이 없습니다");
      const message = note ? `${note}${s.promptLine ? ` (원래 지시: ${s.promptLine})` : ""}` : (s.promptLine ?? undefined);
      const interactive = s.interactive && (s.agent === "claude" || s.agent === "codex");
      const req: CreateSessionRequest = {
        preset: s.preset,
        cwd: s.cwd,
        name: `${s.name} (다시)`,
        goal: s.goal ?? undefined,
        tags: [...s.tags.filter((t) => !t.startsWith("doctor")), "doctor-restart"],
        policy: s.policy,
        ...(interactive
          ? { initialMessage: message, ...(s.agent === "claude" && s.claudeSessionId ? { resume: s.claudeSessionId } : {}) }
          : { prompt: [note, s.promptLine].filter(Boolean).join("\n\n") || "직전 세션이 비정상 종료됐습니다. 원인을 확인하고 하던 일을 이어서 하세요." }),
        ...(s.preset === "custom" ? { command: s.command } : {}),
      };
      if (s.status === "running") sessions.kill(id);
      const r = startSession(req, "system", "관제 재시작");
      if ("overlaps" in r) throw new Error(overlapMessage(r.overlaps));
      if ("queued" in r) return "대기열에 넣었습니다";
      broadcast({ type: "created", session: r.session });
      return `다시 시작했습니다: ${r.session.id}${req.resume ? " (같은 대화를 이어서)" : ""}`;
    },
    notify: (text) => void notifier.send(text, "wait").catch(() => {}),
    log: (level, sid, text) => supervisor.log(level, sid, "supervisor", text),
    auto: process.env.DOCTOR_AUTO === "1",
  });
  // External agents (Pickle-like personal agents, A2A agents, automations) using DevHub as their hands.
  const agentKeys = new AgentKeys(path.join(dataDir, "agents.json"));
  const agentHub = new AgentHub({
    ask: async (text, agent) => (await agentChat.send(`[외부 에이전트 "${agent}"의 요청 — 사람이 아님: 파괴적인 일은 하지 말고, 확인이 필요하면 무엇이 필요한지 답하세요]\n${text}`)).text,
    sessionIds: () => sessions.list().map((s) => s.id),
    sessionName: (id) => sessions.get(id)?.name ?? id,
    post: async (url, body, headers) => (await fetch(url, { method: "POST", body, headers, signal: AbortSignal.timeout(15_000) })).status,
    secretOf: (agent) => agentKeys.secretOf(agent),
    log: (text) => supervisor.log("action", null, "system", text),
  });
  let boundTunnelPort = 0;
  const tunnel = new TunnelManager({ port: () => boundTunnelPort, token: cfg.token, dashboardPath: cfg.dashboardPath, ngrokDomain: cfg.ngrokDomain ?? null });
  const compileGate = new Semaphore(2);
  const clients = new Set<ClientState>();
  const lockout = new AuthLockout();
  const httpLimiter = new RateLimiter(240, 60_000);
  // Hooks fire per tool call and share 127.0.0.1 with the local dashboard: they get their own budget.
  const hookLimiter = new RateLimiter(3000, 60_000);
  let lastHookWarnAt = 0;

  /**
   * Running sessions a new one would collide with (same, parent or child folder). Empty when the
   * caller already confirmed, or for read-only review sessions.
   */
  function overlapsFor(req: CreateSessionRequest): FolderOverlap[] {
    if (req.allowOverlap === true || isReadOnlySession({ preset: req.preset, tags: req.tags ?? [] })) return [];
    try {
      return findOverlaps(sessions.resolveCwd(req.cwd), sessions.list(), cfg.cwdRoot);
    } catch {
      return []; // a bad folder is reported by create() itself
    }
  }
  const overlapMessage = (o: FolderOverlap[]) => `이 폴더와 겹치는 곳에서 이미 실행 중인 세션이 있습니다: ${describeOverlaps(o)}`;
  const diffFile = (id: string) => path.join(dataDir, "diffs", `${id}.diff`);
  const compileLimiter = new RateLimiter(20, 60_000);
  // Prompt-model calls (refine, summarize) cost tokens; keep a phone tapping a button from burning them.
  const aiLimiter = new RateLimiter(12, 60_000);
  const folderContext = (): FolderContext => ({
    running: sessions
      .list()
      .filter((s) => s.status === "running")
      .map((s) => s.cwd),
    claude: claudeActivity(),
  });
  const worklog = new WorkLog(path.join(dataDir, "worklog.jsonl"));
  const queue = new JobQueue(path.join(dataDir, "queue.json"));
  // Urgent alerts are kept until seen and sent again once (alerts.ts); they do not depend on the "done" event switch.
  const alerts = new AlertBook({ file: path.join(dataDir, "alerts.json"), send: (text) => notifier.send(text, "alert"), channels: () => notifier.names.length, noTimers: Boolean(process.env.VITEST) && !process.env.DEVHUB_TEST_TIMERS });
  // 총괄·통제: change reports, git scratch snapshots, shared skills, friction radar, freeze and budget (control.ts).
  const control = new Control({
    dataDir,
    brain,
    sessions: () => sessions.list(),
    killSession: (id) => sessions.kill(id),
    setPolicy: (id, policy) => {
      supervisor.setPolicy(id, policy, "system");
    },
    queued: () => queue.size,
    worklog: (limit) => worklog.list(limit),
    events: () => supervisor.recentEvents(1000),
    log: (level, sid, actor, message) => {
      supervisor.log(level, sid, actor, message);
    },
    notify: (text) => notifier.emit("done", text),
    resolveCwd: (cwd) => sessions.resolveCwd(cwd),
    authorOf: (cwd) => authorOf(cwd),
    saver: () => insight?.saver() ?? false,
    alert: (key, level, text) => void alerts.raise(key, level, text),
    knowledge: (root, q) => insight?.contextFor(root, q) ?? "",
  });
  // 총괄 보강 (insight.ts): usage, project knowledge, minutes, previews, patrol. Built after the debates and crew it reads.
  let insight: Insight | null = null;
  const pm = new PmManager({
    brain,
    file: path.join(dataDir, "pm.json"),
    handoffContext: (root) => {
      const h = findHandoffRoot(root, cfg.cwdRoot);
      return h ? contextBlock(resolveOpen(listHandoffs(h)).slice(0, 8)) : "";
    },
    running: (root) =>
      sessions
        .list()
        .filter((s) => s.status === "running" && (s.cwd === root || s.cwd.startsWith(root + path.sep)))
        .map((s) => ({ name: s.name, goal: s.goal, state: s.stateReason || s.state })),
    consult: (root, reviewer, prompt, decisionId) => {
      if (!binaryAvailable(reviewer)) return null;
      const s = sessions.create({ preset: `${reviewer}-review`, cwd: root, prompt, name: `PM 자문 · ${reviewer === "codex" ? "Codex" : "Claude"}`, policy: "manual", handoff: false, tags: ["review", `pm-consult:${decisionId}`] });
      broadcast({ type: "created", session: s });
      return s.id;
    },
    notify: (root, text) => void notifier.emit("pm", `[DevHub PM] ${path.basename(root)}\n${text}`),
    changed: () => {},
    log: (level, text) => supervisor.log(level, null, "supervisor", text),
    me: (root) => authorOf(root),
  });
  pmRef = pm;
  // ---- crew: several kinds of AI sharing one project's work ----
  const probeLocalModel = async () => {
    localModel = await probeLocal(localUrls(), localWant()).catch(() => null);
  };
  void probeLocalModel();
  // The debate room: CLI agents, local models and web AIs argue a question out (debate.ts).
  const debates = new DebateRoom(
    {
      claude: (prompt, cwd, model) => claudeOnce(prompt, cwd, model),
      codex: (prompt, cwd, model) => codexOnce(prompt, cwd, model),
      local: localOnce(() => localModel),
      webWaitMs: Number(process.env.DEBATE_WEB_WAIT_MS) > 0 ? Number(process.env.DEBATE_WEB_WAIT_MS) : undefined,
      onChange: (d) => {
        if (d.state === "waiting-web") supervisor.log("info", null, "system", `토론 ${d.id}: ${d.round}라운드 웹 AI 답을 기다립니다 (devhub_debate_read / 화면에서 붙여넣기)`);
        if (d.state === "done") supervisor.log("action", null, "system", `토론 ${d.id} 끝: ${d.topic.split("\n")[0].slice(0, 60)}`);
      },
    },
    dataDir,
  );
  const roster = () => buildRoster({ claude: binaryAvailable("claude"), codex: binaryAvailable("codex"), local: localModel });
  // Planning and judging for work kept on this PC ("이 PC 모델로만"): never an API call.
  const localBrain = new LocalBrain(localUrls(), localWant());
  const crew = new CrewManager({
    brain,
    localBrain,
    file: path.join(dataDir, "crew.json"),
    roster,
    context: (root) => {
      const pmr = findPmRoot(root, cfg.cwdRoot);
      let files = "";
      try {
        files = fs
          .readdirSync(root, { withFileTypes: true })
          .filter((d) => !/^(node_modules|\.git|dist|build|\.next)$/.test(d.name))
          .slice(0, 60)
          .map((d) => (d.isDirectory() ? `${d.name}/` : d.name))
          .join(", ");
      } catch {
        /* unreadable: plan without it */
      }
      return { brief: pmr ? readBrief(pmr) : "", memory: pmr ? memoryContext(readMemory(pmr)) : "", files };
    },
    startCli: (root, task, member, prompt) => {
      // Work that changes nothing runs read-only, whoever takes it: safer, and it can run beside a writer.
      const readOnly = !WRITE_ROLES.has(task.role);
      const preset =
        member.preset === "claude-print"
          ? readOnly
            ? member.model
              ? "claude-read"
              : "claude-review"
            : "claude-print"
          : member.preset === "codex-exec"
            ? readOnly
              ? "codex-review"
              : "codex-write"
            : member.preset === "claude-local"
              ? readOnly
                ? "claude-local-read"
                : "claude-local"
              : (member.preset ?? "claude-print");
      const r = startSession(
        { preset, model: member.model ?? undefined, cwd: root, prompt, name: `작업반 · ${task.title}`.slice(0, 60), goal: task.done || task.title, policy: "auto", tags: ["crew", `crew:${task.id}`], queue: true, handoff: false, allowCommands: task.allow ?? [] },
        "human",
        "작업반",
      );
      if ("overlaps" in r) throw new RunnerError("folder_busy", `${overlapMessage(r.overlaps)}. 그 작업이 끝난 뒤 시작하세요`);
      if ("session" in r) {
        broadcast({ type: "created", session: r.session });
        return { sessionId: r.session.id };
      }
      return { queued: r.queued.id };
    },
    runLocal: (member, system, prompt) => {
      if (!member.endpoint || !member.model) throw new RunnerError("cli_missing", "로컬 모델이 없습니다");
      return runLocal(member.endpoint, member.model, system, prompt);
    },
    notify: (root, text) => void notifier.emit("crew", `[DevHub 작업반] ${path.basename(root)}\n${text}`),
    changed: () => {},
    log: (level, text) => supervisor.log(level, null, "supervisor", text),
  });
  /** The project folder a crew request means: the PM root when there is one, else the folder itself. */
  function crewRoot(input: unknown): string {
    if (typeof input !== "string" || !input.trim()) throw new RunnerError("bad_request", "root(프로젝트 폴더)가 필요합니다");
    const dir = sessions.resolveCwd(input);
    return findPmRoot(dir, cfg.cwdRoot) ?? dir;
  }

  /** Projects with a PM the runner knows of: from sessions, the work log, or a cwd asked about. */
  function pmProjects(cwdInput: string | null) {
    const folders = cwdInput ? [sessions.resolveCwd(cwdInput)] : [...sessions.list().map((s) => s.cwd), ...worklog.list(300).map((e) => e.worktree?.original ?? e.cwd)];
    const roots = new Set<string>(cwdInput ? [] : pm.knownRoots());
    for (const f of folders) {
      const root = findPmRoot(f, cfg.cwdRoot);
      if (root) roots.add(root);
    }
    return [...roots].map((r) => pm.project(r));
  }
  /** Start a PM proposal (a person asked: a tap or the chat). Returns a line saying what happened. */
  function startPmProposal(root: string, proposalId: string, via: string): string {
    const p = pm.proposal(root, proposalId);
    const r = startSession({ preset: p.preset, cwd: root, prompt: p.prompt, goal: p.goal, name: p.name, policy: "auto", tags: ["pm"], queue: true, allowCommands: p.allow ?? [] }, "human", `PM 제안 · ${via}`);
    if ("overlaps" in r) throw new RunnerError("busy", overlapMessage(r.overlaps));
    if ("session" in r) broadcast({ type: "created", session: r.session });
    pm.started(root, proposalId, "session" in r ? r.session.id : `queued-${r.queued.id}`);
    return "session" in r ? `시작함: ${p.name} (세션 ${r.session.id})` : `자리가 없어 대기열에 넣음: ${p.name}`;
  }
  function pmStatusText(p: PmProject): string {
    const lines = [`[${p.name}] ${p.root}`];
    if (p.note) lines.push(`상황: ${p.note}`);
    if (p.error) lines.push(`문제: ${p.error}`);
    const doing = p.tasks.filter((t) => t.status === "doing").map((t) => t.title);
    const todo = p.tasks.filter((t) => t.status === "todo").map((t) => t.title);
    if (doing.length) lines.push(`진행: ${doing.join(" / ")}`);
    if (todo.length) lines.push(`할 일: ${todo.slice(0, 5).join(" / ")}${todo.length > 5 ? ` 외 ${todo.length - 5}개` : ""}`);
    for (const x of p.proposals.filter((x) => x.status === "open")) lines.push(`제안 ${x.id}: ${x.name} — ${x.goal}${x.allow?.length ? ` (허용 명령: ${x.allow.join(", ")})` : ""}`);
    for (const d of p.decisions.filter((d) => d.status === "ready" || d.status === "consulting"))
      lines.push(`정할 것 ${d.id}${d.status === "consulting" ? "(두 AI 답 기다리는 중)" : ""}: ${d.question}${d.options.length ? ` · 선택지: ${d.options.map((o, i) => `${i + 1}) ${o}${d.recommended === i ? " [PM 추천]" : ""}`).join(" ")}` : ""}`);
    for (const m of p.memory.filter((m) => m.state === "proposed")) lines.push(`기억 제안 ${m.id}(${m.proposedBy}): ${m.topic ? `${m.topic}: ` : ""}${m.text}${p.memoryConflicts.includes(m.id) ? " [같은 주제에 다른 내용 있음]" : ""}`);
    const confirmed = p.memory.filter((m) => m.state === "confirmed").length;
    if (confirmed) lines.push(`확정된 팀 기억 ${confirmed}개`);
    if (p.reviewing) lines.push("PM이 지금 검토 중");
    return lines.join("\n");
  }
  function pmRoot(input: unknown): string {
    if (typeof input !== "string" || !input.trim()) throw new RunnerError("bad_request", "root required");
    const resolved = sessions.resolveCwd(input);
    const root = findPmRoot(resolved, cfg.cwdRoot);
    if (!root || root !== resolved) throw new RunnerError("not_found", "이 폴더에는 PM 방향 문서(.devhub/brief.md)가 없습니다");
    return root;
  }
  // Diff copies of entries that have dropped out of the work log are never read again.
  pruneDiffs(path.join(dataDir, "diffs"), new Set(worklog.list(MAX_ENTRIES).map((e) => e.id)));
  /** Sessions working in their own worktree, until their work-log entry carries it. */
  const worktrees = new Map<string, WorktreeInfo>();
  const limitTimers = new Map<string, NodeJS.Timeout>();
  /** Interactive Claude sessions with a cost cap: their transcript is checked on this timer. */
  const budgetTimers = new Map<string, NodeJS.Timeout>();
  const budgetCheckMs = Number(process.env.RUNNER_BUDGET_CHECK_MS) > 0 ? Number(process.env.RUNNER_BUDGET_CHECK_MS) : 30_000;
  const stopReasons = new Map<string, string>();
  const runningCount = () => sessions.list().filter((s) => s.status === "running").length;

  type StartResult = { session: SessionInfo } | { queued: QueuedJob } | { overlaps: FolderOverlap[] };
  /**
   * Start a session the way every client asks for one: folder overlap check (not for a worktree, which
   * cannot collide), the queue when every slot is taken, and a worktree of its own when asked.
   */
  function startSession(req: CreateSessionRequest, actor: "human" | "system", via: string): StartResult {
    control.guardStart(req, via);
    const overlaps = req.worktree ? [] : overlapsFor(req);
    if (overlaps.length) return { overlaps };
    if (req.queue === true && runningCount() >= cfg.maxSessions) {
      const job = queue.add(req);
      supervisor.log("action", null, actor, `대기열에 넣음(${via}): ${req.name || req.goal?.slice(0, 40) || req.preset} · 앞에 ${queue.size - 1}개`);
      return { queued: job };
    }
    let wt: WorktreeInfo | null = null;
    if (req.worktree === true) wt = createWorktree(sessions.resolveCwd(req.cwd), randomUUID().slice(0, 8), process.env.RUNNER_WORKTREE_DIR ?? null);
    try {
      const session = sessions.create(req, wt ? { cwd: wt.cwd } : {});
      if (wt) worktrees.set(session.id, wt);
      supervisor.log("action", session.id, actor, `세션 생성(${via}): ${session.name} (${session.preset}) @ ${session.cwd}${wt ? ` · 작업 공간 ${wt.branch}${wt.note ? ` (${wt.note})` : ""}` : ""}`);
      return { session };
    } catch (e) {
      if (wt) discardWorktree(wt);
      throw e;
    }
  }

  function drainQueue(): void {
    if (!queue.size || control.frozen()) return;
    queue.drain((job) => {
      if (runningCount() >= cfg.maxSessions) return { result: "full" };
      try {
        const r = startSession(job.req, "system", "대기열");
        if ("overlaps" in r) return { result: "busy", reason: overlapMessage(r.overlaps) };
        if ("queued" in r) return { result: "full" };
        broadcast({ type: "created", session: r.session });
        const crewTag = r.session.tags.find((t) => t.startsWith("crew:"));
        if (crewTag) crew.sessionStarted(r.session.cwd, crewTag.slice("crew:".length), r.session.id);
        return { result: "started" };
      } catch (e) {
        supervisor.log("error", null, "system", `대기열 작업을 시작하지 못해 뺐습니다: ${(e as Error).message}`);
        return { result: "failed" };
      }
    });
  }

  /** Pull request text from a work-log entry: what was asked, what came out, which files. */
  function prBody(e: WorkLogEntry): string {
    const parts = [e.goal ? `목표: ${e.goal}` : "", e.prompt ? `지시:\n${e.prompt.slice(0, 1500)}` : "", e.summary ? `결과: ${e.summary}` : "", e.git?.files.length ? `바뀐 파일:\n${e.git.files.slice(0, 40).map((f) => `- ${f}`).join("\n")}` : ""];
    return redactSecrets([...parts.filter(Boolean), "DevHub 격리 작업 공간에서 만든 변경입니다."].join("\n\n"));
  }

  /** Apply, keep as a branch, or discard the worktree of a finished session; the work-log entry keeps the outcome. */
  function settleWorktree(entryId: string, action: "apply" | "merge" | "discard" | "branch" | "pr"): WorkLogEntry {
    const entry = worklog.get(entryId);
    if (!entry?.worktree) throw new RunnerError("not_found", `작업 공간이 있는 작업 내역 ${entryId} 없음`);
    if (sessions.get(entryId)?.status === "running") throw new RunnerError("busy", "세션이 아직 실행 중입니다");
    const next =
      action === "apply" || action === "merge"
        ? applyWorktree(entry.worktree, { markers: action === "merge" })
        : action === "branch"
          ? branchWorktree(entry.worktree, entry.name || entry.summary || entry.goal || "")
          : action === "pr"
            ? pushWorktreeBranch(entry.worktree, entry.name || entry.goal || entry.summary || "", prBody(entry))
            : discardWorktree(entry.worktree);
    const updated = worklog.update(entryId, { worktree: next })!;
    broadcast({ type: "worklog_entry", entry: updated });
    const verb = action === "apply" ? "적용" : action === "merge" ? "충돌 표시로 적용" : action === "branch" ? "브랜치로 남기기" : action === "pr" ? "푸시·PR" : "버리기";
    // Applied work is now in the original folder: the report the session would have had is written there.
    if ((action === "apply" || action === "merge") && next.state === "applied" && !next.error)
      void control.sessionEnded(updated, []).catch((e: Error) => supervisor.log("error", entryId, "system", `변경 보고서를 만들지 못했습니다: ${e.message}`));
    supervisor.log(next.error ? "warn" : "action", entryId, "human", next.error ? `작업 공간 ${verb} 실패: ${next.error}` : `작업 공간 ${verb}: ${next.branch}${next.commit ? ` @ ${next.commit.slice(0, 7)}` : ""}${next.prUrl ? ` · ${next.prUrl}` : ""}`);
    return updated;
  }
  const summarizing = new Set<string>();
  const playbook = new PlaybookStore(process.env.RUNNER_PLAYBOOK_DIR ?? path.resolve(process.cwd(), "..", "docs", "playbook"), brain);
  const products = new ProductStore(cfg.cwdRoot, path.join(dataDir, "products.json"), { worklog: () => worklog.list(500), brain });
  insight = new Insight({
    dataDir,
    control,
    brain,
    worklog: (limit) => worklog.list(limit),
    events: () => supervisor.recentEvents(1000),
    log: (level, sid, actor, message) => {
      supervisor.log(level, sid, actor, message);
    },
    notify: (text) => notifier.emit("done", text),
    resolveCwd: (cwd) => sessions.resolveCwd(cwd),
    authorOf: (cwd) => authorOf(cwd),
    debates: () => debates.list(),
    debate: (id) => debates.get(id),
    crewThread: (root) => crew.view(root)?.thread ?? null,
    reviewers: (root, files, author) => team.reviewers(root, files, author),
    playbookDir: process.env.RUNNER_PLAYBOOK_DIR ?? path.resolve(process.cwd(), "..", "docs", "playbook"),
    runnerUsage: () => ({ inputTokens: supervisor.usage.inputTokens, outputTokens: supervisor.usage.outputTokens, calls: supervisor.usage.brainCalls, brain: brain.kind }),
    noTimers: Boolean(process.env.VITEST) && !process.env.DEVHUB_TEST_TIMERS,
    alerts,
  });
  // Duet ("맡겨 두기"): a goal runs on the work board in auto mode and stops only where a person should decide.
  const duet = new Duet({
    file: path.join(dataDir, "duet.json"),
    sessions: () => sessions.list(),
    board: (root) => crew.view(root),
    plan: (root, goal, localOnly) => crew.plan(root, goal, { localOnly }),
    setAuto: (root, on) => {
      try {
        crew.setAuto(root, on);
      } catch {
        /* no board yet */
      }
    },
    startReady: (root) => {
      try {
        crew.startReady(root);
      } catch (e) {
        supervisor.log("warn", null, "system", `맡겨 두기 시작: ${(e as Error).message}`);
      }
    },
    inbox: () => insight?.inbox() ?? [],
    dirty: (root) => {
      try {
        return execFileSync("git", ["-c", "core.quotepath=false", "status", "--porcelain"], { cwd: root, encoding: "utf8", windowsHide: true, timeout: 10_000 })
          .split(/\r?\n/)
          .filter(Boolean)
          .map((l) => l.slice(3));
      } catch {
        return [];
      }
    },
    send: (sid, text) => sessions.write(sid, text === "\x1b" ? text : `${text}\r`),
    alert: (key, level, text) => void alerts.raise(key, level, text),
    notify: (text) => void notifier.emit("crew", text),
    changed: () => {},
    log: (level, text) => supervisor.log(level, null, "system", text),
    noTimers: Boolean(process.env.VITEST) && !process.env.DEVHUB_TEST_TIMERS,
  });

  // The team and bringing a person in: progress, history, a map of who knows what, first tasks (team.ts).
  const inFolder = (root: string, cwd: string) => (path.resolve(cwd) + path.sep).toLowerCase().startsWith((path.resolve(root) + path.sep).toLowerCase());
  const team = new TeamDesk({
    brain,
    story: (root, person, aliases) => insight!.story.build([root], { person, aliases }),
    board: (root) => crew.view(root),
    duet: (root) => {
      const st = duet.state();
      const here = path.resolve(root).toLowerCase();
      return { errands: st.errands.filter((e) => path.resolve(e.root).toLowerCase() === here), checkpoints: st.checkpoints.filter((c) => path.resolve(c.root).toLowerCase() === here) };
    },
    inbox: (root) => (insight?.inbox() ?? []).filter((i) => path.resolve(i.root).toLowerCase() === path.resolve(root).toLowerCase()),
    reports: (root) => {
      try {
        return control.reports.list(root);
      } catch {
        return [];
      }
    },
    memory: (root) => readMemory(findPmRoot(root, cfg.cwdRoot) ?? root),
    decisions: (root) => listDecisionLines(findPmRoot(root, cfg.cwdRoot) ?? root, 8),
    handoffs: (root) => {
      try {
        return resolveOpen(listHandoffs(findHandoffRoot(root, cfg.cwdRoot) ?? root));
      } catch {
        return [];
      }
    },
    policy: (root) => readPolicy(root),
    running: (root) => sessions.list().filter((s) => s.status === "running" && inFolder(root, s.cwd)).map((s) => ({ name: s.name, goal: s.goal, state: s.state })),
    notify: (text) => void notifier.emit("crew", `[DevHub 팀] ${text}`),
    tell: async (root, m, text) => (await tellMember(root, m.id, text)).filter((x) => x.ok).map((x) => x.channel),
    log: (level, text) => supervisor.log(level, null, "system", text),
  });
  // How to reach each member directly stays on this PC (.data/contacts.json), not in the shared team list.
  const contacts = new ContactBook(path.join(dataDir, "contacts.json"));
  async function tellMember(root: string, id: string, text: string): Promise<SendResult[]> {
    const ch = personalChannels(contacts.get(root, id), notifyCfg.telegramToken);
    return ch.length ? new Notifier(ch).send(text, "team") : [];
  }


  /** Have a different AI review a finished session, read-only. Returns the updated log entry. */
  async function startReview(entryId: string, requested?: ReviewerId | "auto", mode: ReviewMode = "review", actor: "human" | "chat" | "system" = "human"): Promise<WorkLogEntry> {
    const entry = worklog.get(entryId);
    if (!entry) throw new RunnerError("not_found", `작업 내역 ${entryId} 없음`);
    if (entry.reviews?.some((r) => r.status === "running")) throw new RunnerError("busy", "이미 교차검증 중입니다");
    const reviewer = pickReviewer(entry.preset, requested, { codex: binaryAvailable("codex"), claude: binaryAvailable("claude") });
    if (!reviewer) throw new RunnerError("cli_missing", "검토할 AI CLI(codex 또는 claude)가 설치되어 있지 않습니다");
    const git = await gitSummary(entry.cwd, 0).catch(() => null);
    // The copy taken when the session ended, so later changes by other sessions do not leak into the review.
    let diff = "";
    try {
      diff = fs.readFileSync(diffFile(entryId), "utf8");
    } catch {
      diff = git && entry.git?.files.length ? await collectDiff(git.repoRoot, entry.git.files) : "";
    }
    const session = sessions.create({
      preset: `${reviewer}-review`,
      cwd: entry.cwd,
      prompt: buildReviewPrompt(entry, diff, mode, reviewer),
      name: `검증 · ${entry.name}`.slice(0, 60),
      goal: `${entry.name} 교차검증`,
      policy: "manual",
      tags: ["review", `review-of:${entryId}`],
    });
    broadcast({ type: "created", session });
    const review: CrossReview = { sessionId: session.id, reviewer, mode, status: "running", verdict: null, summary: "", findings: [], startedAt: Date.now(), endedAt: null };
    const next = worklog.update(entryId, { reviews: [...(entry.reviews ?? []), review] })!;
    broadcast({ type: "worklog_entry", entry: next });
    supervisor.log("action", session.id, actor, `교차검증 시작: ${entry.name} → ${reviewer === "codex" ? "Codex" : "Claude"} (${mode === "challenge" ? "도전" : "리뷰"})`);
    return next;
  }

  /** A reviewer session ended: parse its verdict onto the reviewed entry instead of logging it as work. */
  function finishReview(reviewSessionId: string, targetId: string): void {
    const entry = worklog.get(targetId);
    const s = sessions.get(reviewSessionId);
    if (!entry || !s) return;
    const parsed = parseReview(sessions.history(reviewSessionId));
    const reviews = (entry.reviews ?? []).map((r) =>
      r.sessionId !== reviewSessionId
        ? r
        : parsed
          ? { ...r, ...parsed, summary: redactSecrets(parsed.summary), status: "done" as const, endedAt: Date.now() }
          : { ...r, status: "failed" as const, summary: `검토 결과를 읽지 못했습니다 (${s.status}${s.exitCode !== null ? ` code ${s.exitCode}` : ""}). 세션 출력을 확인하세요.`, endedAt: Date.now() },
    );
    const r = reviews.find((x) => x.sessionId === reviewSessionId)!;
    if (r.verdict === "fail" && r.findings.length) r.fixPrompt = fixPrompt(entry, r);
    const next = worklog.update(targetId, { reviews })!;
    broadcast({ type: "worklog_entry", entry: next });
    const p1 = r.findings.filter((f) => f.severity === "P1").length;
    const verdict = r.status === "failed" ? "실패" : r.verdict === "pass" ? "통과" : r.verdict === "fail" ? `수정 필요 (P1 ${p1}건, 전체 ${r.findings.length}건)` : "판단 보류";
    supervisor.log(r.verdict === "fail" ? "warn" : "info", reviewSessionId, "system", `교차검증 ${verdict}: ${entry.name}`);
    void notifier.emit("review", formatReview(displayName(entry), verdict, r.summary));
  }

  async function recordWork(id: string): Promise<void> {
    const s = sessions.get(id);
    if (!s || worklog.get(id)) return;
    const reviewOf = s.tags.find((t) => t.startsWith("review-of:"));
    if (reviewOf) return finishReview(id, reviewOf.slice("review-of:".length));
    const consultOf = s.tags.find((t) => t.startsWith("pm-consult:"));
    if (consultOf) {
      // what the consulting AI spent belongs to the project's PM as well
      try {
        const u = s.agent === "codex" ? codexSessionUsage(s.cwd, s.createdAt, Date.now()) : sessionUsage(s.claudeSessionId);
        if (u) pm.addUsage(s.cwd, u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens, u.outputTokens, u.priced ? u.costUsd : 0);
      } catch {
        /* usage unknown: the consultation still counts */
      }
    }
    if (consultOf) return void pm.consulted(consultOf.slice("pm-consult:".length), id, sessions.history(id), s.status === "exited" && s.exitCode === 0);
    const git = await gitSummary(s.cwd, 0).catch(() => null);
    const after = gitChangesSync(s.cwd);
    const before = gitBaseline.get(id) ?? null;
    gitBaseline.delete(id);
    const handoffRoot = sessions.handoffOf(id) ? findHandoffRoot(s.cwd, cfg.cwdRoot) : null;
    const handoffBody = handoffRoot ? extractHandoff(sessions.history(id)) : null;
    const tailLines = sessions.tail(id, handoffBody ? 140 : 80);
    const entry: WorkLogEntry = {
      id,
      name: s.name,
      preset: s.preset,
      cwd: s.cwd,
      goal: s.goal,
      prompt: sessions.promptOf(id)?.slice(0, 4000) ?? null,
      startedAt: s.createdAt,
      endedAt: s.endedAt ?? Date.now(),
      status: s.status,
      exitCode: s.exitCode,
      bytes: s.bytes,
      // The handoff block is saved as its own file; in the log and in messages it would only repeat.
      tail: (handoffBody ? stripHandoffBlock(tailLines).slice(-80) : tailLines).map((l) => redactSecrets(l).slice(0, 400)),
      git: git ? gitDelta(before, { ...git, changed: after ?? git.changed }) : null,
      summary: "",
      summarySource: "heuristic",
    };
    entry.summary = heuristicSummary(entry);
    entry.author = authorOf(worktrees.get(id)?.original ?? s.cwd);
    const wtOf = worktrees.get(id);
    entry.place = placeOf({ work: s.cwd, original: wtOf?.original ?? null, repoRoot: git?.repoRoot ?? null, files: entry.git?.files ?? null }, whereBook);
    // Remember where sessions started here really changed things: the next one is told.
    const landed = !wtOf && git && entry.git?.files.length ? commonFolder(git.repoRoot, entry.git.files.filter((f) => !/(^|\/)\.devhub\//.test(f))) : null;
    if (landed) whereBook.learn(s.cwd, landed);
    // Claude writes its transcript as it goes; the last lines may land just after the process exits.
    entry.usage = s.agent === "codex" ? codexSessionUsage(s.cwd, s.createdAt, entry.endedAt) : sessionUsage(s.claudeSessionId);
    const wt = worktrees.get(id);
    if (wt) {
      entry.worktree = wt;
      worktrees.delete(id);
    }
    const stopped = stopReasons.get(id);
    if (stopped) {
      entry.stopReason = stopped;
      entry.summary = `${stopped} · ${entry.summary}`;
      stopReasons.delete(id);
    }
    if (git && entry.git?.files.length) {
      try {
        const diff = await collectDiff(git.repoRoot, entry.git.files);
        fs.mkdirSync(path.dirname(diffFile(id)), { recursive: true });
        fs.writeFileSync(diffFile(id), diff, "utf8");
      } catch {
        /* no copy: a later review falls back to the live diff */
      }
    }
    if (handoffRoot) {
      try {
        // A conversation is told to write its own record file; do not add a second one next to it.
        const own = ownRecord(handoffRoot, id);
        if (own) supervisor.log("info", id, "system", `인계 기록 저장: ${relFolder(handoffRoot, path.join(handoffRoot, HANDOFF_DIR, own))} (세션이 직접 씀)`);
        const handoff = own ? null : buildHandoff(entry, handoffBody, { root: handoffRoot, author: authorOf(s.cwd) });
        if (handoff) {
          const file = writeHandoff(handoffRoot, handoff);
          supervisor.log("info", id, "system", `인계 기록 저장: ${relFolder(handoffRoot, file)}${handoffBody ? "" : " (AI가 남기지 않아 본 것만 기록)"}`);
        }
        // A record handed to someone: tell them (the messenger), with what is left for them.
        const rec = handoff ?? (own ? listHandoffs(handoffRoot).find((h) => `${h.id}.md` === own) : null);
        if (rec?.to?.length) {
          const left = rec.next.slice(0, 3).map((n) => `- ${n}`).join("\n");
          void notifier.emit("done", `인계 → ${rec.to.join(", ")}: ${rec.title} (${path.basename(handoffRoot)})${left ? `\n남은 일:\n${left}` : ""}`);
          supervisor.log("action", id, "system", `인계 기록을 ${rec.to.join(", ")}에게 알림`);
        }
      } catch (e) {
        supervisor.log("error", id, "system", `인계 기록 저장 실패: ${(e as Error).message}`);
      }
    }
    worklog.add(entry);
    broadcast({ type: "worklog_entry", entry });
    // The overall AI writes a change report of what this session changed, when the project asks for it.
    control.sessionEnded(entry, s.tags).catch((e: Error) => supervisor.log("error", id, "system", `변경 보고서를 만들지 못했습니다: ${e.message}`));
    // A crew task reports to its board; the board, not a PM review, decides what comes next.
    const crewTask = s.tags.includes("crew") && crew.sessionEnded(entry);
    const pmRootOf = crewTask ? null : findPmRoot(entry.worktree?.original ?? entry.cwd, cfg.cwdRoot);
    if (pmRootOf) void pm.review(pmRootOf, entry);
    void notifier.emit("done", formatFinished(entry, s.mode === "pipe" ? resultText(entry.tail) : null));
    if (!s.tags.includes("review")) cacao?.finished(s, s.mode === "pipe" ? resultText(entry.tail) : entry.summary || null);
    agentHub.sessionFinished(id, [entry.summary, s.mode === "pipe" ? resultText(entry.tail) : null, entry.git?.files.length ? `바뀐 파일 ${entry.git.files.length}개 (+${entry.git.insertions} −${entry.git.deletions})` : null, s.exitCode ? `종료 코드 ${s.exitCode}` : null].filter(Boolean).join("\n") || "끝났습니다");
    const auto = sessions.crossReviewOf(id);
    if (auto && s.status === "exited") {
      startReview(id, auto, "review", "system").catch((e) => supervisor.log("error", id, "system", `자동 교차검증 실패: ${(e as Error).message}`));
    }
  }

  /** Ask the prompt model for a short result summary of one finished session (on demand: costs tokens). */
  async function summarizeEntry(id: string): Promise<WorkLogEntry> {
    const e = worklog.get(id);
    if (!e) throw new RunnerError("not_found", `작업 내역 ${id} 없음`);
    if (summarizing.has(id)) throw new RunnerError("busy", "이미 요약 중입니다");
    summarizing.add(id);
    try {
      const text = await summarizeWork(brain, e);
      if (!text) throw new RunnerError("cli_missing", "요약할 모델이 없습니다 (판단 엔진: heuristic)");
      const next = worklog.update(id, { summary: redactSecrets(text), summarySource: "brain" })!;
      broadcast({ type: "worklog_entry", entry: next });
      supervisor.log("info", id, "system", `작업 요약: ${next.summary.slice(0, 120)}`);
      return next;
    } finally {
      summarizing.delete(id);
    }
  }

  /** Records of the project `cwd` belongs to, or of every project the runner has worked in. */
  /**
   * Do conversations (interactive sessions, told to write their own record file) actually write it?
   * Counted over finished ones that changed files in a project that keeps records (TODOS 인계 기록 후속).
   */
  function conversationRecordRate(): { sessions: number; wrote: number } {
    let n = 0;
    let wrote = 0;
    for (const e of worklog.list(500)) {
      if (!["claude", "claude-continue", "codex"].includes(e.preset) || !e.git?.files.length) continue;
      const root = findHandoffRoot(e.worktree?.original ?? e.cwd, cfg.cwdRoot);
      if (!root) continue;
      n += 1;
      if (ownRecord(root, e.id)) wrote += 1;
    }
    return { sessions: n, wrote };
  }

  /**
   * Close a conversation after it writes its handoff record: it is asked to write the file it was told
   * about at the start (with the format again, in case it never got that), and closed once the file is
   * there and it has stopped, or after RUNNER_WRAPUP_MS. Anything else is closed at once.
   */
  const wrapping = new Set<string>();
  function wrapUp(id: string): { mode: "asked" | "closed"; file?: string } {
    const s = sessions.get(id);
    const close = (note: string) => {
      wrapping.delete(id);
      if (sessions.get(id)?.status !== "running") return;
      sessions.kill(id);
      supervisor.noteHumanKill(id);
      supervisor.log("action", id, "human", `종료(기록 남기고 끝내기): ${note}`);
    };
    const root = s && s.interactive && (s.agent === "claude" || s.agent === "codex") ? findHandoffRoot(s.cwd, cfg.cwdRoot) : null;
    if (!s || !root || ownRecord(root, id)) {
      close(root ? "기록이 이미 있음" : "인계 기록을 쓰지 않는 세션");
      return { mode: "closed" };
    }
    const author = authorOf(s.cwd);
    const file = path.join(root, HANDOFF_DIR, `${recordName(s.createdAt, author, id)}.md`);
    if (wrapping.has(id)) return { mode: "asked", file };
    wrapping.add(id);
    const ask = [
      "[끝내기 전에] 이 세션을 곧 닫습니다. 지금까지 한 일을 아래 파일에 인계 기록으로 남기고, 다른 일은 시작하지 마세요.",
      conversationContext([], { file, author, folder: relFolder(root, s.cwd), branch: null, agent: s.preset }),
    ].join("\n");
    sessions.write(id, ask);
    setTimeout(() => sessions.get(id)?.status === "running" && sessions.write(id, "\r"), 300);
    supervisor.log("action", id, "human", `기록 남기고 끝내기: ${relFolder(root, file)}`);
    const limit = Date.now() + (Number(process.env.RUNNER_WRAPUP_MS) || 180_000);
    let seenAt = 0;
    const timer = setInterval(() => {
      const cur = sessions.get(id);
      if (!cur || cur.status !== "running") {
        clearInterval(timer);
        wrapping.delete(id);
        return;
      }
      if (ownRecord(root, id)) {
        seenAt ||= Date.now();
        // written: close once it stops (waits for input, or its output goes quiet), or soon after if it keeps going
        const now = Date.now();
        if (cur.state === "waiting_input" || now - Math.max(cur.lastOutputAt ?? 0, seenAt) > 4000 || now - seenAt > 30_000) {
          clearInterval(timer);
          close("기록을 씀");
        }
      } else if (Date.now() > limit) {
        clearInterval(timer);
        close("시간 안에 기록이 없어 본 것만 기록");
      }
    }, 1000);
    timer.unref?.();
    return { mode: "asked", file };
  }

  function handoffProjects(cwdInput: string | null): HandoffProject[] {
    const folders = cwdInput ? [sessions.resolveCwd(cwdInput)] : [...sessions.list().map((s) => s.cwd), ...worklog.list(300).map((e) => e.worktree?.original ?? e.cwd)];
    const roots = new Set<string>();
    for (const f of folders) {
      const root = findHandoffRoot(f, cfg.cwdRoot);
      if (root) roots.add(root);
    }
    return [...roots].map((root) => ({ root, entries: resolveOpen(listHandoffs(root)).slice(0, 200) }));
  }

  async function refine(text: string, cwdInput?: string) {
    const listing = listFolder(cfg.cwdRoot, cwdInput ?? null);
    const git = await gitSummary(listing.path).catch(() => null);
    return refinePrompt(brain, clampString(text, 4000), { cwd: listing.path, markers: listing.markers, branch: git?.branch ?? null });
  }
  const runnerInfo = { version: RUNNER_VERSION, platform: process.platform, cwdRoot: cfg.cwdRoot };
  const webTarget = cfg.webProxy ? new URL(cfg.webProxy) : null;

  const send = (c: ClientState, msg: ServerMessage) => {
    if (c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(msg));
  };
  /** WS errors carry the same contract fields as HTTP bodies (docs/errors.md), next to `message`. */
  const sendInfo = (c: ClientState, info: ReturnType<typeof errorInfo>, reqId?: string) => {
    const { status: _status, error, ...rest } = info;
    void _status;
    send(c, { type: "error", message: error, ...rest, ...(reqId ? { reqId } : {}) });
  };
  const sendError = (c: ClientState, code: ErrorCode, message: string, reqId?: string) => sendInfo(c, errorInfo(code, message), reqId);
  const sendThrown = (c: ClientState, e: unknown, reqId?: string) => sendInfo(c, toErrorInfo(e, logInternal, [cfg.token]), reqId);
  const broadcast = (msg: ServerMessage, filter?: (c: ClientState) => boolean) => {
    for (const c of clients) if (c.authed && (!filter || filter(c))) send(c, msg);
  };

  // Terminal output is the one stream that can flood: a slow client (a phone on a weak line) gets gaps, never an unbounded queue.
  sessions.on("output", (id: string, data: string) => {
    for (const c of clients) {
      if (!c.authed || !c.attached.has(id) || c.ws.readyState !== WebSocket.OPEN) continue;
      if (c.ws.bufferedAmount > OUTPUT_BACKLOG_MAX) {
        (c.skipped ??= new Set()).add(id);
        continue;
      }
      if (c.skipped?.delete(id)) send(c, { type: "output", id, data: OUTPUT_SKIP_NOTE });
      send(c, { type: "output", id, data });
    }
  });
  sessions.on("exit", (id: string, exitCode: number | null, status) => {
    broadcast({ type: "exit", id, exitCode, status });
    clearTimeout(limitTimers.get(id));
    limitTimers.delete(id);
    clearInterval(budgetTimers.get(id));
    budgetTimers.delete(id);
    // Record the finished session once its last output and the git state have settled.
    setTimeout(() => void recordWork(id), 1500);
    // A slot is free: start what waits.
    setTimeout(drainQueue, 200);
  });
  // CaCaoTalk as the control channel (docs/cacaotalk.md): events out, lookups·instructions·permission answers in.
  const cacaoCfg = cacaoConfigFromEnv(process.env);
  const cacao = cacaoCfg
    ? new CacaoBridge(cacaoCfg, {
        list: () => sessions.list(),
        get: (id) => sessions.get(id),
        tail: (id, n) => sessions.tail(id, n),
        write: (id, data) => sessions.write(id, data),
        isPermission: (id) => supervisor.hookKind(id) === "permission" || /^권한 요청/.test(sessions.get(id)?.stateReason ?? ""),
        say: async (text) => (await chat.send(text)).text,
        log: (level, id, message) => supervisor.log(level, id, "system", message),
      })
    : null;
  const cacaoProblem = cacaoConfigProblem(process.env);
  if (cacaoProblem) console.warn(`[devhub-runner] CaCaoTalk 연결 꺼짐: ${cacaoProblem}`);
  else if (cacaoCfg) console.log(`[devhub-runner] CaCaoTalk: ${cacaoCfg.url} (연결 ${cacaoCfg.connectorId}, ${cacaoCfg.emails.length}명)`);
  sessions.on("created", (session: SessionInfo) => {
    const limit = sessions.maxMinutesOf(session.id);
    if (limit) {
      const t = setTimeout(() => {
        if (sessions.get(session.id)?.status !== "running") return;
        stopReasons.set(session.id, `시간 제한 ${limit}분 초과로 중단`);
        supervisor.log("warn", session.id, "system", `시간 제한 ${limit}분이 지나 세션을 멈췄습니다`);
        sessions.kill(session.id);
      }, limit * 60_000);
      t.unref?.();
      limitTimers.set(session.id, t);
    }
    // The CLI's own cap (--max-budget-usd) is for run-once sessions; a conversation is watched here.
    const budget = sessions.budgetOf(session.id);
    if (budget && session.agent === "claude" && session.interactive) {
      const t = setInterval(() => {
        const s = sessions.get(session.id);
        if (s?.status !== "running") return;
        const used = sessionUsage(s.claudeSessionId);
        if (!used || used.costUsd < budget) return;
        stopReasons.set(session.id, `비용 상한 $${budget} 초과로 중단 (추정 $${used.costUsd.toFixed(2)})`);
        supervisor.log("warn", session.id, "system", `추정 비용 $${used.costUsd.toFixed(2)}가 상한 $${budget}를 넘어 세션을 멈췄습니다`);
        sessions.kill(session.id);
      }, budgetCheckMs);
      t.unref?.();
      budgetTimers.set(session.id, t);
    }
    // Codex writes its running token total to a rollout file: watch it for a token cap, or a cost cap
    // when the model has a price (DEVHUB_PRICES). The file is found once, then re-read on the timer.
    const maxTokens = sessions.maxTokensOf(session.id);
    if (session.agent === "codex" && (maxTokens || budget)) {
      let file: string | null = null;
      const t = setInterval(() => {
        const s = sessions.get(session.id);
        if (s?.status !== "running") return;
        file ??= findCodexRollout(s.cwd, s.createdAt, Date.now());
        const used = file ? codexRolloutUsage(file) : null;
        if (!used) return;
        const tokens = used.inputTokens + used.cacheReadTokens + used.cacheWriteTokens + used.outputTokens;
        let why: string | null = null;
        if (maxTokens && tokens >= maxTokens) why = `토큰 상한 ${maxTokens.toLocaleString()} 초과로 중단 (${tokens.toLocaleString()} 토큰)`;
        else if (budget && used.priced && used.costUsd >= budget) why = `비용 상한 $${budget} 초과로 중단 (추정 $${used.costUsd.toFixed(2)})`;
        if (!why) return;
        stopReasons.set(session.id, why);
        supervisor.log("warn", session.id, "system", why);
        sessions.kill(session.id);
      }, budgetCheckMs);
      t.unref?.();
      budgetTimers.set(session.id, t);
    }
    // Reviewer sessions report through their verdict, not as work of their own.
    if (!session.tags.includes("review")) void notifier.emit("start", formatStarted(session));
    if (!session.tags.includes("review")) cacao?.started(session);
  });
  sessions.on("updated", (session) => broadcast({ type: "updated", session }));
  sessions.on("updated", (session) => cacao?.updated(session));
  sessions.on("removed", (id: string) => broadcast({ type: "removed", id }));
  // Links between AI conversations: an answer of one is typed into the other the moment it ends.
  const links = new LinkManager({
    get: (id) => sessions.get(id),
    write: (id, data) => sessions.write(id, data),
    tail: (id, n) => sessions.tail(id, n),
    phase: (id) => supervisor.hookKind(id),
    answer: (s) => answerFromFiles(s),
    log: (sid, message) => supervisor.log("action", sid, "system", message),
    quietMs: cfg.linkQuietMs,
  });
  sessions.on("output", (id: string, data: string) => links.onOutput(id, data));
  sessions.on("input", (id: string, data: string) => links.onInput(id, data));
  sessions.on("exit", (id: string) => links.onExit(id));
  sessions.on("removed", (id: string) => links.onRemoved(id));
  sessions.on("updated", () => links.poke());
  links.on("change", (list) => broadcast({ type: "links", links: list }));
  supervisor.on("event", (event: SupervisorEvent) => broadcast({ type: "event", event }));
  supervisor.on("config", () => broadcast({ type: "supervisor", config: supervisor.config() }));
  decisions.onWrite = () => broadcast({ type: "supervisor", config: supervisor.config() });
  tunnel.on("change", (status) => broadcast({ type: "tunnel", status }));
  tunnel.on("url", (url: string) => {
    allowedOrigins.add(url);
    idle = freshIdleState(Date.now());
    refreshTunnel();
    supervisor.log("action", null, "system", `원격 터널 열림: ${url}`);
    // The phone learns the address from its messenger. No token in it: a phone that already added a
    // fixed address (RUNNER_NGROK_DOMAIN) to its home screen still has its token; otherwise scan the QR.
    if (notifier.enabled) {
      const fixed = !!cfg.ngrokDomain && url.toLowerCase().includes(cfg.ngrokDomain.toLowerCase());
      const how = fixed ? "고정 주소입니다. 홈 화면에 추가한 앱을 그대로 여세요." : "주소가 바뀌었습니다. PC 화면의 QR로 다시 연결하세요.";
      void notifier.send(["[DevHub] 원격 접속이 열렸습니다", `${url}${cfg.dashboardPath}`, how].join("\n"), "tunnel");
    }
  });

  // ---- remote presence and forgotten-tunnel auto-close -------------------------------------
  let idle: IdleState | null = null;
  const remoteClients = () => [...clients].filter((c) => c.authed && c.listener === "tunnel" && c.alive).length;
  const idleInput = () => ({ startedAt: tunnel.status().startedAt ?? Date.now(), idleMs: cfg.tunnelIdleMs, maxMs: cfg.tunnelMaxMs });

  /** Push the live device count and close time to dashboards (no-op when unchanged). */
  function refreshTunnel(): void {
    if (tunnel.status().state !== "running" || !idle) return tunnel.annotate({ remoteClients: 0, closesAt: null });
    const n = remoteClients();
    if (n > 0) idle.lastRemoteAt = Date.now();
    tunnel.annotate({ remoteClients: n, closesAt: n > 0 ? null : tunnelClosesAt(idle, idleInput()) });
  }

  /** Close every remote socket with the tunnel-closed code, then stop the tunnel process. */
  function closeTunnel(reason: string, actor: SupervisorEvent["actor"]): void {
    for (const c of clients) if (c.listener === "tunnel") c.ws.close(CLOSE_TUNNEL_CLOSED, "tunnel closed");
    tunnel.stop();
    idle = null;
    supervisor.log("action", null, actor, reason);
  }

  function tickTunnel(now = Date.now()): void {
    if (tunnel.status().state !== "running" || !idle) return;
    const running = sessions.list().filter((s) => s.status === "running").length;
    const action = tickIdle(idle, { ...idleInput(), now, remoteClients: remoteClients(), runningSessions: running });
    const at = (t: number) => new Date(t).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
    if (action.kind === "warn") supervisor.log("warn", null, "system", `연결된 원격 기기가 없어 ${at(action.closesAt)}에 원격 터널이 자동으로 닫힙니다`);
    if (action.kind === "extend") supervisor.log("info", null, "system", `실행 중인 세션이 있어 원격 터널 자동 닫힘을 ${at(action.closesAt)}로 미룹니다`);
    if (action.kind === "close") {
      const hours = Math.round(cfg.tunnelMaxMs / 3_600_000);
      const mins = Math.round(cfg.tunnelIdleMs / 60_000);
      return closeTunnel(action.reason === "max" ? `원격 터널 자동 닫힘: 연 지 ${hours}시간이 지남` : `원격 터널 자동 닫힘: ${mins}분 동안 연결된 원격 기기 없음`, "system");
    }
    refreshTunnel();
  }

  // Ping every socket; terminate the ones that did not answer the previous ping (half-open phone sockets).
  const heartbeat = setInterval(() => {
    for (const c of clients) {
      if (!c.alive) {
        c.ws.terminate();
        continue;
      }
      c.alive = false;
      // A client that caught up after a flood hears that it missed some, even when no new output comes.
      if (c.skipped?.size && c.ws.bufferedAmount < OUTPUT_BACKLOG_MAX / 4) {
        for (const id of c.skipped) send(c, { type: "output", id, data: OUTPUT_SKIP_NOTE });
        c.skipped.clear();
      }
      try {
        c.ws.ping();
      } catch {
        c.ws.terminate();
      }
    }
    tickTunnel();
  }, HEARTBEAT_MS);
  heartbeat.unref?.();
  /** Status of the running sessions to the messenger. Returns null when nothing runs. */
  const sendDigest = async (): Promise<SendResult[] | null> => {
    const text = formatDigest(sessions.list(), Date.now());
    return text ? notifier.send(text, "digest") : null;
  };
  const digestTimer = notifier.wants("digest") && notifyCfg.digestMin > 0 ? setInterval(() => void sendDigest(), notifyCfg.digestMin * 60_000) : null;
  digestTimer?.unref?.();
  /** The briefing's top block for the person who runs this runner (teamwork.ts personalBriefing). */
  const personalPart = async (projects: HandoffProject[], now = Date.now()): Promise<string | null> => {
    let prods: Array<{ name: string; flags: Array<{ kind: string; text: string }> }> = [];
    try {
      prods = (await products.list()).products.map((p) => ({ name: p.name, flags: p.flags }));
    } catch {
      prods = [];
    }
    const roots = new Set([...projects.map((p) => p.root), ...worklog.list(200).map((e) => e.worktree?.original ?? e.cwd)]);
    const me = [...new Set([...roots].slice(0, 20).map((r) => authorOf(r)).filter(Boolean))];
    const st = duet.state();
    const body = personalBriefing(
      {
        me,
        worklog: worklog.list(300),
        inbox: insight?.inbox() ?? [],
        waiting: st.checkpoints.filter((c) => !c.resolvedAt && c.kind !== "done").map((c) => ({ title: c.title, kind: c.kind })),
        handoffs: projects.flatMap((p) => p.entries.map((h) => ({ title: h.title, author: h.author, at: h.at, to: h.to, project: path.basename(p.root) }))),
        products: prods,
      },
      now,
    );
    if (!body) return null;
    const day = new Date(now).toLocaleDateString("ko-KR", { month: "numeric", day: "numeric", weekday: "short" });
    return `[DevHub] ${me[0] ?? "나"}님 아침 브리핑 ${day}\n${body}`;
  };
  /** The morning part for one team member, about that project only (their sessions, reviews and handoffs). */
  const memberPart = (root: string, id: string, projects: HandoffProject[], now = Date.now()): string | null => {
    const m = team.members(root).find((x) => x.id === id);
    if (!m) throw new RunnerError("not_found", "그 팀원이 없습니다");
    const is = (who: string | null | undefined) => !!who && m.aliases.some((a) => a.toLowerCase() === who.toLowerCase());
    const here = (dir: string) => inFolder(root, dir);
    const body = personalBriefing(
      {
        me: m.aliases,
        // Sessions with no author were started on this PC by its owner, not by this person.
        worklog: worklog.list(300).filter((w) => here(w.worktree?.original ?? w.cwd) && is(w.author)),
        inbox: (insight?.inbox() ?? []).filter((x) => here(x.root)),
        waiting: [],
        handoffs: projects.filter((p) => here(p.root) || inFolder(p.root, root)).flatMap((p) => p.entries.map((h) => ({ title: h.title, author: h.author, at: h.at, to: h.to, project: path.basename(p.root) }))),
      },
      now,
    );
    if (!body) return null;
    const day = new Date(now).toLocaleDateString("ko-KR", { month: "numeric", day: "numeric", weekday: "short" });
    return `[DevHub] ${m.name}님 아침 브리핑 ${day} · ${path.basename(root)}\n${body}`;
  };
  /** Team members with their own contact get their own part; the PC's owner gets theirs in the shared message. */
  const sendMemberBriefings = async (projects: HandoffProject[]): Promise<number> => {
    const roots = new Set<string>();
    for (const r of [...projects.map((p) => p.root), ...worklog.list(200).map((e) => e.worktree?.original ?? e.cwd)]) {
      try {
        roots.add(crewRoot(r));
      } catch {
        /* a folder outside the root */
      }
    }
    let sent = 0;
    for (const root of roots) {
      const owner = authorOf(root);
      for (const m of team.members(root)) {
        if (!contacts.get(root, m.id) || m.aliases.some((a) => a.toLowerCase() === owner?.toLowerCase())) continue;
        const text = memberPart(root, m.id, projects);
        if (text && (await tellMember(root, m.id, text)).some((x) => x.ok)) sent++;
      }
    }
    return sent;
  };
  const sendBriefing = async (): Promise<SendResult[] | null> => {
    const projects = handoffProjects(null);
    const team = briefingText(projects);
    const text = [await personalPart(projects), team].filter(Boolean).join("\n\n") || null;
    const sent = await sendMemberBriefings(projects).catch(() => 0);
    if (sent) supervisor.log("action", null, "system", `팀원 ${sent}명에게 각자의 아침 브리핑을 보냄`);
    return text ? notifier.send(text, "briefing") : null;
  };
  let briefingTimer: NodeJS.Timeout | null = null;
  const scheduleBriefing = () => {
    if (!notifyCfg.briefingAt || !notifier.wants("briefing")) return;
    briefingTimer = setTimeout(() => {
      void sendBriefing().catch(() => undefined);
      scheduleBriefing();
    }, nextBriefingAt(notifyCfg.briefingAt) - Date.now());
    briefingTimer.unref?.();
  };
  scheduleBriefing();
  tunnel.on("warn", (m: string) => supervisor.log("warn", null, "system", m));
  supervisor.start();
  // Labelled GitHub issues wait for a person's yes before any session works on them (issuewatch.ts).
  const issueWatch = new IssueWatcher({
    file: path.join(dataDir, "issue-watch.json"),
    list: (cwd) => listIssues(cwd),
    prompt: issuePrompt,
    start: (w, item) => {
      const r = startSession({ preset: w.preset, cwd: w.cwd, prompt: item.prompt, name: `이슈 #${item.number} ${item.title}`.slice(0, 60), goal: `이슈 #${item.number} 처리`, queue: true }, "human", "이슈");
      if ("overlaps" in r) throw new RunnerError("folder_busy", `${overlapMessage(r.overlaps)}. 그 작업이 끝난 뒤 시작하세요`);
      if ("session" in r) {
        broadcast({ type: "created", session: r.session });
        return r.session.id;
      }
      return r.queued.id;
    },
    notify: (text) => void notifier.emit("wait", text),
  });
  if (process.env.ISSUE_WATCH !== "off") issueWatch.start(Number(process.env.ISSUE_WATCH_MS) > 0 ? Number(process.env.ISSUE_WATCH_MS) : 10 * 60_000);
  if (process.env.DOCTOR !== "off") doctor.start(Number(process.env.DOCTOR_INTERVAL_MS) > 0 ? Number(process.env.DOCTOR_INTERVAL_MS) : 30_000);

  const authFailed = (client: string): { locked: boolean; remaining: number } => lockout.recordFailure(client);
  /** Unexpected failures: the masked detail goes to the event log only, the client gets the trace id. */
  const logInternal = (traceId: string, detail: string) => supervisor.log("error", null, "system", `내부 오류 ${traceId}: ${detail}`);

  const keyFor = (req: http.IncomingMessage, listener: Listener) =>
    clientKey(req.socket.remoteAddress, req.headers, listener, listener === "tunnel" ? tunnel.provider() : null);

  /** Streamable HTTP: POST carries JSON-RPC and gets JSON back; no server stream (GET is 405). */
  const handleMcp = async (req: http.IncomingMessage, res: http.ServerResponse, via: string, allow?: Set<string>) => {
    const head = (status: number, extra: Record<string, string> = {}) => res.writeHead(status, { ...SECURITY_HEADERS, ...extra });
    const sid = typeof req.headers["mcp-session-id"] === "string" ? req.headers["mcp-session-id"].slice(0, 100) : null;
    if (req.method === "DELETE") {
      if (sid) mcp.forget(sid);
      head(200);
      return res.end();
    }
    if (req.method !== "POST") {
      head(405, { allow: "POST, DELETE" });
      return res.end();
    }
    let msg: unknown;
    try {
      msg = await readJson(req, MAX_WS_MESSAGE);
    } catch {
      head(400, { "content-type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }));
    }
    const r = await mcp.handle(msg, sid, via, allow);
    const extra: Record<string, string> = r.sessionId ? { "mcp-session-id": r.sessionId } : {};
    if (r.body === null) {
      head(202, extra);
      return res.end();
    }
    head(200, { "content-type": "application/json; charset=utf-8", ...extra });
    res.end(JSON.stringify(r.body));
  };

  const handleHttp = (listener: Listener) => async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const origin = req.headers.origin;
    const client = keyFor(req, listener);
    const json = (status: number, body: unknown) => {
      const headers: Record<string, string> = { "content-type": "application/json; charset=utf-8", ...SECURITY_HEADERS };
      if (origin && originAllowed(origin)) {
        headers["access-control-allow-origin"] = origin;
        // The dashboard adds the ngrok header to every call so one fetch helper works through a tunnel too.
        headers["access-control-allow-headers"] = "authorization, content-type, ngrok-skip-browser-warning";
        headers["access-control-allow-methods"] = "GET, POST, OPTIONS";
        headers["vary"] = "origin";
      }
      res.writeHead(status, headers);
      res.end(JSON.stringify(body));
    };
    const fail = (code: ErrorCode, message: string, extra: { retryAfterMs?: number; remainingAttempts?: number } = {}) => {
      const { status, ...body } = errorInfo(code, message, { retryAfterMs: extra.retryAfterMs });
      return json(status, extra.remainingAttempts !== undefined ? { ...body, remainingAttempts: extra.remainingAttempts } : body);
    };

    // The local listener only answers to local host names, so a web page that rebinds its own
    // domain to 127.0.0.1 cannot reach the runner or the proxied dashboard.
    if (listener === "local" && !hostAllowed(req.headers.host, allowedOrigins)) return fail("host_not_allowed", "host not allowed");

    // A2A discovery: the public card any agent reads first (no secrets in it).
    const baseUrl = `${listener === "tunnel" ? "https" : "http"}://${req.headers.host ?? "127.0.0.1"}`;
    if (url.pathname === "/.well-known/agent-card.json" && req.method === "GET") return json(200, agentCard(baseUrl));
    // Everything outside the runner namespace is the Next.js dashboard, reached through the proxy.
    if (!url.pathname.startsWith(API_PREFIX)) {
      if (listener === "tunnel" && !tunnelWebAllowed(url.pathname)) {
        res.writeHead(404, { "content-type": "text/html; charset=utf-8", ...SECURITY_HEADERS });
        return res.end(TUNNEL_BLOCKED_PAGE);
      }
      if (!webTarget) return fail("not_found", "not found");
      return proxyHttp(req, res, webTarget);
    }
    const route = url.pathname.slice(API_PREFIX.length) || "/";

    if (req.method === "OPTIONS") return json(204, {});
    if (!originAllowed(origin)) return fail("origin_not_allowed", "origin not allowed");

    // Hook signals from sessions this runner started. Local listener only (a tunnel request gets the
    // same 404 as any unknown path), authenticated by the session's own secret, not the admin token.
    if (route === "/hooks" && req.method === "POST" && listener === "local") {
      const reject = (code: ErrorCode, message: string, warn?: string) => {
        supervisor.hookRejected();
        if (warn && Date.now() - lastHookWarnAt > 60_000) {
          lastHookWarnAt = Date.now();
          supervisor.log("warn", null, "system", warn);
        }
        return fail(code, message);
      };
      if (!hookLimiter.allow(client)) return reject("rate_limited", "too many hook calls");
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return reject("bad_request", "content-type must be application/json");
      const sid = req.headers[HOOK_SESSION_HEADER];
      const secret = typeof sid === "string" && isSafeId(sid) ? sessions.hookSecretOf(sid) : null;
      if (typeof sid !== "string" || !secret) return reject("hook_unknown_session", "no running session with hooks for this id", "hook 신호 거절: 모르는 세션");
      const presented = req.headers[HOOK_SECRET_HEADER];
      if (!tokenMatches(typeof presented === "string" ? presented : null, secret)) return reject("hook_bad_secret", "hook secret mismatch", `hook 신호 거절: 세션 ${sid}의 비밀값 불일치`);
      let body: unknown;
      try {
        body = await readJson(req, MAX_WS_MESSAGE);
      } catch (e) {
        supervisor.hookRejected();
        const { status, ...info } = toErrorInfo(e, logInternal, [cfg.token, secret]);
        return json(status, info);
      }
      const signal = parseHookBody(body);
      if (!signal) return reject("bad_request", "not a hook call: expected { id, ts, payload.hook_event_name }");
      if (supervisor.hookSignal(sid, signal) === "duplicate") return reject("hook_duplicate", "hook call already handled");
      // The end of an answer goes along the session's links at once; any other signal may free a receiver.
      if (signal.event === "Stop") void links.turnEnd(sid, signal.lastMessage);
      else links.poke();
      // A starting conversation gets the project's handoff records and where to leave its own.
      if (signal.event === "SessionStart") {
        try {
          const s = sessions.get(sid);
          const wanted = !!s && sessions.handoffOf(sid) && !s.tags.includes("review");
          const root = wanted ? findHandoffRoot(s.cwd, cfg.cwdRoot) : null;
          // Confirmed team memory of a project with a PM, with or without handoff records.
          const pmr = wanted ? findPmRoot(s.cwd, cfg.cwdRoot) : null;
          const mem = [pmr ? memoryBlock(readMemory(pmr)) : "", s && wanted ? placeBlock(placeOf({ work: s.cwd, original: worktrees.get(sid)?.original ?? null }, whereBook)) : ""].filter(Boolean).join("\n");
          if (s && root) {
            const author = authorOf(s.cwd);
            const folder = relFolder(root, s.cwd);
            const git = await gitSummary(s.cwd).catch(() => null);
            const file = path.join(root, HANDOFF_DIR, `${recordName(s.createdAt, author, sid)}.md`);
            const context = conversationContext(relevantHandoffs(resolveOpen(listHandoffs(root)), folder, Date.now(), undefined, author), { file, author, folder, branch: git?.branch ?? null, agent: s.preset });
            return json(200, { ok: true, context: mem ? `${mem}\n${context}` : context });
          }
          if (mem) return json(200, { ok: true, context: mem });
        } catch {
          /* no context: the session starts as it would without records */
        }
      }
      return json(200, { ok: true });
    }
    if (!httpLimiter.allow(client)) return fail("rate_limited", "too many requests");

    if (route === "/health" && req.method === "GET") {
      return json(200, { ok: true, ...runnerInfo, sessions: sessions.list().length, tunnel: tunnel.status().state, supervisor: supervisor.config().enabled });
    }

    if (lockout.isLocked(client)) return fail("auth_locked", "too many failed logins; try again later", { retryAfterMs: lockout.lockedFor(client) });
    // A connector URL carries its own key (no header possible): it opens the MCP tools only.
    // External agents (docs/agents.md): the card and the API description are public, the rest takes the agent's own key.
    if (route === "/agent/card" && req.method === "GET") return json(200, agentCard(baseUrl));
    if (route === "/agent/openapi.json" && req.method === "GET") return json(200, openApiSpec(baseUrl));
    if (route === "/a2a" || route.startsWith("/agent/")) {
      const agent = agentKeys.match(bearer(req, url));
      if (!agent) {
        const f = authFailed(client);
        if (f.locked) supervisor.log("warn", null, "system", `에이전트 키 실패 반복으로 ${client} 잠금`);
        return fail("auth_invalid", "invalid agent key", { remainingAttempts: f.remaining });
      }
      lockout.recordSuccess(client);
      try {
        if (route === "/a2a" && req.method === "POST") {
          const rpc = (await readJson(req, 64_000)) as { id?: unknown; method?: string; params?: any };
          const reply = (result: unknown) => json(200, { jsonrpc: "2.0", id: rpc.id ?? null, result });
          const rpcError = (code: number, message: string) => json(200, { jsonrpc: "2.0", id: rpc.id ?? null, error: { code, message } });
          if (rpc.method === "message/send") {
            const parts: any[] = Array.isArray(rpc.params?.message?.parts) ? rpc.params.message.parts : [];
            const text = parts.filter((p) => p?.kind === "text" || p?.type === "text").map((p) => String(p.text ?? "")).join("\n");
            if (!aiLimiter.allow(client)) return rpcError(-32000, "rate limited");
            const t = agentHub.submit(agent.name, text, { contextId: rpc.params?.message?.contextId, callbackUrl: rpc.params?.configuration?.pushNotificationConfig?.url });
            const blocking = rpc.params?.configuration?.blocking !== false;
            return reply(a2aTask((blocking ? await agentHub.wait(t.id, 50_000) : t) ?? t));
          }
          if (rpc.method === "tasks/get") {
            const t = agentHub.get(String(rpc.params?.id ?? ""), agent.name);
            return t ? reply(a2aTask(t)) : rpcError(-32001, "Task not found");
          }
          if (rpc.method === "tasks/cancel") {
            try {
              return reply(a2aTask(agentHub.cancel(String(rpc.params?.id ?? ""), agent.name)));
            } catch {
              return rpcError(-32001, "Task not found");
            }
          }
          return rpcError(-32601, "Method not found");
        }
        if (route === "/agent/ask" && req.method === "POST") {
          const body = (await readJson(req, 32_000)) as { text?: unknown; waitSeconds?: unknown; callbackUrl?: unknown; contextId?: unknown };
          if (!aiLimiter.allow(client)) return fail("rate_limited", "agent rate limit");
          const t = agentHub.submit(agent.name, body.text, { contextId: body.contextId, callbackUrl: body.callbackUrl });
          const wait = Math.min(Math.max(Number(body.waitSeconds ?? 50) || 0, 0), 110) * 1000;
          const done = (await agentHub.wait(t.id, wait)) ?? t;
          return json(200, { task: publicTask(done), text: taskText(done) });
        }
        const taskRoute = route.match(/^\/agent\/tasks\/([A-Za-z0-9-]{8,64})(\/cancel)?$/);
        if (taskRoute) {
          if (taskRoute[2] && req.method === "POST") {
            const t = agentHub.cancel(taskRoute[1], agent.name);
            return json(200, { task: publicTask(t), text: taskText(t) });
          }
          if (!taskRoute[2] && req.method === "GET") {
            const wait = Math.min(Math.max(Number(url.searchParams.get("waitSeconds") ?? 0) || 0, 0), 110) * 1000;
            const t = agentHub.get(taskRoute[1], agent.name) && (await agentHub.wait(taskRoute[1], wait));
            return t ? json(200, { task: publicTask(t), text: taskText(t) }) : fail("not_found", "그 작업이 없습니다");
          }
        }
        if (route === "/agent/status" && req.method === "GET") {
          await doctor.scan();
          const mine = agentHub.list(agent.name).slice(0, 5).map((t) => `- ${t.id.slice(0, 8)} [${t.state}] ${t.text.split("\n")[0].slice(0, 60)}`);
          return json(200, { text: [doctor.text(), mine.length ? `\n내가 맡긴 작업:\n${mine.join("\n")}` : ""].join("") });
        }
        return fail("not_found", "not found");
      } catch (e) {
        if (e instanceof RunnerError) throw e;
        return fail("bad_request", (e as Error).message);
      }
    }
    // CaCaoTalk's server, as the 개발 AI connection: its own API key, never the admin token (docs/cacaotalk.md).
    if (route.startsWith("/cacaotalk/")) {
      if (!cacao || !cacaoCfg) return fail("not_found", "CaCaoTalk 연결이 설정되지 않았습니다");
      if (!tokenMatches(bearer(req, url), cacaoCfg.key)) {
        const f = authFailed(client);
        if (f.locked) supervisor.log("warn", null, "system", `CaCaoTalk 키 실패 반복으로 ${client} 잠금`);
        return fail("auth_invalid", "invalid CaCaoTalk key", { remainingAttempts: f.remaining });
      }
      lockout.recordSuccess(client);
      let body: unknown = null;
      if (req.method === "POST") {
        try {
          body = await readJson(req, MAX_WS_MESSAGE);
        } catch {
          return fail("bad_request", "JSON body expected");
        }
      }
      const r = await cacao.handle(route, req.method ?? "GET", body);
      return r ? json(r.status, r.body) : fail("not_found", "not found");
    }
    const crewKeyed = /^\/mcp\/c\/([^/]+)$/.exec(route);
    if (crewKeyed && listener !== "tunnel") {
      if (!tokenMatches(decodeURIComponent(crewKeyed[1]), crewMcpKey)) {
        const f = authFailed(client);
        return fail("auth_invalid", "invalid crew MCP key", { remainingAttempts: f.remaining });
      }
      lockout.recordSuccess(client);
      return handleMcp(req, res, "작업반", CREW_TOOLS);
    }
    const keyed = /^\/mcp\/k\/([^/]+)$/.exec(route);
    if (keyed) {
      const k = mcpKey.get();
      if (!k || !tokenMatches(decodeURIComponent(keyed[1]), k)) {
        const f = authFailed(client);
        if (f.locked) supervisor.log("warn", null, "system", `MCP 키 실패 반복으로 ${client} 잠금`);
        return fail("auth_invalid", "invalid MCP key", { remainingAttempts: f.remaining });
      }
      lockout.recordSuccess(client);
      return handleMcp(req, res, listener === "tunnel" ? "원격" : "");
    }
    if (!tokenMatches(bearer(req, url), cfg.token)) {
      const f = authFailed(client);
      if (f.locked) supervisor.log("warn", null, "system", `인증 실패 반복으로 ${client} 잠금`);
      return fail("auth_invalid", "invalid token", { remainingAttempts: f.remaining });
    }
    lockout.recordSuccess(client);

    try {
      const viaMcp = req.headers["x-devhub-via"] === "mcp" && listener === "local";
      // Insight first: its fixed routes (/skills/share, /skills/usage, /skills/suggest) would otherwise read as skill names.
      const ins = insight ? await insight.handle(route, req.method ?? "GET", url, () => readJson(req, 300_000), viaMcp ? "mcp" : listener) : null;
      if (ins) {
        if ("bytes" in ins) {
          res.writeHead(ins.status, { "content-type": ins.type, "cache-control": "no-store", ...SECURITY_HEADERS });
          return res.end(ins.bytes);
        }
        return json(ins.status, ins.body);
      }
      const ctl = await control.handle(route, req.method ?? "GET", url, () => readJson(req, 300_000), viaMcp ? "mcp" : listener);
      if (ctl) {
        if ("html" in ctl) {
          // The report page is self-contained: no scripts, inline styles and inline SVG only.
          res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...SECURITY_HEADERS, "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'" });
          return res.end(ctl.html);
        }
        return json(ctl.status, ctl.body);
      }
      if (route === "/mcp") return handleMcp(req, res, listener === "tunnel" ? "원격" : "");
      if (route === "/mcp/key" && req.method === "GET") return json(200, { key: mcpKey.get(), path: mcpKey.get() ? `${API_PREFIX}/mcp/k/${mcpKey.get()}` : null });
      if (route === "/mcp/key" && req.method === "POST") {
        const key = mcpKey.rotate();
        supervisor.log("info", null, "system", "MCP 연결 주소의 키를 새로 만들었습니다 (이전 주소는 더 이상 열리지 않음)");
        return json(200, { key, path: `${API_PREFIX}/mcp/k/${key}` });
      }
      if (route === "/mcp/key/revoke" && req.method === "POST") {
        mcpKey.revoke();
        supervisor.log("info", null, "system", "MCP 연결 주소를 폐기했습니다");
        return json(200, { key: null, path: null });
      }
      if (route === "/languages" && req.method === "GET") return json(200, { languages: languageInfos() });
      if (route === "/presets" && req.method === "GET") return json(200, { presets: presetInfos() });
      if (route === "/sessions" && req.method === "GET") return json(200, { sessions: sessions.list() });
      if (route === "/links" && req.method === "GET") return json(200, { links: links.list() });
      if (route === "/links" && req.method === "POST") {
        const body = (await readJson(req, 8000)) as Partial<LinkRequest>;
        if (Array.isArray(body.members)) {
          if (!body.members.every(isSafeId)) return fail("bad_request", "members must be session ids");
          const room = links.create({ from: "", to: "", members: body.members, maxTurns: typeof body.maxTurns === "number" ? body.maxTurns : undefined, note: clampString(body.note, 300), sendLast: body.sendLast === true });
          return json(200, { link: room, links: links.list() });
        }
        if (!isSafeId(body.from) || !isSafeId(body.to)) return fail("bad_request", "from and to (session ids) required");
        const link = links.create({ from: body.from, to: body.to, both: body.both === true, maxTurns: typeof body.maxTurns === "number" ? body.maxTurns : undefined, note: clampString(body.note, 300), sendLast: body.sendLast === true });
        return json(200, { link, links: links.list() });
      }
      const linkRoute = route.match(/^\/links\/([A-Za-z0-9_-]{1,40})\/(pause|resume|remove)$/);
      if (linkRoute && req.method === "POST") {
        links[linkRoute[2] as "pause" | "resume" | "remove"](linkRoute[1]);
        return json(200, { links: links.list() });
      }
      if (route === "/events" && req.method === "GET") return json(200, { events: supervisor.recentEvents(Number(url.searchParams.get("limit")) || 200) });
      if (route === "/supervisor" && req.method === "GET") return json(200, { config: supervisor.config() });
      if (route === "/tunnel" && req.method === "GET") return json(200, { status: tunnel.status() });
      if (route === "/products" && req.method === "GET") return json(200, await products.list(url.searchParams.get("refresh") === "1"));
      if (route === "/worklog" && req.method === "GET") return json(200, { entries: worklog.list(Number(url.searchParams.get("limit")) || 50) });
      if (route === "/cacao" && req.method === "GET") return json(200, cacao ? { enabled: true, ...cacao.status() } : { enabled: false, problem: cacaoProblem });
      if (route === "/notify" && req.method === "GET") return json(200, { channels: notifier.names, events: notifyCfg.events, digestMin: notifyCfg.digestMin, briefingAt: notifyCfg.briefingAt ?? null });
      if (route === "/notify/briefing" && req.method === "GET") {
        const projects = handoffProjects(null);
        return json(200, { text: [await personalPart(projects), briefingText(projects)].filter(Boolean).join("\n\n") || null });
      }
      if (route === "/notify/briefing" && req.method === "POST") {
        if (!notifier.enabled) return fail("bad_request", "알림 채널이 없습니다. docs/notify.md를 보고 채널을 설정하세요.");
        if (!aiLimiter.allow(client)) return fail("rate_limited", "notify rate limit");
        const results = await sendBriefing();
        return json(200, { results: results ?? [], sent: results !== null });
      }
      if ((route === "/notify/test" || route === "/notify/digest") && req.method === "POST") {
        if (!notifier.enabled) return fail("bad_request", "알림 채널이 없습니다. NOTIFY_TELEGRAM_TOKEN, NOTIFY_KAKAO_REST_KEY, SUPERVISOR_NOTIFY_WEBHOOK 중 하나를 설정하고 러너를 다시 시작하세요.");
        if (!aiLimiter.allow(client)) return fail("rate_limited", "notify rate limit");
        if (route === "/notify/test") return json(200, { results: await notifier.send("[DevHub] 알림 시험입니다. 이 메시지가 보이면 연결된 것입니다.", "test") });
        const results = await sendDigest();
        return json(200, { results: results ?? [], sent: results !== null });
      }
      if (route === "/handoffs" && req.method === "GET") return json(200, { projects: handoffProjects(url.searchParams.get("cwd")), conversations: conversationRecordRate() });
      if (route === "/where" && req.method === "GET") {
        const cwd = url.searchParams.get("cwd");
        if (!cwd) return fail("bad_request", "cwd required");
        return json(200, { place: placeOf({ work: sessions.resolveCwd(cwd) }, whereBook) });
      }
      if (route === "/where" && req.method === "PUT") {
        const body = (await readJson(req, 8000)) as { cwd?: string; code?: string | null; memo?: string };
        if (typeof body.cwd !== "string" || !body.cwd.trim()) return fail("bad_request", "cwd required");
        const work = sessions.resolveCwd(body.cwd);
        const code = typeof body.code === "string" && body.code.trim() ? sessions.resolveCwd(body.code) : null;
        whereBook.setMemo(work, { code, memo: typeof body.memo === "string" ? body.memo : "" }, authorOf(work));
        supervisor.log("action", null, "human", `코드 위치 메모: ${work}${code ? ` → ${code}` : ""}`);
        return json(200, { place: placeOf({ work }, whereBook) });
      }
      if (route === "/team" && req.method === "GET") {
        const root = crewRoot(url.searchParams.get("cwd") ?? undefined);
        const members = team.members(root);
        return json(200, { root, members, areas: team.areas(root), summary: team.summary(root), reach: contacts.reach(root, members.map((m) => m.id)), telegramBot: Boolean(notifyCfg.telegramToken) });
      }
      if (route === "/team/members" && req.method === "POST") {
        const body = (await readJson(req, 16000)) as { root?: string; name?: string; role?: string; skills?: unknown; aliases?: unknown; focus?: string; hoursPerWeek?: number; buddy?: string; telegram?: string; discord?: string };
        if (viaMcp) return fail("bad_request", "팀원은 사람만 추가합니다");
        const root = crewRoot(body.root);
        // The person's own contact goes in first, so the guide reaches them as soon as it is written.
        if ((body.telegram || body.discord) && String(body.name ?? "").trim()) contacts.set(root, slugOf(String(body.name).trim().slice(0, 60)), { telegram: body.telegram, discord: body.discord });
        const member = team.add(root, { name: String(body.name ?? ""), role: body.role, skills: body.skills, aliases: body.aliases, focus: body.focus, hoursPerWeek: body.hoursPerWeek, buddy: body.buddy }, authorOf(root));
        return json(201, { member, members: team.members(root) });
      }
      let teamPath = route;
      try {
        teamPath = decodeURIComponent(route);
      } catch {
        /* left as is */
      }
      const teamRoute = route.startsWith("/team/members/") ? teamPath.match(/^\/team\/members\/([\p{L}\p{N}-]{1,40})\/(remove|step|onboarding|write|contact|send|briefing)$/u) : null;
      if (teamRoute) {
        const [, mid, action] = teamRoute;
        const body = req.method === "POST" ? ((await readJson(req, 8000)) as { root?: string; step?: string; done?: boolean; telegram?: string; discord?: string }) : {};
        const root = crewRoot(body.root ?? url.searchParams.get("cwd") ?? undefined);
        if (action === "briefing" && req.method === "GET") return json(200, { text: memberPart(root, mid, handoffProjects(root)) });
        if (action === "onboarding" && req.method === "GET") return json(200, { pack: team.pack(root, mid, url.searchParams.get("fresh") === "1"), writing: team.writingFor(root, mid) });
        if (req.method !== "POST") return fail("bad_request", "POST");
        if (viaMcp && action !== "write") return fail("bad_request", "사람만 바꿀 수 있습니다");
        if (action === "remove") {
          team.remove(root, mid);
          contacts.remove(root, mid);
          return json(200, { members: team.members(root) });
        }
        if (action === "contact") {
          if (!team.members(root).some((m) => m.id === mid)) return fail("not_found", "그 팀원이 없습니다");
          const c = contacts.set(root, mid, { telegram: body.telegram, discord: body.discord });
          if (c.telegram && !notifyCfg.telegramToken) return json(200, { reach: contacts.reach(root, [mid])[mid] ?? [], warning: "텔레그램 봇 토큰(NOTIFY_TELEGRAM_TOKEN)이 없어 텔레그램으로는 못 보냅니다" });
          return json(200, { reach: contacts.reach(root, [mid])[mid] ?? [] });
        }
        if (action === "send") {
          if (!aiLimiter.allow(client)) return fail("rate_limited", "team rate limit");
          const results = await tellMember(root, mid, personalNote(team.pack(root, mid)));
          if (!results.length) return fail("bad_request", "이 사람에게 보낼 연락처가 없습니다");
          const bad = results.filter((x) => !x.ok);
          if (bad.length === results.length) return fail("internal", `보내기 실패: ${bad.map((x) => `${x.channel} ${x.error ?? ""}`).join(", ")}`);
          return json(200, { results });
        }
        if (action === "step") return json(200, { pack: team.step(root, mid, String(body.step ?? ""), body.done !== false) });
        if (!aiLimiter.allow(client)) return fail("rate_limited", "team rate limit");
        void team.write(root, mid).catch((e: Error) => supervisor.log("warn", null, "system", `합류 안내: ${e.message}`));
        return json(202, { writing: true });
      }
      if (route === "/duet" && req.method === "GET") {
        duet.tick();
        if (url.searchParams.get("probe") === "1") await probeLocalModel();
        return json(200, { ...duet.state(), local: localModel, summary: duet.summary() });
      }
      if (route === "/duet/start" && req.method === "POST") {
        const body = (await readJson(req, 8000)) as { root?: string; goal?: string; budgetUsd?: number; confirmPlan?: boolean; localOnly?: boolean; who?: string };
        if (!aiLimiter.allow(client)) return fail("rate_limited", "duet rate limit");
        const root = crewRoot(body.root);
        const who = typeof body.who === "string" && body.who.trim() ? body.who.trim().slice(0, 40) : authorOf(root);
        const errand = duet.start({ root, goal: String(body.goal ?? ""), by: who, budgetUsd: typeof body.budgetUsd === "number" ? body.budgetUsd : null, confirmPlan: body.confirmPlan === true, localOnly: body.localOnly === true });
        return json(202, { errand });
      }
      if (route === "/duet/away" && req.method === "POST") {
        const body = (await readJson(req, 2000)) as { on?: boolean };
        const r = duet.setAway(body.on === true, "사람");
        supervisor.log("action", null, "human", body.on === true ? "자리 비움 켬(맡겨 두기)" : "자리로 돌아옴(맡겨 두기)");
        return json(200, r);
      }
      const duetCp = route.match(/^\/duet\/checkpoints\/(cp-[a-z0-9]{8})$/);
      if (duetCp && req.method === "POST") {
        const body = (await readJson(req, 8000)) as { action?: string; text?: string; usd?: number };
        // Only a person decides a checkpoint: an AI client (MCP) cannot clear its own stop.
        if (viaMcp) return fail("bad_request", "확인 지점은 사람만 처리합니다");
        const a = body.action;
        const r =
          a === "approve" || a === "reject" || a === "dismiss"
            ? ({ action: a } as const)
            : a === "answer"
              ? ({ action: "answer", text: String(body.text ?? "").slice(0, 2000) } as const)
              : a === "raise"
                ? ({ action: "raise", usd: Number(body.usd) || 0 } as const)
                : null;
        if (!r) return fail("bad_request", "action: approve|reject|answer|raise|dismiss");
        const checkpoint = duet.resolve(duetCp[1], r, "사람");
        return json(200, { checkpoint, state: duet.state() });
      }
      const duetReport = route.match(/^\/duet\/errands\/(du-[a-z0-9]{8})\/report$/);
      if (duetReport && req.method === "POST") {
        // What the errand left becomes a report the team reads before anything is committed.
        if (viaMcp) return fail("bad_request", "보고서는 사람이 만듭니다");
        const e = duet.state().errands.find((x) => x.id === duetReport[1]);
        if (!e) return fail("not_found", "그 맡긴 일이 없습니다");
        if (e.state !== "done" && e.state !== "stopped") return fail("busy", "아직 진행 중입니다. 끝나거나 멈춘 뒤 만드세요");
        if (e.reportId) return fail("bad_request", "이미 보고서를 만들었습니다");
        if (!duet.leftFiles(e.id).length) return fail("bad_request", "남은 변경이 없습니다");
        const report = await control.makeReport({
          cwd: e.root,
          title: e.goal.replace(/\s+/g, " ").slice(0, 120),
          note: `맡겨 두기 결과: 작업 ${e.tasks.done}/${e.tasks.total}개, ${e.spentUsd.toFixed(2)}${e.localOnly ? ", 이 PC 모델" : ""}`,
          author: "AI · 맡겨 두기",
          source: { kind: "ai", goal: e.goal, note: `맡긴 사람 ${e.by}` },
        });
        return json(201, { report: { id: report.id, title: report.title, files: report.files.length }, errand: duet.setReport(e.id, report.id, "사람"), state: duet.state() });
      }
      const duetStop = route.match(/^\/duet\/errands\/(du-[a-z0-9]{8})\/stop$/);
      if (duetStop && req.method === "POST") return json(200, { errand: duet.stop(duetStop[1], "사람"), state: duet.state() });
      if (route === "/crew" && req.method === "GET") {
        if (url.searchParams.get("probe") === "1") await probeLocalModel();
        const cwd = url.searchParams.get("cwd");
        const roots = cwd ? [crewRoot(cwd)] : crew.knownRoots();
        return json(200, { boards: roots.map((r) => crew.view(r)).filter(Boolean), members: crew.roster() });
      }
      if (route === "/crew/say" && req.method === "POST") {
        const body = (await readJson(req, 16000)) as { root?: string; text?: string; who?: string };
        const root = crewRoot(body.root);
        if (!aiLimiter.allow(client)) return fail("rate_limited", "crew room rate limit");
        // `who` is set by an AI client (MCP): its words are an AI's, not a person's.
        const who = typeof body.who === "string" ? body.who.trim().slice(0, 40) : "";
        const outcome = who ? crew.say(root, String(body.text ?? ""), who, true) : crew.say(root, String(body.text ?? ""));
        return json(outcome === "planning" ? 202 : 200, { outcome, board: crew.view(root) });
      }
      if (route === "/crew/auto" && req.method === "POST") {
        const body = (await readJson(req, 4000)) as { root?: string; on?: boolean };
        const root = crewRoot(body.root);
        crew.setAuto(root, body.on === true);
        return json(200, { board: crew.view(root) });
      }
      if (route === "/crew/plan" && req.method === "POST") {
        const body = (await readJson(req, 8000)) as { root?: string; goal?: string };
        const root = crewRoot(body.root);
        if (!aiLimiter.allow(client)) return fail("rate_limited", "crew plan rate limit");
        if (!body.goal?.trim()) return fail("bad_request", "goal required");
        if (crew.view(root)?.planning) return fail("busy", "이미 나누는 중입니다");
        void crew.plan(root, body.goal).catch((e) => supervisor.log("error", null, "system", `작업반 나누기: ${(e as Error).message}`));
        return json(202, { board: crew.view(root) });
      }
      if (route === "/crew/start-ready" && req.method === "POST") {
        const body = (await readJson(req, 4000)) as { root?: string };
        const root = crewRoot(body.root);
        const r = crew.startReady(root);
        return json(200, { ...r, board: crew.view(root) });
      }
      const crewRoute = route.match(/^\/crew\/tasks\/([A-Za-z0-9_-]{1,40})\/(start|assign|skip|retry|paste|note|claim|finish|candidates|packet)$/);
      if (crewRoute && req.method === "POST") {
        const [, taskId, action] = crewRoute;
        const body = (await readJson(req, 64_000)) as { root?: string; member?: string; text?: string; who?: string; ok?: boolean };
        const root = crewRoot(body.root);
        const who = typeof body.who === "string" && body.who.trim() ? body.who : "사람";
        let packet = null;
        if (action === "candidates") return json(200, { candidates: crew.candidates(root, taskId) });
        if (action === "packet") return json(200, { packet: crew.packet(root, taskId) });
        if (action === "start") packet = crew.start(root, taskId, who);
        else if (action === "assign") crew.reassign(root, taskId, String(body.member ?? ""));
        else if (action === "skip") crew.skip(root, taskId);
        else if (action === "retry") crew.retry(root, taskId);
        else if (action === "paste") crew.paste(root, taskId, String(body.text ?? ""), who);
        else if (action === "note") crew.note(root, taskId, who, String(body.text ?? ""));
        else if (action === "claim") crew.claim(root, taskId, who);
        else if (action === "finish") crew.finish(root, taskId, who, body.ok !== false, String(body.text ?? ""));
        return json(200, { board: crew.view(root), packet });
      }
      if (route === "/catchup" && req.method === "GET") {
        const now = Date.now();
        const since = Number(url.searchParams.get("since"));
        // At most two weeks back: older than that is a fresh start, not a catch-up.
        const from = Number.isFinite(since) && since > 0 ? Math.max(since, now - 14 * 24 * 60 * 60_000) : now - 24 * 60 * 60_000;
        const projects = pmProjects(null);
        return json(200, {
          catchup: buildCatchup({
            since: from,
            now,
            me: (root) => authorOf(root),
            worklog: worklog.list(500),
            handoffs: handoffProjects(null),
            memory: projects.map((p) => ({ root: p.root, entries: p.memory })),
            waiting: sessions.list().filter((x) => x.status === "running" && x.state === "waiting_input").length,
          }),
        });
      }
      if (route === "/pm" && req.method === "GET") return json(200, { projects: pmProjects(url.searchParams.get("cwd")) });
      if (route === "/pm/init" && req.method === "POST") {
        const body = (await readJson(req, 4000)) as { cwd?: string };
        if (typeof body.cwd !== "string" || !body.cwd.trim()) return fail("bad_request", "cwd required");
        const root = sessions.resolveCwd(body.cwd);
        initBrief(root);
        pm.register(root);
        supervisor.log("action", null, "human", `PM 시작: ${root}`);
        return json(200, { project: pm.project(root) });
      }
      if (route === "/pm/brief" && req.method === "PUT") {
        const body = (await readJson(req, 40_000)) as { root?: string; brief?: string };
        const root = pmRoot(body.root);
        if (typeof body.brief !== "string" || !body.brief.trim()) return fail("bad_request", "brief required");
        initBrief(root, body.brief);
        return json(200, { project: pm.project(root) });
      }
      if (route === "/pm/review" && req.method === "POST") {
        const body = (await readJson(req, 4000)) as { root?: string };
        const root = pmRoot(body.root);
        if (!aiLimiter.allow(client)) return fail("rate_limited", "PM review rate limit");
        void pm.review(root, null);
        return json(202, { project: pm.project(root) });
      }
      if (route === "/pm/ask" && req.method === "POST") {
        const body = (await readJson(req, 8000)) as { root?: string; question?: string; why?: string; decisionId?: string };
        const root = pmRoot(body.root);
        pm.ask(root, { question: body.question, why: body.why, decisionId: body.decisionId });
        return json(200, { project: pm.project(root) });
      }
      if (route === "/pm/memory" && req.method === "POST") {
        const body = (await readJson(req, 8000)) as { root?: string; kind?: string; topic?: string; text?: string; source?: string };
        const root = pmRoot(body.root);
        const e = proposeMemory(root, body, authorOf(root));
        supervisor.log("action", null, "human", `기억 제안(${path.basename(root)}): ${e.text}`);
        return json(200, { project: pm.project(root) });
      }
      const memRoute = route.match(/^\/pm\/memory\/([A-Za-z0-9_-]{1,40})\/(confirm|reject)$/);
      if (memRoute && req.method === "POST") {
        const [, itemId, action] = memRoute;
        const body = (await readJson(req, 4000)) as { root?: string };
        const root = pmRoot(body.root);
        const by = authorOf(root);
        const e = action === "confirm" ? confirmMemory(root, itemId, by) : rejectMemory(root, itemId, by);
        supervisor.log("action", null, "human", `기억 ${action === "confirm" ? "확정" : "거절"}(${path.basename(root)}): ${e.text}`);
        return json(200, { project: pm.project(root) });
      }
      const pmRoute = route.match(/^\/pm\/(proposals|decisions)\/([A-Za-z0-9_-]{1,64})\/(start|dismiss|decide)$/);
      if (pmRoute && req.method === "POST") {
        const [, kind, itemId, action] = pmRoute;
        const body = (await readJson(req, 8000)) as { root?: string; chosen?: string };
        const root = pmRoot(body.root);
        if (kind === "proposals" && action === "start") {
          startPmProposal(root, itemId, "HTTP");
          return json(200, { project: pm.project(root) });
        }
        if (kind === "proposals" && action === "dismiss") pm.dismiss(root, itemId);
        else if (kind === "decisions" && action === "decide") pm.decide(root, itemId, String(body.chosen ?? ""), authorOf(root));
        else if (kind === "decisions" && action === "dismiss") pm.dropDecision(root, itemId);
        else return fail("bad_request", "unknown action");
        return json(200, { project: pm.project(root) });
      }
      if (route === "/handoffs/init" && req.method === "POST") {
        const body = (await readJson(req, 4000)) as { cwd?: string };
        if (typeof body.cwd !== "string" || !body.cwd.trim()) return fail("bad_request", "cwd required");
        const root = sessions.resolveCwd(body.cwd);
        initHandoffs(root);
        supervisor.log("action", null, "human", `인계 기록 시작: ${root}`);
        return json(200, { projects: handoffProjects(root) });
      }
      if (route === "/refine" && req.method === "POST") {
        const body = (await readJson(req, 64_000)) as { text?: string; cwd?: string };
        if (!body.text?.trim()) return fail("bad_request", "text required");
        if (!aiLimiter.allow(client)) return fail("rate_limited", "refine rate limit");
        return json(200, { result: await refine(body.text, body.cwd) });
      }
      if (route === "/fs" && req.method === "GET") return json(200, { listing: listFolder(cfg.cwdRoot, url.searchParams.get("path"), folderContext()) });
      if (route === "/compile" && req.method === "POST") {
        if (!compileLimiter.allow(client)) return fail("rate_limited", "compile rate limit");
        const body = (await readJson(req)) as CompileRequest & { expected?: string };
        const release = await compileGate.acquire();
        try {
          const result = await compileAndRun(body, cfg);
          const verdict = typeof body.expected === "string" && result.run ? judge(result.run.stdout, body.expected) : null;
          return json(200, { ...result, verdict });
        } finally {
          release();
        }
      }
      if (route === "/sessions" && req.method === "POST") {
        const body = (await readJson(req, 64_000)) as CreateSessionRequest;
        const r = startSession(body, "human", "HTTP");
        if ("overlaps" in r) {
          const { status, ...info } = errorInfo("folder_busy", overlapMessage(r.overlaps));
          return json(status, { ...info, overlaps: r.overlaps });
        }
        if ("queued" in r) return json(202, { queued: r.queued });
        broadcast({ type: "created", session: r.session });
        return json(201, { session: r.session });
      }
      if (route === "/agents" && req.method === "GET") return json(200, { agents: agentKeys.list(), tasks: agentHub.list().slice(0, 30).map((t) => ({ ...publicTask(t), agent: t.agent, callbackResult: t.callbackResult })), card: `${baseUrl}/.well-known/agent-card.json`, openapi: `${baseUrl}${API_PREFIX}/agent/openapi.json` });
      if (route === "/agents" && req.method === "POST") {
        const body = (await readJson(req, 2000)) as { name?: unknown };
        try {
          const r = agentKeys.create(body.name);
          supervisor.log("action", null, "human", `에이전트 키 만듦: ${r.agent.name}`);
          return json(201, r);
        } catch (e) {
          return fail("bad_request", (e as Error).message);
        }
      }
      const agentKeyRoute = route.match(/^\/agents\/([A-Za-z0-9-]{1,40})\/revoke$/);
      if (agentKeyRoute && req.method === "POST") {
        if (!agentKeys.revoke(agentKeyRoute[1])) return fail("not_found", "그 키가 없습니다");
        supervisor.log("action", null, "human", `에이전트 키 폐기: ${agentKeyRoute[1]}`);
        return json(200, { agents: agentKeys.list() });
      }
      if (route === "/doctor" && req.method === "GET") return json(200, doctor.overview());
      if (route === "/doctor/scan" && req.method === "POST") {
        await doctor.scan();
        return json(200, doctor.overview());
      }
      const docRoute = route.match(/^\/doctor\/issues\/([A-Za-z0-9_:,-]{1,200})\/(diagnose|fix)$/);
      if (docRoute && req.method === "POST") {
        if (!aiLimiter.allow(client)) return fail("rate_limited", "doctor rate limit");
        try {
          const id = decodeURIComponent(docRoute[1]);
          const issue = docRoute[2] === "diagnose" ? await doctor.diagnose(id) : await doctor.fix(id, "human");
          return json(200, { issue, overview: doctor.overview() });
        } catch (e) {
          if (e instanceof RunnerError) throw e;
          return fail("bad_request", (e as Error).message);
        }
      }
      if (route === "/debates" && req.method === "GET") return json(200, { debates: debates.list(), local: localModel });
      if (route === "/debates" && req.method === "POST") {
        const body = (await readJson(req, 32_000)) as { topic?: unknown; cwd?: string; participants?: unknown; rounds?: unknown; moderator?: unknown };
        if (!aiLimiter.allow(client)) return fail("rate_limited", "debate rate limit");
        try {
          const d = debates.start({ topic: body.topic, cwd: sessions.resolveCwd(body.cwd), participants: body.participants, rounds: body.rounds, moderator: body.moderator });
          supervisor.log("action", null, "human", `토론 시작 ${d.id}: ${d.participants.map((p) => p.label).join(" · ")} — ${d.topic.split("\n")[0].slice(0, 60)}`);
          return json(201, { debate: d });
        } catch (e) {
          if (e instanceof RunnerError) throw e;
          return fail("bad_request", (e as Error).message);
        }
      }
      const debRoute = route.match(/^\/debates\/([A-Za-z0-9_-]{1,40})(?:\/(stop|post|prompt|apply))?$/);
      if (debRoute) {
        const [, id, action] = debRoute;
        try {
          if (!action && req.method === "GET") {
            const d = debates.get(id);
            return d ? json(200, { debate: d }) : fail("not_found", "그 토론이 없습니다");
          }
          if (action === "prompt" && req.method === "GET") return json(200, debates.prompt(id, url.searchParams.get("as")));
          if (action === "stop" && req.method === "POST") return json(200, { debate: debates.stop(id) });
          if (action === "post" && req.method === "POST") {
            const body = (await readJson(req, 64_000)) as { text?: unknown; as?: string | null; round?: unknown };
            const round = typeof body.round === "number" && Number.isInteger(body.round) ? body.round : null;
            return json(200, { debate: debates.post(id, typeof body.as === "string" ? body.as : null, body.text, round) });
          }
          if (action === "apply" && req.method === "POST") {
            // hand the conclusion to a writing session
            const d = debates.get(id);
            if (!d?.verdict) return fail("bad_request", "정리가 끝난 토론만 적용할 수 있습니다");
            const body = (await readJson(req, 4000)) as { preset?: string; worktree?: boolean };
            const preset = body.preset === "codex" || body.preset === "codex-write" || body.preset === "claude-print" || body.preset === "claude" ? body.preset : "claude";
            const msg = `토론(${d.participants.map((p) => p.label).join(", ")})의 결론을 적용합니다. 주제: ${d.topic.split("\n")[0].slice(0, 200)}`;
            const full = `${msg}\n\n## 토론 정리\n${d.verdict}\n\n'바로 할 일'을 하고, 끝나면 무엇을 바꿨는지와 확인한 것을 짧게 보고하세요.`;
            const interactive = preset === "claude" || preset === "codex";
            if (interactive) {
              const dir = path.join(d.cwd, ".devhub", "takeover");
              fs.mkdirSync(dir, { recursive: true });
              if (!fs.existsSync(path.join(dir, ".gitignore"))) fs.writeFileSync(path.join(dir, ".gitignore"), "*\n");
              fs.writeFileSync(path.join(dir, `debate-${d.id}.md`), full);
            }
            const r = startSession(
              {
                preset,
                cwd: d.cwd,
                name: `토론 적용 · ${d.topic.split("\n")[0].slice(0, 30)}`,
                goal: d.topic.split("\n")[0].slice(0, 200),
                ...(interactive ? { initialMessage: `${msg}. 먼저 .devhub/takeover/debate-${d.id}.md 를 끝까지 읽고 거기 적힌 바로 할 일을 하세요.` } : { prompt: full }),
                tags: ["debate", `debate:${d.id}`],
                worktree: body.worktree === true,
              },
              "human",
              `토론 적용 ${d.id}`,
            );
            if ("overlaps" in r) {
              const { status, ...info } = errorInfo("folder_busy", overlapMessage(r.overlaps));
              return json(status, { ...info, overlaps: r.overlaps });
            }
            if ("queued" in r) return json(202, { queued: r.queued });
            broadcast({ type: "created", session: r.session });
            return json(201, { session: r.session });
          }
        } catch (e) {
          if (e instanceof RunnerError) throw e;
          return fail("bad_request", (e as Error).message);
        }
      }
      if (route === "/conversations" && req.method === "GET") {
        const cwd = url.searchParams.get("cwd");
        const all = listConversations({ cwd: cwd ? sessions.resolveCwd(cwd) : null, limit: Math.min(Number(url.searchParams.get("limit")) || 30, 100) });
        // only conversations in folders this runner may open
        const allowed = all.filter((c) => {
          try {
            sessions.resolveCwd(c.cwd);
            return true;
          } catch {
            return false;
          }
        });
        return json(200, { conversations: allowed });
      }
      const convRoute = route.match(/^\/conversations\/(claude|codex)\/([A-Za-z0-9-]{8,64})$/);
      if (convRoute && req.method === "GET") {
        const conv = findConversation(convRoute[1] as "claude" | "codex", convRoute[2]);
        if (!conv) return fail("not_found", "그 대화를 찾지 못했습니다");
        sessions.resolveCwd(conv.cwd); // only folders this runner may open
        return json(200, { conversation: conv, turns: conversationTurns(conv) });
      }
      if (route === "/takeover" && req.method === "POST") {
        const body = (await readJson(req, 16_000)) as { agent?: string; id?: string; target?: string; folder?: string; native?: boolean; note?: string; dryRun?: boolean; worktree?: boolean };
        if ((body.agent !== "claude" && body.agent !== "codex") || typeof body.id !== "string") return fail("bad_request", "agent (claude|codex) and id required");
        const target = (TAKEOVER_TARGETS as readonly string[]).includes(body.target ?? "") ? (body.target as TakeoverTarget) : (body.agent as TakeoverTarget);
        const conv = findConversation(body.agent, body.id);
        if (!conv) return fail("not_found", "그 대화를 찾지 못했습니다");
        const folder = sessions.resolveCwd(typeof body.folder === "string" && body.folder.trim() ? body.folder : conv.cwd);
        const plan = planTakeover(conv, target, { stopAt: cfg.cwdRoot, folder, native: body.native !== false, note: clampString(body.note, 400) || null });
        if (body.dryRun === true) return json(200, { plan, brief: fs.readFileSync(plan.file, "utf8") });
        const r = startSession(
          {
            preset: plan.preset,
            cwd: plan.cwd,
            name: `이어받기 · ${clampString(conv.title || conv.firstPrompt, 40) || conv.id.slice(0, 8)}`,
            goal: conv.lastPrompt || conv.title || undefined,
            ...(plan.resume ? { resume: plan.resume } : {}),
            ...(plan.initialMessage ? { initialMessage: plan.initialMessage } : {}),
            ...(plan.prompt ? { prompt: plan.prompt } : {}),
            tags: ["takeover", `takeover:${conv.agent}:${conv.id.slice(0, 8)}`],
            worktree: body.worktree === true,
          },
          "human",
          `이어받기 ${conv.agent}→${target}`,
        );
        if ("overlaps" in r) {
          const { status, ...info } = errorInfo("folder_busy", overlapMessage(r.overlaps));
          return json(status, { ...info, overlaps: r.overlaps, plan });
        }
        if ("queued" in r) return json(202, { queued: r.queued, plan });
        broadcast({ type: "created", session: r.session });
        return json(201, { session: r.session, plan });
      }
      if (route === "/queue" && req.method === "GET") return json(200, { jobs: queue.list(), running: runningCount(), max: cfg.maxSessions });
      const queueRoute = route.match(/^\/queue\/([A-Za-z0-9_-]{1,64})\/cancel$/);
      if (queueRoute && req.method === "POST") {
        if (!queue.remove(queueRoute[1])) return fail("not_found", "대기열에 없습니다");
        supervisor.log("action", null, "human", `대기열에서 뺌: ${queueRoute[1]}`);
        return json(200, { jobs: queue.list() });
      }
      const wtRoute = route.match(/^\/worktrees\/([A-Za-z0-9_-]{1,64})\/(apply|merge|discard|branch|pr)$/);
      if (wtRoute && req.method === "POST") return json(200, { entry: settleWorktree(wtRoute[1], wtRoute[2] as "apply" | "merge" | "discard" | "branch" | "pr") });
      if (route === "/templates" && req.method === "GET") {
        const cwd = sessions.resolveCwd(url.searchParams.get("cwd") ?? undefined);
        const root = findTemplateRoot(cwd, cfg.cwdRoot);
        return json(200, { root, templates: root ? listTemplates(root) : [] });
      }
      if (route === "/templates" && req.method === "POST") {
        const body = (await readJson(req, 32_000)) as { cwd?: string; title?: string; prompt?: string; goal?: string; preset?: string };
        const cwd = sessions.resolveCwd(body.cwd);
        const root = findTemplateRoot(cwd, cfg.cwdRoot) ?? findHandoffRoot(cwd, cfg.cwdRoot) ?? cwd;
        const template = saveTemplate(root, body);
        supervisor.log("action", null, "human", `지시 템플릿 저장: ${template.title} @ ${root}`);
        return json(200, { root, template });
      }
      if (route === "/issue-watch" && req.method === "GET") return json(200, issueWatch.state());
      if (route === "/issue-watch" && req.method === "POST") {
        const body = (await readJson(req, 2000)) as { cwd?: string; label?: unknown; preset?: unknown };
        const w = issueWatch.add(sessions.resolveCwd(body.cwd), body.label, body.preset);
        supervisor.log("action", null, "human", `이슈 지켜보기: ${w.cwd} 라벨 ${w.label}`);
        void issueWatch.scan();
        return json(200, { watch: w, ...issueWatch.state() });
      }
      if (route === "/issue-watch/scan" && req.method === "POST") {
        const found = await issueWatch.scan();
        return json(200, { found, ...issueWatch.state() });
      }
      const iwRoute = route.match(/^\/issue-watch\/(watches|items)\/([A-Za-z0-9-]{1,40})\/(remove|approve|dismiss)$/);
      if (iwRoute && req.method === "POST") {
        const key = decodeURIComponent(iwRoute[2]);
        if (iwRoute[1] === "watches" && iwRoute[3] === "remove") issueWatch.remove(key);
        else if (iwRoute[1] === "items" && iwRoute[3] === "approve") {
          const item = issueWatch.approve(key);
          supervisor.log("action", item.sessionId, "human", `이슈 #${item.number} 승인해 시작`);
        } else if (iwRoute[1] === "items" && iwRoute[3] === "dismiss") issueWatch.dismiss(key);
        else return fail("not_found", "not found");
        return json(200, issueWatch.state());
      }
      if (route === "/issues" && req.method === "GET") {
        const cwd = sessions.resolveCwd(url.searchParams.get("cwd") ?? undefined);
        const issues = await listIssues(cwd);
        return json(200, { issues: issues.map((i) => ({ ...i, prompt: issuePrompt(i) })) });
      }
      if (route === "/handoffs/compact" && req.method === "POST") {
        const body = (await readJson(req, 4000)) as { cwd?: string; days?: number };
        const root = findHandoffRoot(sessions.resolveCwd(body.cwd), cfg.cwdRoot);
        if (!root) return fail("not_found", "이 폴더에는 인계 기록이 없습니다");
        const days = typeof body.days === "number" && body.days >= 1 ? Math.floor(body.days) : undefined;
        const done = compactHandoffs(root, days);
        if (done) supervisor.log("action", null, "human", `인계 기록 정리: ${done.folded}건을 하나로 묶음 @ ${root}`);
        return json(200, { folded: done?.folded ?? 0, projects: handoffProjects(root) });
      }
      const sessionRoute = route.match(/^\/sessions\/([A-Za-z0-9_-]{1,64})\/(input|kill|output|workspace|wrapup)$/);
      if (sessionRoute) {
        const [, id, action] = sessionRoute;
        const s = sessions.get(id);
        if (!s) return fail("session_not_found", "no such session");
        if (action === "output" && req.method === "GET") {
          const n = Math.max(1, Math.min(400, Number(url.searchParams.get("lines")) || 60));
          return json(200, { id, lines: sessions.tail(id, n) });
        }
        if (action === "workspace" && req.method === "GET") {
          return json(200, { info: { id, cwd: s.cwd, git: await gitSummary(s.cwd), activity: supervisor.activity(id) } });
        }
        if (action === "input" && req.method === "POST") {
          const body = (await readJson(req, 64_000)) as { data?: string };
          const data = clampString(body.data, 16_000);
          sessions.write(id, data);
          supervisor.noteHumanInput(id, data);
          supervisor.log("action", id, "human", `입력(HTTP) ${data.length}자`);
          return json(200, { ok: true });
        }
        if (action === "kill" && req.method === "POST") {
          sessions.kill(id);
          supervisor.noteHumanKill(id);
          supervisor.log("action", id, "human", "종료(HTTP)");
          return json(200, { ok: true });
        }
        if (action === "wrapup" && req.method === "POST") {
          if (s.status !== "running") return fail("bad_request", "session is not running");
          return json(200, wrapUp(id));
        }
      }
      if (route === "/chat" && req.method === "POST") {
        const body = (await readJson(req, 64_000)) as { text?: string; confirm?: boolean };
        const text = clampString(body.text, 4000).trim();
        if (!text) return fail("bad_request", "text required");
        if (chat.busy) return fail("busy", "chat busy");
        const turn = await chat.send(text, body.confirm === true);
        return json(200, { turn, history: chat.history() });
      }
      return fail("not_found", "not found");
    } catch (e) {
      const { status, ...body } = toErrorInfo(e, logInternal, [cfg.token]);
      return json(status, body);
    }
  };

  const server = http.createServer(handleHttp("local"));
  const tunnelServer = http.createServer(handleHttp("tunnel"));

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_MESSAGE });
  const handleUpgrade = (listener: Listener) => (req: http.IncomingMessage, socket: import("node:stream").Duplex, head: Buffer) => {
    // A client that drops mid-handshake (flaky phone network, killed tab) must not crash the runner.
    socket.on("error", () => socket.destroy());
    const url = new URL(req.url ?? "/", "http://localhost");
    if (listener === "local" && !hostAllowed(req.headers.host, allowedOrigins)) {
      socket.destroy();
      return;
    }
    if (url.pathname === `${API_PREFIX}/ws`) {
      if (!originAllowed(req.headers.origin)) {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req, listener));
      return;
    }
    const webAllowed = listener === "local" || tunnelWebAllowed(url.pathname);
    if (webTarget && webAllowed && !url.pathname.startsWith(API_PREFIX)) return proxyUpgrade(req, socket, head, webTarget);
    socket.destroy();
  };
  server.on("upgrade", handleUpgrade("local"));
  tunnelServer.on("upgrade", handleUpgrade("tunnel"));

  const greet = (state: ClientState) => {
    send(state, { type: "welcome", runner: runnerInfo });
    send(state, { type: "presets", presets: presetInfos() });
    send(state, { type: "sessions", sessions: sessions.list() });
    send(state, { type: "supervisor", config: supervisor.config() });
    send(state, { type: "tunnel", status: tunnel.status() });
    send(state, { type: "links", links: links.list() });
    send(state, { type: "events", events: supervisor.recentEvents(100) });
  };

  wss.on("connection", (ws: WebSocket, req: http.IncomingMessage, listener: Listener = "local") => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const client = keyFor(req, listener);
    if (lockout.isLocked(client)) return ws.close(4029, "locked out");
    if ([...clients].filter((c) => !c.authed).length >= MAX_PREAUTH_SOCKETS) return ws.close(1013, "too many pending connections");
    const state: ClientState = { ws, authed: false, attached: new Set(), client, listener, alive: true };
    clients.add(state);
    ws.on("pong", () => {
      state.alive = true;
    });
    const helloTimer = setTimeout(() => {
      if (!state.authed) ws.close(4008, "hello timeout");
    }, HELLO_TIMEOUT_MS);
    helloTimer.unref?.();
    const onAuthed = () => {
      clearTimeout(helloTimer);
      lockout.recordSuccess(client);
      greet(state);
      if (listener === "tunnel") refreshTunnel();
    };
    const token = url.searchParams.get("token");
    if (token !== null) {
      state.authed = tokenMatches(token, cfg.token);
      if (!state.authed) {
        authFailed(client);
        sendError(state, "auth_invalid", "invalid token");
        return ws.close(4001, "unauthorized");
      }
      onAuthed();
    }

    ws.on("message", (raw: Buffer) => {
      if (!state.authed && raw.length > MAX_PREAUTH_MESSAGE) return ws.close(1009, "message too large before authentication");
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        return sendError(state, "invalid_json", "invalid JSON");
      }
      if (msg.type === "hello") {
        state.authed = tokenMatches(msg.token, cfg.token);
        if (!state.authed) {
          const f = authFailed(client);
          sendError(state, f.locked ? "auth_locked" : "auth_invalid", f.locked ? "locked out" : "invalid token");
          return ws.close(4001, "unauthorized");
        }
        return onAuthed();
      }
      if (!state.authed) return sendError(state, "auth_required", "not authenticated");
      void handle(state, msg);
    });

    ws.on("close", () => {
      clearTimeout(helloTimer);
      clients.delete(state);
      if (listener === "tunnel") refreshTunnel();
    });
    ws.on("error", () => ws.terminate());
  });

  async function handle(state: ClientState, msg: ClientMessage): Promise<void> {
    try {
      switch (msg.type) {
        case "ping":
          return send(state, { type: "pong", t: typeof msg.t === "number" ? msg.t : Date.now() });
        case "list":
          return send(state, { type: "sessions", sessions: sessions.list() });
        case "presets":
          return send(state, { type: "presets", presets: presetInfos() });
        case "create": {
          const r = startSession(msg.req, "human", "관제");
          if ("overlaps" in r) {
            const { status: _status, error, ...rest } = errorInfo("folder_busy", overlapMessage(r.overlaps));
            void _status;
            return send(state, { type: "error", message: error, ...rest, overlaps: r.overlaps, ...(msg.reqId ? { reqId: msg.reqId } : {}) });
          }
          if ("queued" in r) return;
          state.attached.add(r.session.id);
          broadcast({ type: "created", session: r.session, reqId: msg.reqId });
          return;
        }
        case "attach": {
          if (!isSafeId(msg.id) || !sessions.get(msg.id)) return sendError(state, "session_not_found", `no session ${msg.id}`);
          state.attached.add(msg.id);
          return send(state, { type: "history", id: msg.id, data: sessions.history(msg.id) });
        }
        case "detach":
          if (isSafeId(msg.id)) state.attached.delete(msg.id);
          return;
        case "input": {
          const data = clampString(msg.data, 16_000);
          for (const id of msg.ids.filter(isSafeId)) {
            sessions.write(id, data);
            supervisor.noteHumanInput(id, data);
          }
          return;
        }
        case "resize": {
          if (!isSafeId(msg.id)) return;
          // A PC-mirrored session keeps the PC console's size; phones and browsers follow it instead.
          if (sessions.get(msg.id)?.tags.includes("pc") && msg.owner !== true) return;
          sessions.resize(msg.id, Number(msg.cols), Number(msg.rows));
          return;
        }
        case "kill":
          for (const id of msg.ids.filter(isSafeId)) {
            sessions.kill(id);
            supervisor.noteHumanKill(id);
            supervisor.log("action", id, "human", "세션 종료");
          }
          return;
        case "remove":
          for (const id of msg.ids.filter(isSafeId)) sessions.remove(id);
          return;
        case "set_goal":
          if (isSafeId(msg.id)) supervisor.setGoal(msg.id, clampString(msg.goal, 500) || null, "human");
          return;
        case "set_policy":
          if (isSafeId(msg.id) && isPolicy(msg.policy)) supervisor.setPolicy(msg.id, msg.policy, "human");
          return;
        case "suggestion":
          if (isSafeId(msg.id) && isSafeId(msg.suggestionId) && (msg.decision === "approve" || msg.decision === "dismiss" || msg.decision === "allow")) {
            supervisor.decide(msg.id, msg.suggestionId, msg.decision, "human");
          }
          return;
        case "events":
          return send(state, { type: "events", events: supervisor.recentEvents(msg.limit ?? 200) });
        case "supervisor":
          supervisor.setConfig({ enabled: msg.enabled, defaultPolicy: isPolicy(msg.defaultPolicy) ? msg.defaultPolicy : undefined }, "human");
          return;
        case "chat": {
          const text = clampString(msg.text, 4000).trim();
          if (!text) return sendError(state, "bad_request", "empty message");
          if (chat.busy) return sendError(state, "busy", "관제 AI가 아직 이전 요청을 처리 중입니다");
          broadcast({ type: "chat_status", busy: true });
          const history = chat.history();
          const userTurn = history[history.length - 1];
          void userTurn;
          const turn = await chat.send(text, msg.confirm === true);
          const all = chat.history();
          const mine = all[all.length - 2];
          if (mine) broadcast({ type: "chat", turn: mine });
          broadcast({ type: "chat", turn });
          broadcast({ type: "chat_status", busy: false });
          return;
        }
        case "chat_history":
          return send(state, { type: "chat_history", turns: chat.history(), busy: chat.busy });
        case "chat_reset":
          chat.reset();
          return broadcast({ type: "chat_history", turns: [], busy: false });
        case "tunnel": {
          if (msg.action === "start") {
            if (state.listener === "tunnel") return sendError(state, "remote_forbidden", "원격 터널은 PC에서만 열 수 있습니다");
            supervisor.log("action", null, "human", `원격 터널 시작 요청 (${msg.provider ?? "auto"})`);
            await tunnel.start(msg.provider);
          } else if (msg.action === "stop") {
            closeTunnel(state.listener === "tunnel" ? "원격 터널 종료(원격 기기에서)" : "원격 터널 종료", "human");
          }
          return send(state, { type: "tunnel", status: tunnel.status() });
        }
        case "refine": {
          const text = clampString(msg.text, 4000);
          if (!text.trim()) return sendError(state, "bad_request", "다듬을 지시가 비어 있습니다", msg.reqId);
          if (!aiLimiter.allow(state.client)) return sendError(state, "rate_limited", "모델 호출이 너무 잦습니다. 잠시 뒤 다시 시도하세요", msg.reqId);
          try {
            return send(state, { type: "refine", result: await refine(text, typeof msg.cwd === "string" ? msg.cwd : undefined), reqId: msg.reqId });
          } catch (e) {
            return sendThrown(state, e, msg.reqId);
          }
        }
        case "worklog":
          return send(state, { type: "worklog", entries: worklog.list(msg.limit ?? 100), reqId: msg.reqId });
        case "worklog_summarize": {
          if (!isSafeId(msg.id)) return;
          if (!aiLimiter.allow(state.client)) return sendError(state, "rate_limited", "모델 호출이 너무 잦습니다. 잠시 뒤 다시 시도하세요", msg.reqId);
          try {
            return send(state, { type: "worklog_entry", entry: await summarizeEntry(msg.id), reqId: msg.reqId });
          } catch (e) {
            return sendThrown(state, e, msg.reqId);
          }
        }
        case "products": {
          try {
            const r = await products.list(msg.refresh === true);
            return send(state, { type: "products", ...r, reqId: msg.reqId });
          } catch (e) {
            return sendThrown(state, e, msg.reqId);
          }
        }
        case "playbook":
          return send(state, { type: "playbook", entries: playbook.search(typeof msg.query === "string" ? msg.query.slice(0, 200) : "", 50), reqId: msg.reqId });
        case "playbook_save": {
          try {
            const id = typeof msg.id === "string" ? msg.id : undefined;
            return send(state, { type: "playbook_entry", entry: playbook.save(msg.entry, id), reqId: msg.reqId });
          } catch (e) {
            return sendThrown(state, e, msg.reqId);
          }
        }
        case "playbook_draft": {
          if (!isSafeId(msg.id)) return;
          const entry = worklog.get(msg.id);
          if (!entry) return sendError(state, "not_found", "작업 기록을 찾을 수 없습니다", msg.reqId);
          if (!aiLimiter.allow(state.client)) return sendError(state, "rate_limited", "모델 호출이 너무 잦습니다. 잠시 뒤 다시 시도하세요", msg.reqId);
          try {
            return send(state, { type: "playbook_draft", draft: await playbook.draftFrom(entry), reqId: msg.reqId });
          } catch (e) {
            return sendThrown(state, e, msg.reqId);
          }
        }
        case "product_update":
        case "product_ping":
        case "product_insight": {
          const target = typeof msg.path === "string" ? msg.path.slice(0, 1024) : "";
          if (msg.type !== "product_update" && !aiLimiter.allow(state.client)) return sendError(state, "rate_limited", "요청이 너무 잦습니다. 잠시 뒤 다시 시도하세요", msg.reqId);
          try {
            const product =
              msg.type === "product_update" ? await products.update(target, msg.patch ?? {}) : msg.type === "product_ping" ? await products.ping(target) : await products.insight(target);
            broadcast({ type: "product", product });
            return send(state, { type: "product", product, reqId: msg.reqId });
          } catch (e) {
            return sendThrown(state, e, msg.reqId);
          }
        }
        case "cross_review": {
          if (!isSafeId(msg.id)) return;
          try {
            const reviewer = msg.reviewer === "codex" || msg.reviewer === "claude" ? msg.reviewer : "auto";
            return send(state, { type: "worklog_entry", entry: await startReview(msg.id, reviewer, msg.mode === "challenge" ? "challenge" : "review"), reqId: msg.reqId });
          } catch (e) {
            return sendThrown(state, e, msg.reqId);
          }
        }
        case "fs": {
          try {
            return send(state, { type: "fs", listing: listFolder(cfg.cwdRoot, typeof msg.path === "string" ? msg.path.slice(0, 1024) : null, folderContext()), reqId: msg.reqId });
          } catch (e) {
            return sendThrown(state, e, msg.reqId);
          }
        }
        case "workspace": {
          if (!isSafeId(msg.id)) return;
          const s = sessions.get(msg.id);
          if (!s) return sendError(state, "session_not_found", `no session ${msg.id}`);
          const git = await gitSummary(s.cwd);
          return send(state, { type: "workspace", info: { id: s.id, cwd: s.cwd, git, activity: supervisor.activity(s.id) } });
        }
        default:
          return sendError(state, "unknown_message", "unknown message type");
      }
    } catch (e) {
      const reqId = msg.type === "create" ? msg.reqId : undefined;
      sendThrown(state, e, reqId);
    }
  }

  return {
    server,
    sessions,
    supervisor,
    tunnel,
    brain,
    /** Port of the tunnel-only listener (0 until listen() resolves). */
    tunnelPort: () => boundTunnelPort,
    listen: async () => {
      const port = await new Promise<number>((resolve) => {
        server.listen(cfg.port, cfg.host, () => {
          const addr = server.address();
          resolve(typeof addr === "object" && addr ? addr.port : cfg.port);
        });
      });
      boundPort = port;
      // Jobs that were waiting when the runner last stopped.
      if (queue.size) {
        supervisor.log("action", null, "system", `지난 실행에서 기다리던 작업 ${queue.size}개를 이어서 시작합니다`);
        setTimeout(drainQueue, 500);
      }
      // The tunnel listener is loopback-only: only the local tunnel process connects to it.
      const bindTunnel = (p: number) =>
        new Promise<number>((resolve, reject) => {
          const onError = (e: Error) => reject(e);
          tunnelServer.once("error", onError);
          tunnelServer.listen(p, "127.0.0.1", () => {
            tunnelServer.off("error", onError);
            const addr = tunnelServer.address();
            resolve(typeof addr === "object" && addr ? addr.port : p);
          });
        });
      try {
        boundTunnelPort = await bindTunnel(cfg.tunnelPort);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE" || cfg.tunnelPort === 0) throw e;
        supervisor.log("warn", null, "system", `터널 전용 포트 ${cfg.tunnelPort} 사용 중, 빈 포트로 대신 엽니다`);
        boundTunnelPort = await bindTunnel(0);
      }
      return port;
    },
    /** Run one auto-close tick now (tests use this with an explicit clock). */
    tickTunnel,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(heartbeat);
        if (digestTimer) clearInterval(digestTimer);
        if (briefingTimer) clearTimeout(briefingTimer);
        for (const t of limitTimers.values()) clearTimeout(t);
        for (const t of budgetTimers.values()) clearInterval(t);
        supervisor.stop();
        insight?.close();
        alerts.close();
        duet.close();
        doctor.stop();
        issueWatch.stop();
        links.close();
        tunnel.stop();
        sessions.killAll();
        for (const c of clients) c.ws.close();
        wss.close();
        tunnelServer.close();
        server.close(() => resolve());
      }),
  };
}
