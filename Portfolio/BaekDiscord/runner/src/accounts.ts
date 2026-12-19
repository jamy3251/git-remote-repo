/**
 * Per-person access to the runner, and read-only share links.
 *
 * Until now one RUNNER_TOKEN gave whoever held it everything. Accounts give each person their own token
 * with a level (보기 / 입력 / 실행 / 관리), revocable on its own, and share links let a report, a briefing or
 * the team picture be read by someone without any token at all, until the link expires.
 *
 * Tokens are shown once and kept only as sha256 hashes; list() and get() never return them.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { RunnerError } from "./errors.js";

export type AccessLevel = "read" | "input" | "run" | "admin";
export const LEVELS: AccessLevel[] = ["read", "input", "run", "admin"];
export const LEVEL_LABEL: Record<AccessLevel, string> = { read: "보기", input: "입력", run: "실행", admin: "관리" };
const rank = (l: AccessLevel) => LEVELS.indexOf(l);

export interface Account {
  id: string;
  name: string;
  level: AccessLevel;
  note: string;
  createdAt: number;
  createdBy: string;
  lastUsedAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
  /** A guest's one project folder: they reach nothing outside it, and in it only what GUEST_RULES lists. */
  scope?: string | null;
  /** First 8 characters of the token, so a person can tell their tokens apart. */
  prefix: string;
}

interface StoredAccount extends Account {
  tokenHash: string;
  /** A guest's second token, for their own AI: whoever holds it is an AI and can never vote. */
  aiHash?: string;
}

const DAY = 86_400_000;
const USE_WRITE_MS = 60_000;
export const TOKEN_PREFIX = "dh_";
const AI_PREFIX = "dh_ai_";

export const hashToken = (t: string) => crypto.createHash("sha256").update(t, "utf8").digest("hex");
const sameHash = (a: string, b: string) => {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};
const newId = (p: string) => `${p}-${crypto.randomBytes(6).toString("base64url").replace(/[^a-z0-9]/gi, "").toLowerCase().padEnd(8, "0").slice(0, 8)}`;

function readJson<T>(file: string, empty: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return empty;
  }
}
function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
}

const isLevel = (l: unknown): l is AccessLevel => typeof l === "string" && (LEVELS as string[]).includes(l);
const publicOf = ({ tokenHash: _h, aiHash: _a, ...a }: StoredAccount): Account => a;

export class AccountBook {
  constructor(
    private file: string,
    private clock: () => number = Date.now,
  ) {}

  private read(): StoredAccount[] {
    return readJson<{ accounts?: StoredAccount[] }>(this.file, {}).accounts ?? [];
  }
  private save(all: StoredAccount[]): void {
    writeJson(this.file, { accounts: all });
  }
  private find(all: StoredAccount[], id: string): StoredAccount {
    const a = all.find((x) => x.id === id);
    if (!a) throw new RunnerError("not_found", "그 계정이 없습니다");
    return a;
  }

  create(input: { name?: unknown; level?: unknown; days?: unknown; note?: unknown; scope?: string | null }, by: string): { account: Account; token: string; aiToken: string | null } {
    const name = String(input.name ?? "").trim();
    if (!name || name.length > 60) throw new RunnerError("bad_request", "이름은 1~60자입니다");
    if (!isLevel(input.level)) throw new RunnerError("bad_request", "권한은 read·input·run·admin 중 하나입니다");
    // Records are signed with the name, so two live accounts cannot share one.
    if (this.read().some((a) => !a.revokedAt && a.name.toLowerCase() === name.toLowerCase())) throw new RunnerError("bad_request", `${name} 이름의 계정이 이미 있습니다. 거둬들인 뒤 다시 만드세요`);
    const days = input.days === undefined || input.days === null || input.days === "" ? null : Number(input.days);
    if (days !== null && (!Number.isFinite(days) || days <= 0 || days > 3650)) throw new RunnerError("bad_request", "기한은 1~3650일입니다");
    const now = this.clock();
    const token = TOKEN_PREFIX + crypto.randomBytes(32).toString("base64url");
    const aiToken = input.scope ? AI_PREFIX + crypto.randomBytes(32).toString("base64url") : null;
    const stored: StoredAccount = {
      id: newId("ac"),
      name,
      level: input.level,
      note: String(input.note ?? "").trim().slice(0, 200),
      createdAt: now,
      createdBy: String(by ?? "").slice(0, 60),
      lastUsedAt: null,
      expiresAt: days === null ? null : now + days * DAY,
      revokedAt: null,
      scope: input.scope ?? null,
      prefix: token.slice(0, 8),
      tokenHash: hashToken(token),
      ...(aiToken ? { aiHash: hashToken(aiToken) } : {}),
    };
    const all = this.read();
    all.push(stored);
    this.save(all);
    return { account: publicOf(stored), token, aiToken };
  }

