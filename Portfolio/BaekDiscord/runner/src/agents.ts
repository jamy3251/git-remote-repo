import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { redactSecrets } from "./security.js";

/**
 * External agents using DevHub as their hands (docs/agents.md): a personal AI agent (Pickle and the like),
 * another company's assistant, an automation, anything that speaks A2A, plain HTTP or MCP.
 *
 * Each agent gets its own key (shown once, stored as a hash, revocable one by one). What it asks goes to the
 * control AI (the same tools a person has in the control chat, never the destructive ones without a person),
 * which may start sessions. The task stays "working" until those sessions end; then it is "completed" with
 * the control AI's answer and each session's result, and, when the agent gave a callback URL, posted there
 * signed with HMAC-SHA256 over "<t>.<body>" with the agent's key.
 */

export interface AgentKey {
  id: string;
  name: string;
  hash: string;
  createdAt: number;
  lastUsedAt: number | null;
  uses: number;
}

export type TaskState = "submitted" | "working" | "completed" | "failed" | "canceled";

export interface AgentTask {
  id: string;
  contextId: string;
  agent: string;
  text: string;
  state: TaskState;
  reply: string | null;
  sessions: Array<{ id: string; name: string; done: boolean; result: string | null }>;
  createdAt: number;
  updatedAt: number;
  error: string | null;
  callback: { url: string } | null;
  callbackResult: string | null;
}

const KEY_PREFIX = "dha_";
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export class AgentKeys {
  private keys: AgentKey[] = [];
  constructor(private file: string | null) {
    if (!file) return;
    try {
      const j = JSON.parse(fs.readFileSync(file, "utf8")) as AgentKey[];
      if (Array.isArray(j)) this.keys = j.filter((k) => k && typeof k.hash === "string" && typeof k.name === "string");
    } catch {
      /* none yet */
    }
  }

  private save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.keys, null, 1), { mode: 0o600 });
  }

  list(): Array<Omit<AgentKey, "hash">> {
    return this.keys.map(({ hash: _h, ...k }) => k);
  }

  /** A new key for an agent; the key itself is returned only here. */
  create(name: unknown, now = Date.now()): { key: string; agent: Omit<AgentKey, "hash"> } {
    const clean = typeof name === "string" ? name.trim().slice(0, 40) : "";
    if (!clean) throw new Error("에이전트 이름이 필요합니다");
    if (this.keys.length >= 20) throw new Error("키는 20개까지입니다. 안 쓰는 것을 지우세요");
    const key = KEY_PREFIX + crypto.randomBytes(24).toString("base64url");
    const k: AgentKey = { id: crypto.randomUUID().slice(0, 8), name: clean, hash: sha(key), createdAt: now, lastUsedAt: null, uses: 0 };
    this.keys.push(k);
    this.save();
    const { hash: _h, ...pub } = k;
    return { key, agent: pub };
  }

  revoke(id: string): boolean {
    const before = this.keys.length;
    this.keys = this.keys.filter((k) => k.id !== id);
    if (this.keys.length !== before) this.save();
    return this.keys.length !== before;
  }

  /** The agent a presented key belongs to (constant-time compare of the hashes). */
  match(presented: string | null | undefined, now = Date.now()): AgentKey | null {
    if (typeof presented !== "string" || !presented.startsWith(KEY_PREFIX)) return null;
    const h = Buffer.from(sha(presented));
    for (const k of this.keys) {
      const kh = Buffer.from(k.hash);
      if (kh.length === h.length && crypto.timingSafeEqual(kh, h)) {
        k.lastUsedAt = now;
        k.uses += 1;
        this.save();
        return k;
      }
    }
    return null;
  }

  /** The stored hash doubles as the signing secret for callbacks (the agent signs-checks with sha256(key)). */
  secretOf(name: string): string | null {
    return this.keys.find((k) => k.name === name)?.hash ?? null;
  }
}

export interface AgentHubDeps {
  /** Ask the control AI; resolves with its answer. */
  ask: (text: string, agent: string) => Promise<string>;
  /** Session ids running now (to see which ones the answer started). */
  sessionIds: () => string[];
  sessionName: (id: string) => string;
  post?: (url: string, body: string, headers: Record<string, string>) => Promise<number>;
  secretOf?: (agent: string) => string | null;
  log?: (text: string) => void;
  now?: () => number;
}

const KEEP_TASKS = 200;

