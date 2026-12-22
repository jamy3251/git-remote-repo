import fs from "node:fs";
import path from "node:path";
import { redactSecrets } from "./security.js";

/**
 * 에이전트 지도 (docs/designs/devhub-library-agents.md, 3절): who is working, on what (role), where
 * (claims and the files they touch), and what they say to each other.
 *
 * - Agents come from sessions the runner starts, crew members, duet errands and MCP callers.
 * - Hook tool events (PostToolUse) become each agent's recent actions and its "now" step.
 * - Claims never block: a claim on a path another agent holds is recorded and reported as a conflict,
 *   so the two can talk (tell) instead of one being refused.
 * - Claims and messages survive a runner restart (json file); actions are kept for the snapshot.
 */

export type AgentMapKind = "claude" | "codex" | "shell" | "local" | "web" | "custom";
export type AgentSource = "session" | "crew" | "duet" | "mcp";
export type ActionKind = "read" | "edit" | "write" | "run" | "search" | "web" | "other";
export type RelationKind = "tell" | "handoff" | "review" | "conflict" | "claim";

export interface AgentAction {
  at: number;
  kind: ActionKind;
  tool: string;
  path?: string;
  command?: string;
}

export interface MapAgent {
  id: string;
  name: string;
  kind: AgentMapKind;
  cwd: string;
  root: string;
  role: string | null;
  roleBy: string | null;
  by: string | null;
  source: AgentSource;
  startedAt: number;
  lastAt: number;
  endedAt: number | null;
  actions: AgentAction[];
}

export interface AgentClaim {
  agent: string;
  paths: string[];
  why: string;
  since: number;
  lastAt: number;
  ttlMin: number;
}

export interface AgentMessage {
  id: string;
  at: number;
  from: string;
  to: string;
  text: string;
  readBy: string[];
}

export interface AgentRelation {
  at: number;
  from: string;
  to: string;
  kind: RelationKind;
  text: string;
}

export interface ClaimConflict {
  agent: string;
  name: string;
  paths: string[];
  why: string;
  since: number;
}

export interface MapConflict {
  at: number;
  kind: "claim" | "edit";
  paths: string[];
  who: Array<{ agent: string; name: string; why: string | null }>;
}

export interface AgentCard {
  id: string;
  name: string;
  kind: AgentMapKind;
  root: string;
  role: string | null;
  by: string | null;
  source: AgentSource;
  status: "working" | "idle" | "ended";
  now: string | null;
  claims: Array<{ paths: string[]; why: string; since: number; expiresAt: number }>;
  actions: AgentAction[];
  unread: number;
  startedAt: number;
  lastAt: number;
}

export interface AgentSnapshot {
  at: number;
  agents: AgentCard[];
  conflicts: MapConflict[];
  relations: AgentRelation[];
}

const MAX_ACTIONS = 30;
const MAX_MESSAGES = 500;
const MAX_RELATIONS = 500;
const WORKING_MS = 2 * 60_000;
const ENDED_SHOWN_MS = 30 * 60_000;
const CONFLICT_SHOWN_MS = 30 * 60_000;
const EDIT_OVERLAP_MS = 15 * 60_000;
const SAVE_EVERY_MS = 5_000;

const norm = (p: string) => path.resolve(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const sameRoot = (a: string, b: string) => norm(a) === norm(b);

/** A path as the agent's project sees it: relative with forward slashes, or absolute when outside. */
export function relPath(root: string, p: string): string {
  const abs = path.isAbsolute(p) ? p : path.join(root, p);
  const rel = path.relative(root, abs).replace(/\\/g, "/");
  if (!rel) return ".";
  if (rel.startsWith("..") || path.isAbsolute(rel)) return path.resolve(abs).replace(/\\/g, "/");
  return rel;
}

/** Same file, or one is a folder holding the other ("." holds everything). Case-insensitive (Windows). */
export function pathsOverlap(a: string, b: string): boolean {
  const x = a.toLowerCase().replace(/\/+$/, "");
  const y = b.toLowerCase().replace(/\/+$/, "");
  if (x === y || x === "." || y === ".") return true;
  return x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
}

const READ_TOOLS = new Set(["Read", "NotebookRead", "read_file", "view"]);
const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "NotebookEdit", "str_replace", "edit_file"]);
const WRITE_TOOLS = new Set(["Write", "write_file", "create_file"]);
const RUN_TOOLS = new Set(["Bash", "PowerShell", "shell", "exec_command", "local_shell", "run_command"]);
const SEARCH_TOOLS = new Set(["Grep", "Glob", "LS", "search", "grep", "find"]);
const WEB_TOOLS = new Set(["WebFetch", "WebSearch", "web_search", "fetch"]);