  /** The account a token belongs to, or null (unknown, revoked, expired, not an account token). */
  verify(token: string | null | undefined): (Account & { ai: boolean }) | null {
    if (!token || !token.startsWith(TOKEN_PREFIX) || token.length > 200) return null;
    const h = hashToken(token);
    const all = this.read();
    const now = this.clock();
    const ai = token.startsWith(AI_PREFIX);
    const a = all.find((x) => sameHash((ai ? x.aiHash : x.tokenHash) ?? "", h));
    if (!a || a.revokedAt || (a.expiresAt !== null && a.expiresAt <= now)) return null;
    // A request every second must not mean a file write every second.
    if (!a.lastUsedAt || now - a.lastUsedAt >= USE_WRITE_MS) {
      a.lastUsedAt = now;
      this.save(all);
    }
    return { ...publicOf(a), ai };
  }

  /** Guests of a project who can still come in. */
  guests(root: string): Account[] {
    const key = path.resolve(root).toLowerCase();
    const now = this.clock();
    return this.list().filter((a) => a.scope && path.resolve(a.scope).toLowerCase() === key && !a.revokedAt && (a.expiresAt === null || a.expiresAt > now));
  }

  list(): Account[] {
    return this.read().map(publicOf);
  }
  get(id: string): Account | null {
    const a = this.read().find((x) => x.id === id);
    return a ? publicOf(a) : null;
  }
  revoke(id: string): Account {
    const all = this.read();
    const a = this.find(all, id);
    if (!a.revokedAt) a.revokedAt = this.clock();
    this.save(all);
    return publicOf(a);
  }
  setLevel(id: string, level: unknown): Account {
    if (!isLevel(level)) throw new RunnerError("bad_request", "권한은 read·input·run·admin 중 하나입니다");
    const all = this.read();
    const a = this.find(all, id);
    a.level = level;
    this.save(all);
    return publicOf(a);
  }
  remove(id: string): void {
    const all = this.read();
    this.find(all, id);
    this.save(all.filter((x) => x.id !== id));
  }
}

/* ----------------------------------------------------------------------------------------------------------
 * What each level may do. HTTP rules match "METHOD route" (route without the /runner prefix); websocket rules
 * match the message type. The first matching rule wins; an unmatched GET needs "read", anything else unmatched
 * needs "admin" (default deny for new write routes).
 * -------------------------------------------------------------------------------------------------------- */

export interface AccessRule {
  method: string; // "GET" | "POST" | "PUT" | "DELETE" | "*"
  route: RegExp;
  min: AccessLevel;
  why: string;
}