export function callbackAllowed(url: unknown): url is string {
  if (typeof url !== "string" || url.length > 500) return false;
  try {
    const u = new URL(url);
    // https only, except a local test receiver
    return u.protocol === "https:" || (u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost"));
  } catch {
    return false;
  }
}

export class AgentHub {
  private tasks = new Map<string, AgentTask>();
  private waiters = new Map<string, Array<() => void>>();
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private deps: AgentHubDeps) {}

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  get(id: string, agent?: string): AgentTask | null {
    const t = this.tasks.get(id) ?? null;
    return t && (!agent || t.agent === agent) ? t : null;
  }

  list(agent?: string): AgentTask[] {
    return [...this.tasks.values()].filter((t) => !agent || t.agent === agent).sort((a, b) => b.createdAt - a.createdAt);
  }

  /** A new request from an agent; runs after the ones before it (the control AI does one thing at a time). */
  submit(agent: string, text: unknown, opts: { contextId?: unknown; callbackUrl?: unknown } = {}): AgentTask {
    const body = typeof text === "string" ? text.trim().slice(0, 8000) : "";
    if (!body) throw new Error("요청 내용이 비었습니다");
    if (opts.callbackUrl !== undefined && opts.callbackUrl !== null && !callbackAllowed(opts.callbackUrl)) throw new Error("callbackUrl은 https 주소여야 합니다");
    const t: AgentTask = {
      id: crypto.randomUUID(),
      contextId: typeof opts.contextId === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(opts.contextId) ? opts.contextId : crypto.randomUUID(),
      agent,
      text: body,
      state: "submitted",
      reply: null,
      sessions: [],
      createdAt: this.now(),
      updatedAt: this.now(),
      error: null,
      callback: callbackAllowed(opts.callbackUrl) ? { url: opts.callbackUrl } : null,
      callbackResult: null,
    };
    this.tasks.set(t.id, t);
    for (const old of this.list().slice(KEEP_TASKS)) this.tasks.delete(old.id);
    this.chain = this.chain.then(() => this.run(t)).catch(() => {});
    return t;
  }

  private async run(t: AgentTask) {
    if (t.state === "canceled") return;
    t.state = "working";
    t.updatedAt = this.now();
    const before = new Set(this.deps.sessionIds());
    try {
      t.reply = redactSecrets(await this.deps.ask(t.text, t.agent));
      const started = this.deps.sessionIds().filter((id) => !before.has(id));
      t.sessions = started.map((id) => ({ id, name: this.deps.sessionName(id), done: false, result: null }));
      this.deps.log?.(`에이전트 ${t.agent}: ${t.text.split("\n")[0].slice(0, 60)}${started.length ? ` → 세션 ${started.length}개 시작` : ""}`);
      if (!t.sessions.length) this.finish(t, "completed");
      else t.updatedAt = this.now();
    } catch (e) {
      t.error = (e as Error).message.slice(0, 500);
      this.finish(t, "failed");
    }
  }

  /** A session ended: the task that started it gets its result, and completes when all of them have. */
  sessionFinished(sessionId: string, result: string): void {
    for (const t of this.tasks.values()) {
      if (t.state !== "working") continue;
      const s = t.sessions.find((x) => x.id === sessionId);
      if (!s || s.done) continue;
      s.done = true;
      s.result = redactSecrets(result.slice(0, 4000));
      t.updatedAt = this.now();
      if (t.sessions.every((x) => x.done)) this.finish(t, "completed");
    }
  }

  cancel(id: string, agent: string): AgentTask {
    const t = this.get(id, agent);
    if (!t) throw new Error("그 작업이 없습니다");
    if (t.state === "submitted" || t.state === "working") this.finish(t, "canceled");
    return t;
  }

  private finish(t: AgentTask, state: TaskState) {
    t.state = state;
    t.updatedAt = this.now();
    for (const w of this.waiters.get(t.id) ?? []) w();
    this.waiters.delete(t.id);
    if (t.callback) void this.callback(t);
  }

  /** Wait until the task is done, at most `ms`. */
  async wait(id: string, ms: number): Promise<AgentTask | null> {
    const t = this.tasks.get(id);
    if (!t || ["completed", "failed", "canceled"].includes(t.state) || ms <= 0) return t ?? null;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      const list = this.waiters.get(id) ?? [];
      list.push(() => {
        clearTimeout(timer);
        resolve();
      });
      this.waiters.set(id, list);
    });
    return this.tasks.get(id) ?? null;
  }

  private async callback(t: AgentTask) {
    if (!t.callback || !this.deps.post) return;
    const body = JSON.stringify({ type: "devhub.task", task: publicTask(t) });
    const ts = String(Math.floor(this.now() / 1000));
    const secret = this.deps.secretOf?.(t.agent) ?? "";
    const sig = crypto.createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
    try {
      const status = await this.deps.post(t.callback.url, body, { "content-type": "application/json", "x-devhub-signature": `t=${ts},v1=${sig}` });
      t.callbackResult = `HTTP ${status}`;
    } catch (e) {
      t.callbackResult = `실패: ${(e as Error).message.slice(0, 120)}`;
    }
  }
}

/** What an agent sees of a task. */
export function publicTask(t: AgentTask) {
  return { id: t.id, contextId: t.contextId, state: t.state, request: t.text, reply: t.reply, sessions: t.sessions, error: t.error, createdAt: t.createdAt, updatedAt: t.updatedAt };
}

export function taskText(t: AgentTask): string {
  const parts = [t.reply ?? ""];
  for (const s of t.sessions) parts.push(`\n[세션 ${s.id} ${s.name}] ${s.done ? (s.result ?? "끝") : "진행 중"}`);
  if (t.error) parts.push(`\n오류: ${t.error}`);
  return parts.join("").trim();
}