const strOf = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** What one tool call did, in terms a person reads: kind, the file it touched, the command it ran. */
export function actionOf(root: string, tool: string, input: Record<string, unknown> | null, at: number): AgentAction {
  const i = input ?? {};
  const file = strOf(i.file_path) ?? strOf(i.notebook_path) ?? strOf(i.path);
  const cmd = Array.isArray(i.command) && i.command.every((x) => typeof x === "string") ? (i.command as string[]).join(" ") : strOf(i.command);
  const short = (c: string) => redactSecrets(c.replace(/\s+/g, " ")).slice(0, 120);
  if (READ_TOOLS.has(tool)) return { at, kind: "read", tool, ...(file ? { path: relPath(root, file) } : {}) };
  if (EDIT_TOOLS.has(tool)) return { at, kind: "edit", tool, ...(file ? { path: relPath(root, file) } : {}) };
  if (WRITE_TOOLS.has(tool)) return { at, kind: "write", tool, ...(file ? { path: relPath(root, file) } : {}) };
  // Codex's apply_patch carries the file names inside the patch text.
  const patch = strOf(i.patch) ?? strOf(i.input);
  if (tool === "apply_patch" && patch) {
    const m = /\*\*\* (?:Update|Add|Delete) File: (.+)/.exec(patch);
    return { at, kind: "edit", tool, ...(m ? { path: relPath(root, m[1].trim()) } : {}) };
  }
  if (RUN_TOOLS.has(tool) && cmd) return { at, kind: "run", tool, command: short(cmd) };
  if (SEARCH_TOOLS.has(tool)) {
    const where = file ?? strOf(i.pattern);
    return { at, kind: "search", tool, ...(file ? { path: relPath(root, file) } : where ? { command: short(where) } : {}) };
  }
  if (WEB_TOOLS.has(tool)) {
    const u = strOf(i.url) ?? strOf(i.query);
    return { at, kind: "web", tool, ...(u ? { command: short(u) } : {}) };
  }
  if (cmd) return { at, kind: "run", tool, command: short(cmd) };
  return { at, kind: "other", tool, ...(file ? { path: relPath(root, file) } : {}) };
}

const VERB: Record<ActionKind, string> = { read: "읽는 중", edit: "고치는 중", write: "쓰는 중", run: "실행 중", search: "찾는 중", web: "웹에서 찾는 중", other: "작업 중" };

/** The step a person sees for an action: "web/components/cart.tsx 고치는 중", "npm test 실행 중". */
export function stepText(a: AgentAction): string {
  const what = a.path ?? a.command ?? a.tool;
  return `${what} ${VERB[a.kind]}`;
}

interface Stored {
  agents: MapAgent[];
  claims: AgentClaim[];
  messages: AgentMessage[];
  relations: AgentRelation[];
  conflicts: MapConflict[];
}

export interface UpsertAgent {
  id: string;
  name: string;
  kind: AgentMapKind;
  cwd: string;
  root: string;
  role?: string | null;
  by?: string | null;
  source: AgentSource;
}

export class AgentMap {
  private s: Stored = { agents: [], claims: [], messages: [], relations: [], conflicts: [] };
  private savedAt = 0;
  private dirty = false;
  private seq = 0;