export const HTTP_RULES: AccessRule[] = [
  // Secrets and access itself.
  { method: "*", route: /^\/accounts(\/|$)/, min: "admin", why: "계정·토큰 관리" },
  { method: "*", route: /^\/shares(\/|$)/, min: "admin", why: "공유 링크 관리" },
  { method: "*", route: /^\/mcp\/key(\/|$)/, min: "admin", why: "MCP 키" },
  { method: "*", route: /^\/(mcp|a2a|hooks)$/, min: "admin", why: "다른 프로그램의 입구" },
  { method: "*", route: /^\/tunnel$/, min: "admin", why: "원격 접속 주소" },
  { method: "*", route: /^\/notify(\/|$)/, min: "admin", why: "알림 설정·발송" },
  { method: "*", route: /^\/cacaotalk\//, min: "admin", why: "메신저 연동" },
  { method: "GET", route: /^\/cacao$/, min: "admin", why: "메신저 연동 설정" },
  // Every Claude Code and Codex conversation of the person whose PC this is, whole: never a teammate's to read.
  { method: "*", route: /^\/(conversations|outside)(\/|$)/, min: "admin", why: "이 PC 주인의 대화 기록" },
  { method: "*", route: /^\/agents(\/|$)/, min: "admin", why: "외부 에이전트 키" },
  { method: "*", route: /^\/issue-watch(\/(watches|items).*)?$/, min: "admin", why: "이슈 감시 설정" },
  { method: "POST", route: /^\/team\/members$/, min: "admin", why: "팀원 추가" },
  { method: "POST", route: /^\/team\/members\/[^/]+\/(remove|contact|send)$/, min: "admin", why: "팀원 삭제·연락처·직접 발송" },
  { method: "*", route: /^\/control\/(freeze|resume|stop-all|budget)$/, min: "admin", why: "총괄 통제" },
  { method: "POST", route: /^\/governance$/, min: "admin", why: "저장소 규칙" },
  { method: "PUT", route: /^\/governance$/, min: "admin", why: "저장소 규칙" },
  { method: "POST", route: /^\/usage\/(limits|calibrate)$/, min: "admin", why: "사용 한도" },
  { method: "POST", route: /^\/skills\/(import|share)$/, min: "admin", why: "스킬 들여오기·내보내기" },
  { method: "POST", route: /^\/issue-watch\/scan$/, min: "run", why: "이슈 확인" },

  // Talking to what already runs.
  { method: "POST", route: /^\/sessions\/[A-Za-z0-9_-]+\/input$/, min: "input", why: "세션에 입력" },
  // The control chat can start sessions, change policies and run fixes for whoever talks to it: owner-level until its tools are filtered by level.
  { method: "POST", route: /^\/chat$/, min: "admin", why: "관제 대화(세션 시작·정책 변경 도구를 씀)" },
  { method: "POST", route: /^\/alerts\/ack$/, min: "input", why: "알림 확인" },
  { method: "POST", route: /^\/library$/, min: "run", why: "자료 넣기" },
  { method: "POST", route: /^\/room\/say$/, min: "input", why: "방에서 말하기" },
  { method: "POST", route: /^\/room\/ask$/, min: "run", why: "방에서 AI에게 묻기" },
  // 같은 그림 (picture.ts): everyone on the team votes, answers and speaks; changing the charter alone is admin.
  { method: "POST", route: /^\/trouble(\/|$)/, min: "input", why: "트러블슈팅 노트" },
  { method: "POST", route: /^\/sidework\/settings$/, min: "admin", why: "남는 토큰 쓰기 켜기" },
  { method: "POST", route: /^\/(structure|sidework)(\/|$)/, min: "run", why: "구조 맞추기·보조 업무" },
  { method: "POST", route: /^\/shelves(\/|$)/, min: "run", why: "서가 정리" },
  // A device runs commands on someone's machine: registering it is the owner's call; its jobs and logs, people who run work.
  { method: "POST", route: /^\/nodes(\/[^/]+\/revoke)?$/, min: "admin", why: "남는 기기 등록" },
  { method: "POST", route: /^\/nodes\/jobs(\/|$)/, min: "run", why: "남는 기기에 맡기기" },
  { method: "PUT", route: /^\/charter$/, min: "admin", why: "기획 기준 직접 변경" },
  { method: "POST", route: /^\/agenda\/[^/]+\/(vote|say|option)$/, min: "input", why: "투표·의견" },
  { method: "POST", route: /^\/sync\/[^/]+\/answer$/, min: "input", why: "생각 맞추기 답" },
  { method: "POST", route: /^\/debates\/[^/]+\/(post|say)$/, min: "input", why: "토론 참여" },
  { method: "POST", route: /^\/(charter\/preview|align|agenda|sync)(\/|$)/, min: "run", why: "기준 점검·안건" },
  { method: "POST", route: /^\/(crew\/say|pm\/ask|agent\/ask)$/, min: "input", why: "대화" },
  { method: "POST", route: /^\/reports\/[^/]+\/review$/, min: "input", why: "보고서 동의·의견" },
  { method: "POST", route: /^\/inbox(\/.*)?$/, min: "input", why: "결재함 처리" },
  { method: "POST", route: /^\/duet\/checkpoints\/[^/]+(\/.*)?$/, min: "input", why: "확인 지점 처리" },
  { method: "POST", route: /^\/team\/members\/[^/]+\/step$/, min: "input", why: "합류 단계 표시" },

  // Starting and stopping work.
  { method: "POST", route: /^\/sessions$/, min: "run", why: "세션 시작" },
  { method: "POST", route: /^\/sessions\/[A-Za-z0-9_-]+\/(kill|wrapup|workspace)$/, min: "run", why: "세션 멈춤·정리" },
  { method: "*", route: /^\/(duet|crew|queue|worktrees|links|debates|handoffs|previews|minutes|research|story|patrol|doctor|takeover|compile|refine|templates|where|pm|knowledge|skills|reports|usage|team\/pulse|modelpick|strengths|asks|webai)(\/|$)/, min: "run", why: "작업 실행" },
  { method: "POST", route: /^\/team\/members\/[^/]+\/(write|onboarding)$/, min: "run", why: "합류 안내 쓰기" },
];

/**
 * All a guest (an account with a scope) may ask for. Default deny, whatever the level: a guest is a friend on
 * someone else's PC, so nothing here reads another project, starts or types into a session, or runs a command.
 * The server forces cwd/root to the guest's folder before any of these run.
 */
const GUEST_RULES: Array<[string, RegExp]> = [
  ["GET", /^\/(me|repos|room|charter|align|agenda|sync|trouble|debates|team\/pulse)$/],
  ["GET", /^\/agenda\/ag-[a-z0-9]{8}$/],
  ["GET", /^\/trouble\/[a-z0-9-]{1,40}$/],
  ["GET", /^\/debates\/[A-Za-z0-9_-]{1,40}$/],
  ["POST", /^\/room\/(say|ask)$/],
  ["POST", /^\/(align|agenda|agenda\/draft|sync|trouble)$/],
  ["POST", /^\/agenda\/ag-[a-z0-9]{8}\/(vote|say|option)$/],
  ["POST", /^\/sync\/sy-[a-z0-9]{8}\/(answer|compare)$/],
  ["POST", /^\/trouble\/[a-z0-9-]{1,40}\/(reply|solve|reopen)$/],
  ["POST", /^\/debates\/[A-Za-z0-9_-]{1,40}\/(post|say)$/],
  ["POST", /^\/mcp$/],
  ["DELETE", /^\/mcp$/],
];
/** Routes a guest can use that spend the host's AI tokens. */
export const GUEST_SPENDS = /^\/(room\/ask|align|agenda\/draft|sync\/sy-[a-z0-9]{8}\/compare)$/;
export const guestAllowed = (method: string, route: string): boolean => GUEST_RULES.some(([m, r]) => m === method.toUpperCase() && r.test(route));

export const WS_RULES: Record<string, AccessLevel> = {
  hello: "read",
  ping: "read",
  list: "read",
  attach: "read",
  detach: "read",
  events: "read",
  fs: "read",
  presets: "read",
  products: "read",
  worklog: "read",
  // Sets the control AI's switch and default policy ("auto" approves permission questions): never below admin.
  supervisor: "admin",
  playbook: "read",
  chat_history: "read",
  input: "input",
  resize: "input",
  chat: "admin",
  chat_reset: "admin",
  // "allow" adds to the permanent allow list.
  suggestion: "admin",
  create: "run",
  kill: "run",
  remove: "run",
  workspace: "run",
  cross_review: "run",
  refine: "run",
  worklog_summarize: "run",
  playbook_draft: "run",
  playbook_save: "run",
  product_update: "run",
  product_ping: "run",
  product_insight: "run",
  set_goal: "run",
  set_policy: "admin",
  tunnel: "admin",
};

/** The level a request needs. */
export function needed(method: string, route: string, viaWs = false): AccessLevel {
  if (viaWs) return WS_RULES[route] ?? "admin";
  const m = method.toUpperCase();
  const r = route.split("?")[0].replace(/^\/runner(?=\/)/, "") || "/";
  for (const rule of HTTP_RULES) {
    if ((rule.method === "*" || rule.method === m) && rule.route.test(r)) {
      // A rule for work still lets anyone with "read" look at it.
      if (m === "GET" && rule.min !== "admin") return "read";
      return rule.min;
    }
  }
  return m === "GET" || m === "HEAD" ? "read" : "admin";
}

export function allowed(level: AccessLevel, method: string, route: string, viaWs = false): boolean {
  return rank(level) >= rank(needed(method, route, viaWs));
}

/* ----------------------------------------------------------------------------------------------------------
 * Share links
 * -------------------------------------------------------------------------------------------------------- */

export type ShareKind = "report" | "briefing" | "team-now" | "wiki" | "handoff";
export const SHARE_KINDS: ShareKind[] = ["report", "briefing", "team-now", "wiki", "handoff"];
export const SHARE_DEFAULT_HOURS = 72;
export const SHARE_MAX_DAYS = 30;

export interface Share {
  id: string;
  kind: ShareKind;
  root: string;
  ref: string;
  title: string;
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  views: number;
  lastViewedAt: number | null;
}
interface StoredShare extends Share {
  tokenHash: string;
}
const publicShare = ({ tokenHash: _h, ...s }: StoredShare): Share => s;

export class ShareBook {
  constructor(
    private file: string,
    private clock: () => number = Date.now,
  ) {}

  private read(): StoredShare[] {
    return readJson<{ shares?: StoredShare[] }>(this.file, {}).shares ?? [];
  }
  private save(all: StoredShare[]): void {
    writeJson(this.file, { shares: all });
  }

  create(input: { kind?: unknown; root?: unknown; ref?: unknown; title?: unknown; hours?: unknown }, by: string): { share: Share; token: string; path: string } {
    if (typeof input.kind !== "string" || !(SHARE_KINDS as string[]).includes(input.kind)) throw new RunnerError("bad_request", `공유할 것은 ${SHARE_KINDS.join("·")} 중 하나입니다`);
    const root = String(input.root ?? "").trim();
    if (!root) throw new RunnerError("bad_request", "프로젝트 폴더가 필요합니다");
    const hours = input.hours === undefined || input.hours === null || input.hours === "" ? SHARE_DEFAULT_HOURS : Number(input.hours);
    if (!Number.isFinite(hours) || hours <= 0 || hours > SHARE_MAX_DAYS * 24) throw new RunnerError("bad_request", `기한은 ${SHARE_MAX_DAYS}일까지입니다`);
    const now = this.clock();
    const token = crypto.randomBytes(24).toString("base64url");
    const stored: StoredShare = {
      id: newId("sh"),
      kind: input.kind as ShareKind,
      root,
      ref: String(input.ref ?? "").slice(0, 200),
      title: String(input.title ?? "").trim().slice(0, 120) || input.kind,
      createdBy: String(by ?? "").slice(0, 60),
      createdAt: now,
      expiresAt: now + hours * 3_600_000,
      revokedAt: null,
      views: 0,
      lastViewedAt: null,
      tokenHash: hashToken(token),
    };
    const all = this.read();
    all.push(stored);
    this.save(all);
    return { share: publicShare(stored), token, path: `/share/${token}` };
  }

  /** The share behind a link, counting the view; null when unknown, expired or revoked. */
  open(token: string | null | undefined): Share | null {
    if (!token || !/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
    const h = hashToken(token);
    const all = this.read();
    const s = all.find((x) => sameHash(x.tokenHash, h));
    const now = this.clock();
    if (!s || s.revokedAt || s.expiresAt <= now) return null;
    s.views++;
    s.lastViewedAt = now;
    this.save(all);
    return publicShare(s);
  }

  list(root?: string): Share[] {
    const key = root ? path.resolve(root).toLowerCase() : null;
    return this.read()
      .filter((s) => !key || path.resolve(s.root).toLowerCase() === key)
      .map(publicShare)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  revoke(id: string): Share {
    const all = this.read();
    const s = all.find((x) => x.id === id);
    if (!s) throw new RunnerError("not_found", "그 공유 링크가 없습니다");
    if (!s.revokedAt) s.revokedAt = this.clock();
    this.save(all);
    return publicShare(s);
  }
}

/* ----------------------------------------------------------------------------------------------------------
 * The shared page
 * -------------------------------------------------------------------------------------------------------- */

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Inline markdown on already-escaped text: `code`, **bold**, [text](http(s) link). */
function inline(escaped: string): string {
  return escaped
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)"]+)\)/g, (_m, t: string, u: string) => `<a href="${u}" rel="noopener noreferrer nofollow">${t}</a>`);
}

/** Headings, bullets, numbered lists, fenced code, paragraphs, http(s) links. Everything else is text. */
export function markdownToSafeHtml(md: string): string {
  const out: string[] = [];
  const lines = md.replace(/\r/g, "").split("\n");
  let list: "ul" | "ol" | null = null;
  let para: string[] = [];
  let code: string[] | null = null;
  const closeList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  const closePara = () => {
    if (para.length) out.push(`<p>${inline(escapeHtml(para.join(" ")))}</p>`);
    para = [];
  };
  for (const line of lines) {
    if (code) {
      if (/^```/.test(line)) {
        out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
        code = null;
      } else code.push(line);
      continue;
    }
    if (/^```/.test(line)) {
      closePara();
      closeList();
      code = [];
      continue;
    }
    const h = /^(#{1,4})\s+(.+)$/.exec(line);
    const ul = /^\s*[-*]\s+(.+)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (h) {
      closePara();
      closeList();
      const n = Math.min(h[1].length + 1, 4);
      out.push(`<h${n}>${inline(escapeHtml(h[2].trim()))}</h${n}>`);
    } else if (ul || ol) {
      closePara();
      const want = ul ? "ul" : "ol";
      if (list !== want) {
        closeList();
        out.push(`<${want}>`);
        list = want;
      }
      out.push(`<li>${inline(escapeHtml((ul ?? ol)![1]))}</li>`);
    } else if (!line.trim()) {
      closePara();
      closeList();
    } else {
      closeList();
      para.push(line.trim());
    }
  }
  if (code) out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
  closePara();
  closeList();
  return out.join("\n");
}

const stamp = (t: number) => {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** A standalone read-only page: no scripts, no outside files. bodyHtml must already be safe. */
export function shareHtml(title: string, bodyHtml: string, meta: { expiresAt: number; by?: string; project?: string }): string {
  const sub = [meta.project ? escapeHtml(meta.project) : "", meta.by ? `${escapeHtml(meta.by)} 공유` : "", `읽기 전용 공유 · ${stamp(meta.expiresAt)}까지`].filter(Boolean).join(" · ");
  return `<!DOCTYPE html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:dark;--bg:#111214;--fg:#e6e6e6;--mu:#9a9ca1;--bd:#2a2c30;--ac:#8fb4ff}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.65 system-ui,-apple-system,"Segoe UI","Apple SD Gothic Neo","Malgun Gothic",sans-serif}
main{max-width:760px;margin:0 auto;padding:28px 20px 60px}header{border-bottom:1px solid var(--bd);padding-bottom:12px;margin-bottom:18px}
h1{font-size:20px;margin:0 0 4px}.sub{color:var(--mu);font-size:12px}h2{font-size:17px;margin:22px 0 8px}h3,h4{font-size:15px;margin:18px 0 6px}
a{color:var(--ac)}code{font:13px ui-monospace,Consolas,monospace;background:#1b1c1f;padding:1px 4px;border-radius:3px}
pre{background:#1b1c1f;border:1px solid var(--bd);border-radius:6px;padding:10px;overflow:auto}pre code{background:none;padding:0}
ul,ol{padding-left:22px}footer{margin-top:40px;color:var(--mu);font-size:12px}
</style></head><body><main>
<header><h1>${escapeHtml(title)}</h1><div class="sub">${sub}</div></header>
${bodyHtml}
<footer>DevHub에서 공유한 읽기 전용 페이지입니다. 링크가 있으면 누구나 볼 수 있으니 필요한 사람에게만 전하세요.</footer>
</main></body></html>`;
}
