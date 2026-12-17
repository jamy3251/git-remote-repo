import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { RunnerError } from "./errors.js";
import { redactSecrets } from "./security.js";
import { writeJsonAtomic } from "./store/files.js";

/**
 * 남는 기기 (docs/designs/devhub-same-picture.md 4절): a spare PC or an old phone runs `bin/devhub-node.mjs`,
 * which asks this runner for work over outbound HTTP, runs it and sends the log back. The device opens no port.
 *
 * - What may run there is decided by the device's own allow list; the hub only uses it to pick a device.
 * - Only files git tracks at one commit are sent (`git archive`), without `.env` files or private keys.
 * - A job is leased: a device that goes quiet loses it and the job waits for another one, at most twice.
 * - There is no container around a job, so this is for the team's own code only.
 */

export const NODE_TOKEN_PREFIX = "dn_";
export const LEASE_MS = 90_000;
export const MAX_REQUEUES = 2;
export const ONLINE_MS = 60_000;
export const LOG_KEEP = 20_000;
export const SOURCE_MAX_BYTES = 50 * 1024 * 1024;
const CHUNK_MAX = 64 * 1024;
const KEEP_JOBS = 100;
const MAX_OPEN = 30;
const SEEN_WRITE_MS = 15_000;

const clip = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);
const hash = (t: string) => crypto.createHash("sha256").update(t, "utf8").digest("hex");
const newId = (p: string) => `${p}-${crypto.randomBytes(5).toString("hex")}`;
const clean = (t: string) => redactSecrets(t).replace(/\bdn_[A-Za-z0-9_-]{20,}/g, "[비밀값 가림]");
const strings = (v: unknown, max: number, len: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, len)).slice(0, max) : []);