  constructor(
    private readonly file: string | null,
    private readonly clock: () => number = Date.now,
  ) {
    if (file) {
      try {
        const j = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Stored>;
        this.s = { agents: j.agents ?? [], claims: j.claims ?? [], messages: j.messages ?? [], relations: j.relations ?? [], conflicts: j.conflicts ?? [] };
        // A restart ends every process the runner started; their claims stay until they expire.
        const now = this.clock();
        for (const a of this.s.agents) if (!a.endedAt && a.source !== "mcp") a.endedAt = now;
      } catch {
        /* first run or a broken file: start empty */
      }
    }
  }

  private save(force = true): void {
    this.dirty = true;
    if (!this.file) return;
    const now = this.clock();
    if (!force && now - this.savedAt < SAVE_EVERY_MS) return;
    this.flush();
  }

  /** Writes now (call on shutdown so throttled action updates are not lost). */
  flush(): void {
    if (!this.file || !this.dirty) return;
    this.savedAt = this.clock();
    this.dirty = false;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.s));
      fs.renameSync(tmp, this.file);
    } catch {
      /* state is still in memory */
    }
  }

  get(id: string): MapAgent | null {
    return this.s.agents.find((a) => a.id === id) ?? null;
  }

  /** An agent by id, or by name (case-insensitive, live ones first). */
  find(idOrName: string): MapAgent | null {
    const exact = this.get(idOrName);
    if (exact) return exact;
    const low = idOrName.trim().toLowerCase();
    const named = this.s.agents.filter((a) => a.name.toLowerCase() === low);
    return named.find((a) => !a.endedAt) ?? named[named.length - 1] ?? null;
  }

  upsertAgent(u: UpsertAgent): MapAgent {
    const now = this.clock();
    let a = this.get(u.id);
    if (!a) {
      a = { id: u.id, name: u.name.slice(0, 80), kind: u.kind, cwd: u.cwd, root: u.root, role: u.role?.slice(0, 200) ?? null, roleBy: u.role ? (u.by ?? null) : null, by: u.by ?? null, source: u.source, startedAt: now, lastAt: now, endedAt: null, actions: [] };
      this.s.agents.push(a);
    } else {
      Object.assign(a, { name: u.name.slice(0, 80), kind: u.kind, cwd: u.cwd, root: u.root, source: u.source, endedAt: null, lastAt: now });
      if (u.by !== undefined) a.by = u.by;
      if (u.role) {
        a.role = u.role.slice(0, 200);
        a.roleBy = u.by ?? a.roleBy;
      }
    }
    // Ended agents beyond a few hundred are history nobody reads.
    if (this.s.agents.length > 300) this.s.agents = this.s.agents.filter((x) => !x.endedAt || now - x.endedAt < 24 * 3_600_000).slice(-300);
    this.save();
    return a;
  }

  setRole(id: string, role: string, by: string): MapAgent | null {
    const a = this.get(id);
    if (!a) return null;
    a.role = role.trim().slice(0, 200) || null;
    a.roleBy = by;
    this.save();
    return a;
  }

  end(id: string): void {
    const a = this.get(id);
    if (!a || a.endedAt) return;
    a.endedAt = this.clock();
    this.s.claims = this.s.claims.filter((c) => c.agent !== id);
    this.save();
  }

  private liveClaims(now = this.clock()): AgentClaim[] {
    const before = this.s.claims.length;
    this.s.claims = this.s.claims.filter((c) => now - c.lastAt <= c.ttlMin * 60_000 && !this.get(c.agent)?.endedAt);
    if (this.s.claims.length !== before) this.dirty = true;
    return this.s.claims;
  }

  private relate(r: Omit<AgentRelation, "at">): void {
    this.s.relations.push({ at: this.clock(), ...r, text: r.text.slice(0, 300) });
    if (this.s.relations.length > MAX_RELATIONS) this.s.relations.splice(0, this.s.relations.length - MAX_RELATIONS);
  }

  private conflict(c: Omit<MapConflict, "at">): void {
    const now = this.clock();
    const key = (x: Omit<MapConflict, "at">) => `${x.kind}|${x.paths.join(",")}|${x.who.map((w) => w.agent).sort().join(",")}`;
    // The same two agents on the same path count once per ten minutes.
    if (this.s.conflicts.some((x) => now - x.at < 10 * 60_000 && key(x) === key(c))) return;
    this.s.conflicts.push({ at: now, ...c });
    if (this.s.conflicts.length > 200) this.s.conflicts.splice(0, this.s.conflicts.length - 200);
    this.relate({ from: c.who[0].agent, to: c.who[1]?.agent ?? "*", kind: "conflict", text: `${c.kind === "claim" ? "같은 곳 선점" : "같은 파일 수정"}: ${c.paths.join(", ")}` });
  }

  /** One hook tool event. Returns the action recorded (null for an unknown agent or no tool). */
  observe(id: string, event: { tool: string | null; input: Record<string, unknown> | null }): AgentAction | null {
    const a = this.get(id);
    if (!a || !event.tool) return null;
    const now = this.clock();
    const act = actionOf(a.root, event.tool, event.input, now);
    a.actions.push(act);
    if (a.actions.length > MAX_ACTIONS) a.actions.splice(0, a.actions.length - MAX_ACTIONS);
    a.lastAt = now;
    if (a.endedAt) a.endedAt = null;
    // Any activity keeps the agent's claims alive.
    for (const c of this.liveClaims(now)) if (c.agent === id) c.lastAt = now;
    if ((act.kind === "edit" || act.kind === "write") && act.path) {
      for (const c of this.liveClaims(now)) {
        if (c.agent === id || !this.same(c.agent, a)) continue;
        if (c.paths.some((p) => pathsOverlap(p, act.path!))) {
          const other = this.get(c.agent)!;
          this.conflict({ kind: "claim", paths: [act.path], who: [{ agent: id, name: a.name, why: null }, { agent: other.id, name: other.name, why: c.why }] });
        }
      }
      // Two agents editing the same file within a short time, claimed or not.
      for (const o of this.s.agents) {
        if (o.id === id || o.endedAt || !this.same(o.id, a)) continue;
        const hit = o.actions.find((x) => (x.kind === "edit" || x.kind === "write") && x.path && now - x.at < EDIT_OVERLAP_MS && x.path.toLowerCase() === act.path!.toLowerCase());
        if (hit) this.conflict({ kind: "edit", paths: [act.path], who: [{ agent: id, name: a.name, why: null }, { agent: o.id, name: o.name, why: null }] });
      }
    }
    this.save(false);
    return act;
  }

  private same(otherId: string, a: MapAgent): boolean {
    const o = this.get(otherId);
    return !!o && sameRoot(o.root, a.root);
  }

  /** The step the agent is on, from its last action (null when it has done nothing yet). */
  now(id: string): string | null {
    const a = this.get(id);
    const last = a?.actions[a.actions.length - 1];
    return last ? stepText(last) : null;
  }

  claim(id: string, paths: string[], why: string, ttlMin = 30): { ok: boolean; conflicts: ClaimConflict[] } {
    const a = this.get(id);
    if (!a) return { ok: false, conflicts: [] };
    const now = this.clock();
    const ps = [...new Set(paths.map((p) => relPath(a.root, String(p).trim())).filter((p) => p))].slice(0, 50);
    if (!ps.length) return { ok: false, conflicts: [] };
    const conflicts: ClaimConflict[] = [];
    for (const c of this.liveClaims(now)) {
      if (c.agent === id || !this.same(c.agent, a)) continue;
      const hit = c.paths.filter((p) => ps.some((q) => pathsOverlap(p, q)));
      if (!hit.length) continue;
      const other = this.get(c.agent)!;
      conflicts.push({ agent: other.id, name: other.name, paths: hit, why: c.why, since: c.since });
      this.conflict({ kind: "claim", paths: hit, who: [{ agent: id, name: a.name, why: why || null }, { agent: other.id, name: other.name, why: c.why }] });
    }
    const mine = this.s.claims.find((c) => c.agent === id);
    const ttl = Math.min(Math.max(Math.round(ttlMin) || 30, 5), 240);
    if (mine) {
      mine.paths = [...new Set([...mine.paths, ...ps])].slice(0, 50);
      mine.why = why.slice(0, 200) || mine.why;
      mine.lastAt = now;
      mine.ttlMin = ttl;
    } else this.s.claims.push({ agent: id, paths: ps, why: why.slice(0, 200), since: now, lastAt: now, ttlMin: ttl });
    a.lastAt = now;
    this.relate({ from: id, to: "*", kind: "claim", text: `${ps.join(", ")} 맡음${why ? `: ${why}` : ""}` });
    this.save();
    return { ok: true, conflicts };
  }

  /** Lets go of some paths, or all of them. Returns what is still held. */
  release(id: string, paths?: string[]): string[] {
    const a = this.get(id);
    const mine = this.s.claims.find((c) => c.agent === id);
    if (!a || !mine) return [];
    if (!paths?.length) this.s.claims = this.s.claims.filter((c) => c !== mine);
    else {
      const drop = paths.map((p) => relPath(a.root, p).toLowerCase());
      mine.paths = mine.paths.filter((p) => !drop.includes(p.toLowerCase()));
      if (!mine.paths.length) this.s.claims = this.s.claims.filter((c) => c !== mine);
    }
    this.save();
    return this.s.claims.find((c) => c.agent === id)?.paths ?? [];
  }

  /** Leaves a message for an agent (by id or name) or for everyone in the same project ("*"). */
  tell(from: string, to: string, text: string): AgentMessage | null {
    const f = this.get(from);
    const body = text.trim().slice(0, 2000);
    if (!f || !body) return null;
    let target = "*";
    if (to.trim() !== "*") {
      const t = this.find(to);
      if (!t) return null;
      target = t.id;
    }
    const m: AgentMessage = { id: `m${this.clock().toString(36)}${(this.seq++).toString(36)}`, at: this.clock(), from, to: target, text: redactSecrets(body), readBy: [] };
    this.s.messages.push(m);
    if (this.s.messages.length > MAX_MESSAGES) this.s.messages.splice(0, this.s.messages.length - MAX_MESSAGES);
    this.relate({ from, to: target, kind: "tell", text: m.text });
    this.save();
    return m;
  }

  /** A handoff, review request or other link made elsewhere (crew, reports), on the same timeline. */
  note(from: string, to: string, kind: Exclude<RelationKind, "tell" | "conflict" | "claim">, text: string): void {
    this.relate({ from, to, kind, text });
    this.save();
  }

  private addressedTo(m: AgentMessage, a: MapAgent): boolean {
    if (m.from === a.id) return false;
    if (m.to === a.id) return true;
    const f = this.get(m.from);
    return m.to === "*" && !!f && sameRoot(f.root, a.root);
  }

  unreadCount(id: string): number {
    const a = this.get(id);
    return a ? this.s.messages.filter((m) => this.addressedTo(m, a) && !m.readBy.includes(id)).length : 0;
  }

  /** Marks a message read for an agent: it was typed into its session, so its inbox need not show it again. */
  markRead(messageId: string, agentId: string): void {
    const m = this.s.messages.find((x) => x.id === messageId);
    if (!m || m.readBy.includes(agentId)) return;
    m.readBy.push(agentId);
    this.save();
  }

  /** Marks every unread message from one agent to another read: a person answered them in its place. */
  readAllFrom(from: string, agentId: string): number {
    let n = 0;
    for (const m of this.s.messages)
      if (m.from === from && m.to === agentId && !m.readBy.includes(agentId)) {
        m.readBy.push(agentId);
        n++;
      }
    if (n) this.save();
    return n;
  }

  /** Agents a message reaches: the one named, or everyone else in the sender's project for "*". */
  recipients(m: AgentMessage): MapAgent[] {
    const all = this.s.agents.filter((a) => !a.endedAt);
    return all.filter((a) => this.addressedTo(m, a));
  }

  /** Unread messages for the agent; reading marks them read. */
  inbox(id: string): AgentMessage[] {
    const a = this.get(id);
    if (!a) return [];
    const out = this.s.messages.filter((m) => this.addressedTo(m, a) && !m.readBy.includes(id));
    for (const m of out) m.readBy.push(id);
    if (out.length) this.save();
    return out;
  }

  relations(root?: string): AgentRelation[] {
    if (!root) return this.s.relations.slice(-50);
    return this.s.relations.filter((r) => [r.from, r.to].some((x) => x !== "*" && this.get(x) && sameRoot(this.get(x)!.root, root))).slice(-50);
  }

  snapshot(root?: string): AgentSnapshot {
    const now = this.clock();
    const claims = this.liveClaims(now);
    const inRoot = (a: MapAgent) => !root || sameRoot(a.root, root);
    const agents = this.s.agents
      .filter((a) => inRoot(a) && (!a.endedAt || now - a.endedAt < ENDED_SHOWN_MS))
      .map((a): AgentCard => ({
        id: a.id,
        name: a.name,
        kind: a.kind,
        root: a.root,
        role: a.role,
        by: a.by,
        source: a.source,
        status: a.endedAt ? "ended" : now - a.lastAt < WORKING_MS ? "working" : "idle",
        now: this.now(a.id),
        claims: claims.filter((c) => c.agent === a.id).map((c) => ({ paths: c.paths, why: c.why, since: c.since, expiresAt: c.lastAt + c.ttlMin * 60_000 })),
        actions: a.actions.slice(-5).reverse(),
        unread: this.unreadCount(a.id),
        startedAt: a.startedAt,
        lastAt: a.lastAt,
      }))
      .sort((x, y) => Number(x.status === "ended") - Number(y.status === "ended") || y.lastAt - x.lastAt);
    const ids = new Set(agents.map((a) => a.id));
    // Live overlaps between claims, plus what happened recently (edits on claimed or shared files).
    const live: MapConflict[] = [];
    const rc = claims.filter((c) => ids.has(c.agent));
    for (let i = 0; i < rc.length; i++)
      for (let j = i + 1; j < rc.length; j++) {
        const hit = rc[i].paths.filter((p) => rc[j].paths.some((q) => pathsOverlap(p, q)));
        if (!hit.length) continue;
        const [x, y] = [this.get(rc[i].agent)!, this.get(rc[j].agent)!];
        if (!sameRoot(x.root, y.root)) continue;
        live.push({ at: Math.max(rc[i].since, rc[j].since), kind: "claim", paths: hit, who: [{ agent: x.id, name: x.name, why: rc[i].why }, { agent: y.id, name: y.name, why: rc[j].why }] });
      }
    const recent = this.s.conflicts.filter((c) => now - c.at < CONFLICT_SHOWN_MS && c.who.some((w) => ids.has(w.agent)) && !live.some((l) => l.kind === c.kind && l.paths.join() === c.paths.join()));
    return { at: now, agents, conflicts: [...live, ...recent].sort((a, b) => b.at - a.at).slice(0, 20), relations: this.relations(root) };
  }
}