// ---- A2A (JSON-RPC) ---------------------------------------------------------------------------

const A2A_STATE: Record<TaskState, string> = { submitted: "submitted", working: "working", completed: "completed", failed: "failed", canceled: "canceled" };

export function a2aTask(t: AgentTask) {
  const text = taskText(t);
  return {
    kind: "task",
    id: t.id,
    contextId: t.contextId,
    status: { state: A2A_STATE[t.state], timestamp: new Date(t.updatedAt).toISOString(), ...(text ? { message: { kind: "message", role: "agent", messageId: `${t.id}-status`, parts: [{ kind: "text", text }] } } : {}) },
    artifacts: text ? [{ artifactId: `${t.id}-result`, name: "결과", parts: [{ kind: "text", text }] }] : [],
    history: [{ kind: "message", role: "user", messageId: `${t.id}-req`, parts: [{ kind: "text", text: t.text }] }],
    metadata: { sessions: t.sessions },
  };
}

export function agentCard(baseUrl: string) {
  return {
    protocolVersion: "0.3.0",
    name: "DevHub",
    description: "개발자 PC의 AI 코딩 세션(Claude Code·Codex)과 관제 AI. 요청하면 코드 작업을 시작하고, 진행·결과를 알려 주고, 토론·진단을 합니다. 파괴적인 일은 사람의 확인 없이 하지 않습니다.",
    url: `${baseUrl}/runner/a2a`,
    preferredTransport: "JSONRPC",
    version: "0.3.0",
    capabilities: { streaming: false, pushNotifications: true, stateTransitionHistory: false },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    securitySchemes: { devhubKey: { type: "http", scheme: "bearer", description: "DevHub 관제 화면(설정 → 밖의 AI가 DevHub를 쓰게 하기)에서 만든 dha_ 키" } },
    security: [{ devhubKey: [] }],
    skills: [
      { id: "code-task", name: "코드 작업 맡기기", description: "프로젝트 폴더에서 Claude Code·Codex 세션을 시작해 일을 시키고, 끝나면 결과를 돌려줌", tags: ["coding", "agent"], examples: ["shop 프로젝트에서 결제 테스트 실패 고쳐줘", "MyApp에 다크 모드 넣어줘"] },
      { id: "status", name: "상황 보기", description: "돌아가는 세션, 막힌 것, 최근 끝난 작업과 결과", tags: ["status"], examples: ["지금 뭐 돌고 있어?", "아까 맡긴 거 어떻게 됐어?"] },
      { id: "troubleshoot", name: "문제 진단", description: "관제 총괄이 찾은 문제의 원인과 해결책", tags: ["debug"], examples: ["왜 안 돼?", "막힌 거 있어?"] },
    ],
  };
}

export function openApiSpec(baseUrl: string) {
  const task = { type: "object", properties: { id: { type: "string" }, state: { type: "string", enum: ["submitted", "working", "completed", "failed", "canceled"] }, request: { type: "string" }, reply: { type: "string", nullable: true }, sessions: { type: "array", items: { type: "object" } }, error: { type: "string", nullable: true } } };
  return {
    openapi: "3.1.0",
    info: { title: "DevHub Agent API", version: "0.3.0", description: "외부 AI 에이전트가 DevHub에 개발 일을 맡기고 결과를 받는 API. Authorization: Bearer dha_..." },
    servers: [{ url: `${baseUrl}/runner/agent` }],
    components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } }, schemas: { Task: task } },
    security: [{ bearer: [] }],
    paths: {
      "/ask": {
        post: {
          operationId: "askDevHub",
          summary: "DevHub 관제 AI에게 일을 맡기거나 묻기",
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["text"], properties: { text: { type: "string", description: "요청 (한국어 가능)" }, waitSeconds: { type: "integer", description: "답을 기다릴 최대 초(기본 50, 최대 110)" }, callbackUrl: { type: "string", description: "끝나면 결과를 POST할 https 주소(X-DevHub-Signature 서명)" }, contextId: { type: "string" } } } } } },
          responses: { "200": { description: "작업", content: { "application/json": { schema: { type: "object", properties: { task: { $ref: "#/components/schemas/Task" }, text: { type: "string" } } } } } } },
        },
      },
      "/tasks/{id}": {
        get: {
          operationId: "getTask",
          summary: "맡긴 작업의 상태와 결과",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }, { name: "waitSeconds", in: "query", schema: { type: "integer" } }],
          responses: { "200": { description: "작업", content: { "application/json": { schema: { type: "object", properties: { task: { $ref: "#/components/schemas/Task" }, text: { type: "string" } } } } } } },
        },
      },
      "/status": { get: { operationId: "getStatus", summary: "지금 돌아가는 세션과 문제 요약", responses: { "200": { description: "요약", content: { "application/json": { schema: { type: "object", properties: { text: { type: "string" } } } } } } } } },
    },
  };
}