function load<T>(file: string | null, fallback: T): T {
  if (!file) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

/* ---------------------------------------------- devices ---------------------------------------------- */

export interface NodeCaps {
  os: string;
  arch: string;
  cpus: number;
  ramGb: number;
  gpu: string | null;
  node: string;
  models: string[];
  /** Commands this device runs, word for word. */
  allow: string[];
  /** Command beginnings it accepts (opt-in on the device). */
  allowPrefix: string[];
  idleOnly: boolean;
}

export interface SpareNode {
  id: string;
  name: string;
  createdAt: number;
  createdBy: string;
  lastSeenAt: number | null;
  revokedAt: number | null;
  /** The device says it is in use now (idle-only) and takes no work. */
  busy: boolean;
  caps: NodeCaps | null;
}
type StoredNode = SpareNode & { tokenHash: string };

export function cleanCaps(v: unknown): NodeCaps {
  const c = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const num = (x: unknown, max: number) => Math.min(Math.max(Number(x) || 0, 0), max);
  return {
    os: clip(c.os, 60),
    arch: clip(c.arch, 20),
    cpus: Math.round(num(c.cpus, 1024)),
    ramGb: Math.round(num(c.ramGb, 8192) * 10) / 10,
    gpu: c.gpu ? clip(c.gpu, 80) : null,
    node: clip(c.node, 20),
    models: strings(c.models, 30, 80),
    allow: strings(c.allow, 30, 300),
    allowPrefix: strings(c.allowPrefix, 10, 100),
    idleOnly: c.idleOnly === true,
  };
}

export class NodeBook {
  private nodes: StoredNode[];
  private savedAt = new Map<string, number>();

  constructor(
    private file: string | null,
    private clock: () => number = Date.now,
  ) {
    this.nodes = load<{ nodes?: StoredNode[] }>(file, {}).nodes ?? [];
  }

  private save() {
    if (this.file) writeJsonAtomic(this.file, { nodes: this.nodes });
  }
  private pub(stored: StoredNode): SpareNode {
    const { id, name, createdAt, createdBy, lastSeenAt, revokedAt, busy, caps } = stored;
    return { id, name, createdAt, createdBy, lastSeenAt, revokedAt, busy, caps };
  }

  /** The token is shown once; only its hash is kept. */
  create(name: unknown, by: string): { node: SpareNode; token: string } {
    const label = clip(name, 60);
    if (!label) throw new RunnerError("bad_request", "기기 이름이 필요합니다 (예: 거실 노트북)");
    if (this.nodes.some((n) => !n.revokedAt && n.name.toLowerCase() === label.toLowerCase())) throw new RunnerError("bad_request", `${label} 이름의 기기가 이미 있습니다`);
    if (this.nodes.filter((n) => !n.revokedAt).length >= 20) throw new RunnerError("bad_request", "기기는 20대까지입니다");
    const token = NODE_TOKEN_PREFIX + crypto.randomBytes(32).toString("base64url");
    const n: StoredNode = { id: newId("nd"), name: label, createdAt: this.clock(), createdBy: clip(by, 60), lastSeenAt: null, revokedAt: null, busy: false, caps: null, tokenHash: hash(token) };
    this.nodes.push(n);
    this.save();
    return { node: this.pub(n), token };
  }

  verify(token: string | null | undefined): SpareNode | null {
    if (!token || !token.startsWith(NODE_TOKEN_PREFIX) || token.length > 200) return null;
    const h = Buffer.from(hash(token));
    const n = this.nodes.find((x) => crypto.timingSafeEqual(Buffer.from(x.tokenHash), h));
    return n && !n.revokedAt ? this.pub(n) : null;
  }

  seen(id: string, patch: { caps?: NodeCaps; busy?: boolean } = {}): void {
    const n = this.nodes.find((x) => x.id === id);
    if (!n) return;
    n.lastSeenAt = this.clock();
    if (patch.caps) n.caps = patch.caps;
    if (patch.busy !== undefined) n.busy = patch.busy;
    // A poll every few seconds must not mean a file write every few seconds.
    if (patch.caps || n.lastSeenAt - (this.savedAt.get(id) ?? 0) >= SEEN_WRITE_MS) {
      this.savedAt.set(id, n.lastSeenAt);
      this.save();
    }
  }

  list(): SpareNode[] {
    return this.nodes.map((n) => this.pub(n));
  }
  get(id: string): SpareNode | null {
    const n = this.nodes.find((x) => x.id === id);
    return n ? this.pub(n) : null;
  }
  online(n: SpareNode): boolean {
    return !n.revokedAt && n.lastSeenAt !== null && this.clock() - n.lastSeenAt < ONLINE_MS;
  }
  revoke(id: string): SpareNode {
    const n = this.nodes.find((x) => x.id === id);
    if (!n) throw new RunnerError("not_found", "그 기기가 없습니다");
    n.revokedAt ??= this.clock();
    this.save();
    return this.pub(n);
  }
}

/* ------------------------------------------------ jobs ------------------------------------------------ */

export type NodeJobKind = "run" | "ask";
export type NodeJobState = "queued" | "running" | "done" | "failed" | "cancelled";

export interface NodeJob {
  id: string;
  root: string;
  kind: NodeJobKind;
  title: string;
  /** run: the commit to send and the commands, in order. */
  sha: string | null;
  commands: string[];
  /** ask: the question for the device's local model. */
  prompt: string | null;
  model: string | null;
  /** Only this device may take it (null: any). */
  nodeId: string | null;
  timeoutMin: number;
  state: NodeJobState;
  /** Times it went back to the queue because the device went quiet. */
  requeues: number;
  lease: { id: string; nodeId: string; until: number } | null;
  ranOn: string | null;
  log: string;
  exitCode: number | null;
  note: string | null;
  by: string;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
}

/** Shell text that could turn an allowed beginning into another command. Same check as bin/devhub-node.mjs. */
const SHELL_META = /[;&|<>`$()\r\n%^"'!\\{}*?~#]/;

export function commandAllowed(cmd: string, caps: Pick<NodeCaps, "allow" | "allowPrefix">): boolean {
  if (caps.allow.includes(cmd)) return true;
  return !SHELL_META.test(cmd) && caps.allowPrefix.some((p) => cmd === p || cmd.startsWith(`${p} `));
}

export function canTake(j: Pick<NodeJob, "kind" | "commands" | "model" | "nodeId">, n: Pick<SpareNode, "id" | "caps">): boolean {
  const caps = n.caps;
  if (!caps || (j.nodeId && j.nodeId !== n.id)) return false;
  if (j.kind === "run") return j.commands.every((c) => commandAllowed(c, caps));
  return j.model ? caps.models.includes(j.model) : caps.models.length > 0;
}

export interface NewJob {
  root: string;
  kind: NodeJobKind;
  title?: unknown;
  sha?: string | null;
  commands?: unknown;
  prompt?: unknown;
  model?: unknown;
  nodeId?: unknown;
  timeoutMin?: unknown;
}

const isOpen = (j: NodeJob) => j.state === "queued" || j.state === "running";

export class JobBoard {
  private jobs: NodeJob[];

  constructor(
    private file: string | null,
    private clock: () => number = Date.now,
    private onEnd: (j: NodeJob) => void = () => {},
  ) {
    this.jobs = load<{ jobs?: NodeJob[] }>(file, {}).jobs ?? [];
  }

  private save() {
    this.jobs = [...this.jobs.filter((j) => !isOpen(j)).slice(-KEEP_JOBS), ...this.jobs.filter(isOpen)].sort((a, b) => a.createdAt - b.createdAt);
    if (this.file) writeJsonAtomic(this.file, { jobs: this.jobs });
  }
  private finish(j: NodeJob, state: NodeJobState, note: string | null) {
    j.state = state;
    j.note = note;
    j.lease = null;
    j.endedAt = this.clock();
    this.save();
    this.onEnd({ ...j });
  }

  create(i: NewJob, by: string): NodeJob {
    if (this.jobs.filter(isOpen).length >= MAX_OPEN) throw new RunnerError("busy", `끝나지 않은 일이 ${MAX_OPEN}개입니다. 정리한 뒤 다시 맡기세요`);
    const commands = i.kind === "run" ? strings(i.commands, 5, 300) : [];
    const prompt = i.kind === "ask" ? clip(i.prompt, 20_000) : "";
    if (i.kind === "run" && !commands.length) throw new RunnerError("bad_request", "돌릴 명령이 필요합니다");
    if (i.kind === "run" && !/^[0-9a-f]{40,64}$/.test(i.sha ?? "")) throw new RunnerError("bad_request", "커밋을 찾지 못했습니다");
    if (i.kind === "ask" && !prompt) throw new RunnerError("bad_request", "물을 내용이 필요합니다");
    const j: NodeJob = {
      id: newId("nj"),
      root: i.root,
      kind: i.kind,
      title: clip(i.title, 120) || (commands.join(" → ") || prompt.split("\n")[0]).slice(0, 120),
      sha: i.kind === "run" ? (i.sha ?? null) : null,
      commands,
      prompt: prompt || null,
      model: i.kind === "ask" && i.model ? clip(i.model, 80) : null,
      nodeId: i.nodeId ? clip(i.nodeId, 40) : null,
      timeoutMin: Math.min(Math.max(Math.round(Number(i.timeoutMin) || 15), 1), 120),
      state: "queued",
      requeues: 0,
      lease: null,
      ranOn: null,
      log: "",
      exitCode: null,
      note: null,
      by: clip(by, 60),
      createdAt: this.clock(),
      startedAt: null,
      endedAt: null,
    };
    this.jobs.push(j);
    this.save();
    return { ...j };
  }

  list(): NodeJob[] {
    this.sweep();
    return [...this.jobs].reverse().map((j) => ({ ...j }));
  }
  get(id: string): NodeJob | null {
    const j = this.jobs.find((x) => x.id === id);
    return j ? { ...j } : null;
  }

  private requeue(j: NodeJob, why: string) {
    if (j.requeues >= MAX_REQUEUES) return this.finish(j, "failed", `${why} (다시 맡기기 ${MAX_REQUEUES}번을 다 썼습니다)`);
    j.requeues++;
    j.state = "queued";
    j.lease = null;
    j.log = "";
    j.startedAt = null;
    j.note = `${why}. 다시 기기를 기다립니다`;
    this.save();
  }

  /** Jobs whose device went quiet go back to the queue. */
  sweep(): void {
    const now = this.clock();
    for (const j of [...this.jobs]) if (j.state === "running" && (!j.lease || j.lease.until <= now)) this.requeue(j, "기기 소식이 끊겼습니다");
  }

  /** A device was revoked: what it held waits for another one. */
  dropNode(nodeId: string): void {
    for (const j of [...this.jobs]) {
      if (j.nodeId === nodeId && isOpen(j)) this.finish(j, "failed", "이 일을 맡을 기기의 등록을 거둬들였습니다");
      else if (j.lease?.nodeId === nodeId) this.requeue(j, "기기 등록을 거둬들였습니다");
    }
  }

  lease(n: SpareNode): NodeJob | null {
    this.sweep();
    if (this.jobs.some((j) => j.lease?.nodeId === n.id)) return null;
    const j = this.jobs.find((x) => x.state === "queued" && canTake(x, n));
    if (!j) return null;
    const now = this.clock();
    j.state = "running";
    j.note = null;
    j.startedAt = now;
    j.ranOn = n.name;
    j.lease = { id: crypto.randomBytes(12).toString("hex"), nodeId: n.id, until: now + LEASE_MS };
    this.save();
    return { ...j, lease: { ...j.lease } };
  }

  private live(jobId: string, nodeId: string, leaseId: unknown): NodeJob | null {
    this.sweep();
    const j = this.jobs.find((x) => x.id === jobId);
    return j && j.state === "running" && j.lease?.nodeId === nodeId && j.lease.id === leaseId ? j : null;
  }
  /** The job a device still holds, or null when the lease passed to someone else, ended or was cancelled. */
  held(jobId: string, nodeId: string, leaseId: unknown): NodeJob | null {
    const j = this.live(jobId, nodeId, leaseId);
    return j ? { ...j } : null;
  }

  /** More output, or an empty chunk as a sign of life; both extend the lease. False: stop working on it. */
  append(jobId: string, nodeId: string, leaseId: unknown, text: unknown): boolean {
    const j = this.live(jobId, nodeId, leaseId);
    if (!j?.lease) return false;
    j.lease.until = this.clock() + LEASE_MS;
    const add = typeof text === "string" ? text.slice(-CHUNK_MAX) : "";
    // Redacted over the joined text, so a secret cut in two by a chunk boundary is still caught.
    if (add) j.log = clean(j.log + add).slice(-LOG_KEEP);
    this.save();
    return true;
  }

  done(jobId: string, nodeId: string, leaseId: unknown, r: { ok: boolean; exitCode: number | null; note: string | null; text?: unknown }): boolean {
    if (!this.append(jobId, nodeId, leaseId, r.text)) return false;
    const j = this.live(jobId, nodeId, leaseId);
    if (!j) return false;
    j.exitCode = r.exitCode;
    this.finish(j, r.ok ? "done" : "failed", r.note ? clean(r.note).slice(0, 300) : null);
    return true;
  }

  cancel(id: string, by: string): NodeJob {
    const j = this.jobs.find((x) => x.id === id);
    if (!j) throw new RunnerError("not_found", "그 일이 없습니다");
    if (isOpen(j)) this.finish(j, "cancelled", `취소: ${clip(by, 60)}`);
    return { ...j };
  }
}

/* ----------------------------------------------- source ----------------------------------------------- */

function git(root: string, args: string[], maxBuffer = 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd: root, encoding: "buffer", windowsHide: true, timeout: 120_000, maxBuffer }, (e, out, err) => {
      if (!e) return resolve(out);
      const big = (e as { code?: unknown }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
      reject(new RunnerError(big ? "body_too_large" : "bad_request", big ? `코드가 ${Math.round(maxBuffer / 1024 / 1024)}MB를 넘어 보낼 수 없습니다` : `git: ${err.toString("utf8").trim().slice(0, 200) || e.message}`));
    });
  });
}

export async function resolveCommit(root: string, rev: unknown): Promise<string> {
  const r = clip(rev, 200) || "HEAD";
  if (r.startsWith("-")) throw new RunnerError("bad_request", "커밋 이름이 올바르지 않습니다");
  return (await git(root, ["rev-parse", "--verify", "--end-of-options", `${r}^{commit}`])).toString("utf8").trim();
}

/** Tracked files that still should not leave this PC. `.env.example` and the like do go. */
const NEVER_SENT = [".env", ".env.local", ".env.*.local", ".env.production", ".env.development", "*.pem", "*.key", "*.p12", "*.pfx", "*.jks", "*.keystore", "id_rsa", "id_ed25519", "credentials.json"];

/** The folder's tracked files at one commit, as tar.gz. Ignored and uncommitted files are never in it. */
export function sourceOf(root: string, sha: string, maxBytes = SOURCE_MAX_BYTES): Promise<Buffer> {
  return git(root, ["archive", "--format=tar.gz", sha, "--", ".", ...NEVER_SENT.map((p) => `:(exclude,glob)**/${p}`)], maxBytes);
}

/* ----------------------------------------------- routes ----------------------------------------------- */

export interface NodeReply {
  status: number;
  body?: unknown;
  /** Binary answer (application/gzip) instead of JSON. */
  buffer?: Buffer;
}
export type ReadJson = (maxBytes: number) => Promise<unknown>;

export interface NodeDeps {
  book: NodeBook;
  board: JobBoard;
  /** A folder a person named, checked to be inside the runner's root. */
  resolveRoot: (cwd: string) => string;
  log?: (text: string) => void;
}

const refuse = (status: number, code: string, error: string): NodeReply => ({ status, body: { code, error } });

/** What a device may call, with its own `dn_` token and nothing else. Null: not one of these routes. */
export async function nodeApi(d: NodeDeps, method: string, route: string, url: URL, readJson: ReadJson, token: string | null): Promise<NodeReply | null> {
  if (!route.startsWith("/nodes/agent/")) return null;
  const n = d.book.verify(token);
  if (!n) return refuse(401, "auth_invalid", "기기 토큰이 맞지 않거나 거둬들여졌습니다");
  if (route === "/nodes/agent/hello" && method === "POST") {
    const b = ((await readJson(32_000)) ?? {}) as { caps?: unknown };
    d.book.seen(n.id, { caps: cleanCaps(b.caps), busy: false });
    return { status: 200, body: { node: { id: n.id, name: n.name }, leaseMs: LEASE_MS } };
  }
  if (route === "/nodes/agent/lease" && method === "POST") {
    const b = ((await readJson(2000)) ?? {}) as { busy?: unknown };
    const busy = b.busy === true;
    d.book.seen(n.id, { busy });
    const j = busy ? null : d.board.lease(d.book.get(n.id) ?? n);
    if (!j) return { status: 200, body: { job: null } };
    d.log?.(`남는 기기 ${n.name}: 시작 — ${j.title}`);
    // The project's name, not its path on this PC.
    return { status: 200, body: { job: { id: j.id, lease: j.lease?.id, project: path.basename(j.root), kind: j.kind, title: j.title, sha: j.sha, commands: j.commands, prompt: j.prompt, model: j.model, timeoutMin: j.timeoutMin } } };
  }
  const m = route.match(/^\/nodes\/agent\/(source|log|done)(?:\/([\w-]{1,40}))?$/);
  if (!m) return refuse(404, "not_found", "없는 경로입니다");
  d.book.seen(n.id);
  if (m[1] === "source" && m[2] && method === "GET") {
    const j = d.board.held(m[2], n.id, url.searchParams.get("lease"));
    if (!j?.sha) return refuse(409, "busy", "이 기기가 맡은 일이 아닙니다");
    return { status: 200, buffer: await sourceOf(j.root, j.sha) };
  }
  if (method !== "POST" || m[1] === "source" || m[2]) return refuse(404, "not_found", "없는 경로입니다");
  const b = ((await readJson(CHUNK_MAX * 6 + 4000)) ?? {}) as { job?: unknown; lease?: unknown; text?: unknown; ok?: unknown; exitCode?: unknown; note?: unknown };
  const id = String(b.job ?? "");
  if (m[1] === "log") return { status: 200, body: { keep: d.board.append(id, n.id, b.lease, b.text) } };
  const ok = d.board.done(id, n.id, b.lease, { ok: b.ok === true, exitCode: typeof b.exitCode === "number" ? b.exitCode : null, note: b.note ? String(b.note) : null, text: b.text });
  return ok ? { status: 200, body: { ok: true } } : refuse(409, "busy", "이 일은 이미 다른 기기로 넘어갔거나 취소됐습니다");
}

/** Why a queued job is not moving, in words (null when a device can take it). */
export function waitReason(d: Pick<NodeDeps, "book">, j: NodeJob): string | null {
  if (j.state !== "queued") return null;
  const on = d.book.list().filter((n) => d.book.online(n));
  if (!on.length) return "켜진 기기가 없습니다";
  const fit = on.filter((n) => canTake(j, n));
  if (!fit.length) return j.kind === "run" ? "이 명령을 허용한 기기가 켜져 있지 않습니다" : "로컬 모델이 있는 기기가 켜져 있지 않습니다";
  return fit.every((n) => n.busy) ? "맞는 기기가 지금 사용 중입니다" : null;
}

/** What people call. Null: not one of these routes. Levels are the server's to check (registering is admin). */
export async function nodeRoutes(d: NodeDeps, method: string, route: string, url: URL, readJson: ReadJson, by: string): Promise<NodeReply | null> {
  if ((route !== "/nodes" && !route.startsWith("/nodes/")) || route.startsWith("/nodes/agent/")) return null;
  const nodeView = (n: SpareNode) => ({ ...n, online: d.book.online(n) });
  const jobView = (j: NodeJob) => ({ ...j, lease: undefined, waiting: waitReason(d, j) });
  if (route === "/nodes" && method === "GET") return { status: 200, body: { nodes: d.book.list().filter((n) => !n.revokedAt).map(nodeView) } };
  if (route === "/nodes" && method === "POST") {
    const b = ((await readJson(2000)) ?? {}) as { name?: unknown };
    const r = d.book.create(b.name, by);
    d.log?.(`남는 기기 등록: ${r.node.name}`);
    return { status: 201, body: { node: nodeView(r.node), token: r.token } };
  }
  const rev = route.match(/^\/nodes\/(nd-[0-9a-f]+)\/revoke$/);
  if (rev && method === "POST") {
    const n = d.book.revoke(rev[1]);
    d.board.dropNode(n.id);
    d.log?.(`남는 기기 거둬들임: ${n.name}`);
    return { status: 200, body: { node: nodeView(n) } };
  }
  if (route === "/nodes/jobs" && method === "GET") {
    const cwd = url.searchParams.get("cwd");
    const root = cwd ? d.resolveRoot(cwd).toLowerCase() : null;
    return { status: 200, body: { jobs: d.board.list().filter((j) => !root || j.root.toLowerCase() === root).map(jobView) } };
  }
  if (route === "/nodes/jobs" && method === "POST") {
    const b = ((await readJson(64_000)) ?? {}) as { cwd?: unknown; commit?: unknown } & Partial<NewJob>;
    if (typeof b.cwd !== "string" || !b.cwd.trim()) throw new RunnerError("bad_request", "cwd required");
    if (b.kind !== "run" && b.kind !== "ask") throw new RunnerError("bad_request", "kind는 run 또는 ask입니다");
    const root = d.resolveRoot(b.cwd);
    const sha = b.kind === "run" ? await resolveCommit(root, b.commit) : null;
    const j = d.board.create({ ...b, kind: b.kind, root, sha }, by);
    d.log?.(`남는 기기에 맡김: ${j.title}`);
    return { status: 201, body: { job: jobView(j) } };
  }
  const c = route.match(/^\/nodes\/jobs\/(nj-[0-9a-f]+)\/cancel$/);
  if (c && method === "POST") return { status: 200, body: { job: jobView(d.board.cancel(c[1], by)) } };
  return null;
}