const ago = (t: number, now: number) => {
  const m = Math.round((now - t) / 60_000);
  return m < 1 ? "방금" : m < 60 ? `${m}분 전` : `${Math.round(m / 60)}시간 전`;
};
const STATUS_LABEL: Record<AgentCard["status"], string> = { working: "일하는 중", idle: "쉬는 중", ended: "끝남" };

/** Korean text for MCP and the control chat. */
export function agentsText(s: AgentSnapshot): string {
  if (!s.agents.length) return "지금 이 프로젝트에서 일하는 에이전트가 없습니다";
  const name = (id: string) => (id === "*" ? "모두" : (s.agents.find((a) => a.id === id)?.name ?? id));
  const lines: string[] = [];
  for (const c of s.conflicts.slice(0, 5)) lines.push(`! 겹침(${c.kind === "claim" ? "선점" : "같은 파일 수정"}): ${c.who.map((w) => `${w.name}${w.why ? `(${w.why})` : ""}`).join(" ↔ ")} · ${c.paths.join(", ")}`);
  for (const a of s.agents) {
    const bits = [`${a.name} [${a.kind} · ${STATUS_LABEL[a.status]}]`];
    if (a.role) bits.push(`담당: ${a.role}`);
    if (a.now) bits.push(`지금: ${a.now} (${ago(a.lastAt, s.at)})`);
    if (a.claims.length) bits.push(`맡은 곳: ${a.claims.flatMap((c) => c.paths).join(", ")}`);
    if (a.unread) bits.push(`안 읽은 말 ${a.unread}개`);
    lines.push(`- ${bits.join(" · ")}`);
  }
  const rel = s.relations.filter((r) => r.kind !== "claim").slice(-5);
  if (rel.length) lines.push("최근 오간 것:", ...rel.map((r) => `  ${name(r.from)} → ${name(r.to)}: ${r.text}`));
  return lines.join("\n");
}

const str = { type: "string" };
export const AGENT_TOOLS = [
  { name: "devhub_agents", description: "에이전트 지도: 이 프로젝트에서 지금 일하는 에이전트마다 담당·지금 하는 일·맡은(선점한) 파일·최근 움직임, 서로 겹치는 곳, 최근 오간 말. 큰 변경 전에 누가 어디를 하고 있는지 볼 때.", inputSchema: { type: "object", properties: { cwd: str }, required: [] } },
  { name: "devhub_whoami", description: "내 담당·맡은 곳·받은 말(읽으면 읽음 처리). 사람이 'DevHub에 온 말 확인해'라고 하면 이것을 부르고, 받은 말에는 devhub_tell로 보낸 쪽에게 답하세요. role을 주면 내 담당을 그 말로 밝힌다(예: '결제 API', '화면 시험').", inputSchema: { type: "object", properties: { cwd: str, role: str }, required: [] } },
  { name: "devhub_hold", description: "고칠 파일·폴더를 먼저 알린다(선점). 막지는 않는다: 다른 에이전트가 이미 맡았으면 누가 왜 맡았는지 돌려주니, devhub_tell로 조정하라. 30분 동안 움직임이 없으면 풀린다.", inputSchema: { type: "object", properties: { cwd: str, paths: { type: "array", items: str }, why: str, minutes: { type: "number" } }, required: ["paths"] } },
  { name: "devhub_unhold", description: "맡은 파일·폴더를 놓는다. paths를 비우면 전부.", inputSchema: { type: "object", properties: { cwd: str, paths: { type: "array", items: str } }, required: [] } },
  { name: "devhub_tell", description: "다른 에이전트에게 말하기(이름 또는 id, '*'는 이 프로젝트의 모두). 받는 쪽이 DevHub에서 대화형으로 돌고 있는 Claude Code·Codex면 그 세션에 바로 들어가고(일하는 중이면 지금 턴 다음에), 그 AI가 이어서 쓴 답이 모입니다. wait(초, 50까지)를 주면 답을 기다려 함께 돌려주고, 아직이면 devhub_tell_replies로 더 기다립니다. 웹 AI(claude.ai·ChatGPT, devhub_agents에 web으로 보임)에게 말하면 사람에게 알림이 가고, 사람이 웹 채팅에서 한마디 하면 그 AI가 읽고 답하며 그 답은 당신 세션에 바로 들어옵니다. 그 밖의 에이전트는 devhub_whoami로 읽습니다. 일 시키기·조정·인계·검토 부탁·웹에서 정한 것 묻기에.", inputSchema: { type: "object", properties: { cwd: str, to: str, text: str, wait: { type: "number" } }, required: ["to", "text"] } },
  { name: "devhub_tell_replies", description: "devhub_tell로 세션에 바로 넣은 말의 답 보기. id는 devhub_tell이 준 것(tell-…), wait(초, 50까지)를 주면 답이 올 때까지 기다립니다. 상대가 오래 일하면 여러 번 부르세요.", inputSchema: { type: "object", properties: { id: str, wait: { type: "number" } }, required: ["id"] } },
] as const;

export interface AgentToolCaller {
  /** The calling session's id, when DevHub started it (MCP header). */
  id: string | null;
  /** For callers DevHub did not start: a name to register as "mcp:<name>", and the folder they work in. */
  name?: string | null;
  cwd?: string | null;
  kind?: AgentMapKind;
  /** A message was left: the runner may type it into the recipients' sessions right away. Returns a line for the answer. */
  onTold?: (m: AgentMessage, me: MapAgent) => string | null;
}

/** Runs one agent tool for a caller and returns the text answer. */
export function handleAgentTool(map: AgentMap, caller: AgentToolCaller, name: string, args: Record<string, unknown>): string {
  const cwd = strOf(args.cwd) ?? caller.cwd ?? null;
  const self = (): MapAgent | null => {
    if (caller.id && map.get(caller.id)) return map.get(caller.id);
    const nm = (caller.name ?? "").trim();
    if (!nm || !cwd) return null;
    return map.upsertAgent({ id: `mcp:${nm.toLowerCase()}`, name: nm, kind: caller.kind ?? "web", cwd, root: cwd, source: "mcp" });
  };
  const need = "누구인지 알 수 없습니다: DevHub가 띄운 세션에서 부르거나, cwd와 함께 이름이 있는 MCP 연결로 부르세요";
  if (name === "devhub_agents") {
    const me = self();
    return agentsText(map.snapshot(cwd ?? me?.root ?? undefined));
  }
  const me = self();
  if (!me) return need;
  if (name === "devhub_whoami") {
    const role = strOf(args.role);
    if (role) map.setRole(me.id, role, me.name);
    const snap = map.snapshot(me.root);
    const card = snap.agents.find((a) => a.id === me.id);
    const msgs = map.inbox(me.id);
    const lines = [`나: ${me.name} (${me.kind})`, `담당: ${map.get(me.id)?.role ?? "아직 없음 (role로 밝히세요)"}`, `맡은 곳: ${card?.claims.flatMap((c) => c.paths).join(", ") || "없음"}`];
    const mine = snap.conflicts.filter((c) => c.who.some((w) => w.agent === me.id));
    if (mine.length) lines.push(...mine.map((c) => `! 겹침: ${c.who.filter((w) => w.agent !== me.id).map((w) => w.name).join(", ")}와 ${c.paths.join(", ")}`));
    lines.push(msgs.length ? `받은 말 ${msgs.length}개:` : "받은 말 없음");
    for (const m of msgs) lines.push(`- ${map.get(m.from)?.name ?? m.from}${m.to === "*" ? " (모두에게)" : ""}: ${m.text}`);
    return lines.join("\n");
  }
  if (name === "devhub_hold") {
    const paths = Array.isArray(args.paths) ? args.paths.filter((p): p is string => typeof p === "string") : [];
    const r = map.claim(me.id, paths, strOf(args.why) ?? "", typeof args.minutes === "number" ? args.minutes : 30);
    if (!r.ok) return "맡을 경로를 주세요";
    if (!r.conflicts.length) return `맡았습니다: ${paths.join(", ")}`;
    return [`맡았습니다. 다만 겹칩니다 (막지는 않음, devhub_tell로 조정하세요):`, ...r.conflicts.map((c) => `- ${c.name}가 ${c.paths.join(", ")}를 맡고 있음${c.why ? `: ${c.why}` : ""}`)].join("\n");
  }
  if (name === "devhub_unhold") {
    const paths = Array.isArray(args.paths) ? args.paths.filter((p): p is string => typeof p === "string") : undefined;
    const left = map.release(me.id, paths);
    return left.length ? `놓았습니다. 아직 맡은 곳: ${left.join(", ")}` : "맡은 곳을 모두 놓았습니다";
  }
  if (name === "devhub_tell") {
    const to = strOf(args.to);
    const text = strOf(args.text);
    if (!to || !text) return "to와 text가 필요합니다";
    const m = map.tell(me.id, to, text);
    if (!m) return `${to}: 그런 에이전트가 없습니다 (devhub_agents로 이름을 확인하세요)`;
    const pushed = caller.onTold?.(m, me);
    return `남겼습니다 → ${m.to === "*" ? "이 프로젝트의 모두" : (map.get(m.to)?.name ?? m.to)}${pushed ? `\n${pushed}` : ""}`;
  }
  return `모르는 도구: ${name}`;
}
