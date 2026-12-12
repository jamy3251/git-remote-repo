import fs from "node:fs";
import path from "node:path";
import type { CrewBoard, CrewMember, CrewPacket, CrewRecord, CrewTask, RoomMessage, WorkLogEntry } from "./protocol.js";
import type { Brain } from "./supervisor/brain.js";
import { RunnerError } from "./errors.js";
import { writeJsonAtomic } from "./store/files.js";
import { redactSecrets } from "./security.js";
import { ROLE_LABEL, WRITE_ROLES, addRecord, flipRecord, route, type RecordBook } from "./crew.js";
import { MAX_THREAD, PICKED, PLAN_SYSTEM, RESULT_TAG, type Stored, assign, extractResult, newTask, parsePlan, planPrompt, readBoard, readyTasks, reviewTask, taskPrompt, viewBoard, withReviews, writeBoard } from "./board.js";
import { LOCAL_SYSTEM } from "./localmodel.js";

/** Work that never changes files may go on by itself when its turn comes; the rest waits for a tap. */
const AUTO_ROLES = new Set(["review", "research", "summarize", "triage", "plan"]);
const MAX_NOTES = 60;
/** A code task goes back to its author at most this many times by itself (auto mode), then waits for a person. */
const MAX_AUTO_FIXES = 3;

const REPLY_SYSTEM = `당신은 여러 AI가 함께 일하는 작업반의 반장입니다. 사람이 작업반 대화방에서 말했습니다. 작업판 상태와 최근 대화를 보고 한국어로 3문장 안에 답합니다.
- 사람이 조건을 더하거나 방향을 바꿨으면, 그 말이 앞으로 시작하는 작업 지시에 붙는다고 알립니다. 이미 끝난 작업이 영향을 받으면 어떤 작업을 다시 해야 하는지 말합니다.
- 질문이면 작업판에 있는 사실로만 답합니다. 모르는 것은 모른다고 씁니다.
- 작업을 직접 시작했다고 하거나 결과를 지어내지 않습니다.`;

export interface CrewDeps {
  brain: Brain;
  /** This PC's model, for boards kept local ("이 PC 모델로만"). */
  localBrain?: Brain | null;
  /** `.data/crew.json`: records per member and role, projects with a board. Null in tests. */
  file: string | null;
  roster: () => CrewMember[];
  /** Direction, confirmed team memory and a short file listing of the project, for planning. */
  context: (root: string) => { brief: string; memory: string; files: string };
  /** Start a CLI session for a task; returns its id, or a queue id when every slot is taken. */
  startCli: (root: string, task: CrewTask, member: CrewMember, prompt: string) => { sessionId: string } | { queued: string };
  runLocal: (member: CrewMember, system: string, prompt: string) => Promise<string>;
  notify: (root: string, text: string) => void;
  changed: (root: string) => void;
  log: (level: "info" | "action" | "warn" | "error", text: string) => void;
  now?: () => number;
}

export class CrewManager {
  private book: RecordBook = new Map();
  private roots = new Set<string>();
  private planning = new Set<string>();
  private errors = new Map<string, string>();
  /** CLI session id → the task it works on. */
  private sessions = new Map<string, { root: string; taskId: string }>();
  /** What people said while a project had no board yet: it goes into the board planning makes. */
  private pending = new Map<string, RoomMessage[]>();
  private replying = new Set<string>();

  constructor(private deps: CrewDeps) {
    if (!deps.file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(deps.file, "utf8")) as { records?: CrewRecord[]; roots?: string[] };
      for (const r of raw.records ?? []) this.book.set(`${r.member}:${r.role}`, r);
      for (const r of raw.roots ?? []) this.roots.add(r);
    } catch {
      /* nothing saved yet */
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private persist(): void {
    if (!this.deps.file) return;
    try {
      writeJsonAtomic(this.deps.file, { records: [...this.book.values()], roots: [...this.roots] });
    } catch {
      /* still works in memory */
    }
  }

  records(): CrewRecord[] {
    return [...this.book.values()];
  }

  /** Projects that have a board. */
  knownRoots(): string[] {
    return [...this.roots].filter((r) => readBoard(r) !== null);
  }

  view(root: string): CrewBoard | null {
    const b = readBoard(root);
    if (!b) return this.planning.has(root) || this.errors.has(root) ? { root, name: path.basename(root), goal: "", createdAt: 0, tasks: [], estUsd: 0, estTopUsd: 0, spentUsd: 0, ready: [], planning: this.planning.has(root), error: this.errors.get(root) ?? null, thread: this.pending.get(root) ?? [], auto: false } : null;
    return viewBoard(root, b, this.deps.roster(), this.book, { planning: this.planning.has(root), error: this.errors.get(root) ?? null });
  }

  candidates(root: string, taskId: string) {
    const b = this.board(root);
    const t = this.task(b.tasks, taskId);
    // A person choosing sees every member that could take it, the local coder included.
    return route(t, this.members(root), this.book, { checkedVendors: this.checkedVendors(b.tasks, t), local: true });
  }

  private board(root: string) {
    const b = readBoard(root);
    if (!b) throw new RunnerError("not_found", "이 프로젝트에는 작업판이 없습니다. 목표를 먼저 나누세요");
    return b;
  }

  private task(tasks: CrewTask[], id: string): CrewTask {
    const t = tasks.find((x) => x.id === id);
    if (!t) throw new RunnerError("not_found", `작업 ${id} 없음`);
    return t;
  }

  private member(id: string | null): CrewMember {
    const m = this.deps.roster().find((x) => x.id === id);
    if (!m) throw new RunnerError("bad_request", "담당이 없습니다. 담당을 고르세요");
    if (!m.available) throw new RunnerError("busy", `${m.name}: ${m.note}`);
    return m;
  }

  private checkedVendors(tasks: CrewTask[], t: CrewTask): string[] {
    if (t.role !== "review") return [];
    const roster = this.deps.roster();
    return t.deps.map((d) => tasks.find((x) => x.id === d)).map((x) => roster.find((m) => m.id === (x?.by ?? x?.assignee))?.vendor).filter((v): v is CrewMember["vendor"] => !!v);
  }

  /** Add a line to a board's conversation (saved with the board). */
  private post(b: Stored, m: Omit<RoomMessage, "at">): void {
    const line: RoomMessage = { at: this.now(), ...m, who: m.who.slice(0, 40) || "?", text: redactSecrets(m.text).slice(0, 2000) };
    b.thread = [...(b.thread ?? []), line].slice(-MAX_THREAD);
  }

  private nameOf(id: string | null): string {
    return this.deps.roster().find((m) => m.id === id)?.name ?? id ?? "?";
  }

  private save(root: string, b: ReturnType<CrewManager["board"]>): void {
    writeBoard(root, b);
    this.roots.add(root);
    this.persist();
    this.deps.changed(root);
  }

  /** Split a goal into tasks and route each. Replaces a finished or idle board, never one with work running. */
  /** Members a board may use: only this PC's models when it was planned "local only". */
  private members(root: string | null, localOnly?: boolean): CrewMember[] {
    const all = this.deps.roster();
    const only = localOnly ?? (root ? readBoard(root)?.localOnly === true : false);
    return only ? all.filter((m) => m.vendor === "local") : all;
  }

  async plan(root: string, goal: string, opts: { localOnly?: boolean } = {}): Promise<void> {
    const localOnly = opts.localOnly === true;
    const brain = localOnly ? this.deps.localBrain : this.deps.brain;
    const text = goal.trim();
    if (!text) throw new RunnerError("bad_request", "목표를 쓰세요");
    if (this.planning.has(root)) throw new RunnerError("busy", "이미 나누는 중입니다");
    const old = readBoard(root);
    if (old?.tasks.some((t) => t.status === "running")) throw new RunnerError("busy", "진행 중인 작업이 있습니다. 끝난 뒤에 새 목표를 나누세요");
    if (!brain || brain.kind === "heuristic") throw new RunnerError("bad_request", localOnly ? "이 PC 모델이 없습니다. Ollama를 켜고 모델을 받으세요" : "목표를 나누려면 판단 엔진(API 키 또는 Claude Code CLI)이 필요합니다");
    if (localOnly && !this.members(null, true).some((m) => m.available && m.writes)) throw new RunnerError("bad_request", "파일을 고칠 로컬 참여자가 없습니다(Ollama와 Claude Code CLI가 필요)");
    this.planning.add(root);
    this.errors.delete(root);
    this.roots.add(root);
    this.deps.changed(root);
    try {
      const roster = this.members(null, localOnly);
      const answer = await brain.complete(PLAN_SYSTEM, [{ role: "user", content: planPrompt(text, { ...this.deps.context(root), members: roster }) }]);
      const parsed = answer ? parsePlan(answer) : null;
      if (!parsed) {
        this.errors.set(root, "반장이 작업을 나누지 못했습니다(답을 읽지 못함). 다시 해 보세요");
        this.pending.delete(root);
        return;
      }
      const tasks = assign(withReviews(parsed.map((p) => newTask(p)), (code) => reviewTask(code)), roster, this.book, false, localOnly);
      // The room goes on across goals: what was said before (and while planning) stays.
      const before = readBoard(root);
      const next: Stored = { goal: text, createdAt: this.now(), tasks, thread: [...(before?.thread ?? []), ...(this.pending.get(root) ?? [])], auto: before?.auto === true, ...(localOnly ? { localOnly: true } : {}) };
      this.pending.delete(root);
      this.post(next, { who: "반장", kind: "ai", text: `"${text.slice(0, 120)}"을 작업 ${tasks.length}개로 나눴습니다.\n${tasks.map((t) => `- ${ROLE_LABEL[t.role]} · ${t.title} → ${this.nameOf(t.assignee)}`).join("\n")}` });
      this.save(root, next);
      const b = this.view(root)!;
      this.deps.log("action", `작업반(${path.basename(root)}): "${text.slice(0, 60)}" → 작업 ${tasks.length}개, 추정 $${b.estUsd.toFixed(2)} (모두 강한 모델이면 $${b.estTopUsd.toFixed(2)})`);
      this.advance(root);
    } catch (e) {
      this.errors.set(root, `나누기 실패: ${(e as Error).message.slice(0, 200)}`);
    } finally {
      this.planning.delete(root);
      this.deps.changed(root);
    }
  }

  /** A person changes who takes a task. */
  reassign(root: string, taskId: string, memberId: string): void {
    const b = this.board(root);
    const t = this.task(b.tasks, taskId);
    if (t.status !== "todo") throw new RunnerError("bad_request", "시작 전 작업만 담당을 바꿀 수 있습니다");
    const m = this.members(root).find((x) => x.id === memberId);
    if (!m || !m.roles.includes(t.role) || (WRITE_ROLES.has(t.role) && !m.writes)) throw new RunnerError("bad_request", "그 참여자는 이 역할을 맡을 수 없습니다");
    const c = route(t, [m], this.book)[0];
    t.assignee = m.id;
    t.why = PICKED;
    t.estUsd = c?.estUsd ?? 0;
    this.save(root, b);
  }

  /** Start a task whose turn has come. Returns the packet for a web LLM. */
  start(root: string, taskId: string, who = "사람"): CrewPacket | null {
    const b = this.board(root);
    const t = this.task(b.tasks, taskId);
    if (!readyTasks(b.tasks).some((x) => x.id === t.id)) throw new RunnerError("bad_request", t.status === "todo" ? "앞 작업이 아직 끝나지 않았습니다" : "이미 시작했거나 끝난 작업입니다");
    const m = this.member(t.assignee);
    const roster = this.deps.roster();
    // What people said in the room since this goal was set goes in front of every task's instruction.
    const said = (b.thread ?? []).filter((x) => x.kind === "person" && x.at >= b.createdAt).slice(-5).map((x) => x.text);
    const prompt = taskPrompt(b.goal, t, b.tasks, roster, m.kind === "web", said, m.vendor === "local");
    t.startedAt = this.now();
    this.post(b, { who: "DevHub", kind: "system", text: m.kind === "web" ? `${m.name}: "${t.title}" 꾸러미를 만들었습니다. 웹 AI에 붙이고 답을 넣어 주세요` : `${m.name}가 "${t.title}"을 맡았습니다 (${who})`, taskId: t.id });
    if (m.kind === "web") {
      t.status = "paste";
      t.by = m.id;
      this.save(root, b);
      return { taskId: t.id, text: prompt };
    }
    t.status = "running";
    t.by = m.id;
    t.go = false;
    if (m.kind === "local") {
      this.save(root, b);
      void this.deps
        .runLocal(m, LOCAL_SYSTEM, prompt)
        .then((text) => this.complete(root, t.id, { ok: true, lines: text.split("\n"), summary: "", costUsd: 0 }))
        .catch((e: Error) => this.complete(root, t.id, { ok: false, lines: [e.message], summary: e.message, costUsd: 0 }));
    } else {
      const r = this.deps.startCli(root, t, m, prompt);
      t.sessionId = "sessionId" in r ? r.sessionId : `queued-${r.queued}`;
      if ("sessionId" in r) this.sessions.set(r.sessionId, { root, taskId: t.id });
      this.save(root, b);
    }
    this.deps.log("action", `작업반(${path.basename(root)}): ${t.title} → ${m.name} (${who})`);
    return null;
  }

  /** Every task whose turn has come (a person pressed "start all"). Returns how many started and packets waiting for paste. */
  startReady(root: string): { started: number; packets: CrewPacket[] } {
    const b = this.board(root);
    const packets: CrewPacket[] = [];
    let started = 0;
    for (const t of readyTasks(b.tasks)) {
      try {
        const p = this.start(root, t.id);
        if (p) packets.push(p);
        started += 1;
      } catch (e) {
        // Another task writes in the same folder now: this one starts when that ends.
        if ((e as RunnerError).code === "folder_busy") this.mark(root, t.id, true);
      }
    }
    return { started, packets };
  }

  private mark(root: string, taskId: string, go: boolean): void {
    const b = readBoard(root);
    const t = b?.tasks.find((x) => x.id === taskId);
    if (!b || !t) return;
    t.go = go;
    this.save(root, b);
  }

  /**
   * What starts by itself when its turn comes: free local work always; work that changes nothing once a
   * person has started this board; and anything a person already pressed start on. The rest waits for a tap.
   */
  private advance(root: string): void {
    const b = readBoard(root);
    if (!b) return;
    const roster = this.deps.roster();
    const waiting: string[] = [];
    const auto = b.auto === true;
    // Free local work starting on its own does not count as a person having started the board.
    const personStarted = b.tasks.some((t) => t.startedAt && roster.find((m) => m.id === t.by)?.kind !== "local");
    for (const t of readyTasks(b.tasks)) {
      const m = roster.find((x) => x.id === t.assignee);
      const free = m?.kind === "local";
      const readOnly = !WRITE_ROLES.has(t.role) && AUTO_ROLES.has(t.role) && personStarted;
      if (m && m.available && m.kind !== "web" && (free || readOnly || t.go || auto)) {
        try {
          this.start(root, t.id, "자동");
          continue;
        } catch {
          /* falls through to waiting */
        }
      }
      waiting.push(t.title);
    }
    if (waiting.length) this.deps.notify(root, `차례가 온 작업: ${waiting.join(", ")}`);
  }

  /** A CLI session ended: if it worked on a task, record what came out. */
  sessionEnded(entry: WorkLogEntry): boolean {
    let at = this.sessions.get(entry.id);
    if (!at) {
      // After a restart the map is gone: look the session up on the boards.
      for (const root of this.roots) {
        const t = readBoard(root)?.tasks.find((x) => x.sessionId === entry.id);
        if (t) at = { root, taskId: t.id };
      }
    }
    if (!at) return false;
    this.sessions.delete(entry.id);
    // Work meant to change files that changed none did not get done, whatever the AI says.
    const role = readBoard(at.root)?.tasks.find((t) => t.id === at.taskId)?.role;
    // DevHub's own files (the board itself, handoff records) do not count as the work.
    const changed = entry.git?.files.filter((f) => !/(^|\/)\.devhub\//.test(f.replace(/\\/g, "/"))) ?? [];
    const unchanged = !!role && WRITE_ROLES.has(role) && !!entry.git && changed.length === 0;
    const lines = unchanged ? [...entry.tail, "", `${RESULT_TAG} 바뀐 파일이 없습니다. ${extractResult(entry.tail, entry.summary).result}`] : entry.tail;
    this.complete(at.root, at.taskId, { ok: entry.status === "exited" && entry.exitCode === 0 && !unchanged, lines, summary: entry.summary, costUsd: entry.usage?.priced ? entry.usage.costUsd : null });
    return true;
  }

  /** A queued task got its session. */
  sessionStarted(root: string, taskId: string, sessionId: string): void {
    const b = readBoard(root);
    const t = b?.tasks.find((x) => x.id === taskId);
    if (!b || !t) return;
    t.sessionId = sessionId;
    this.sessions.set(sessionId, { root, taskId });
    this.save(root, b);
  }

  private complete(root: string, taskId: string, r: { ok: boolean; lines: string[]; summary: string; costUsd: number | null; by?: string }): void {
    const b = readBoard(root);
    const t = b?.tasks.find((x) => x.id === taskId);
    if (!b || !t || (t.status !== "running" && t.status !== "paste")) return;
    const { result, verdict } = extractResult(r.lines, r.summary);
    const ok = r.ok && verdict !== "fail";
    t.status = ok ? "done" : "failed";
    t.result = result;
    t.costUsd = r.costUsd;
    t.endedAt = this.now();
    if (r.by) t.by = r.by;
    const roster = this.deps.roster();
    const member = t.by && roster.some((m) => m.id === t.by) ? t.by : null;
    // A review or test that finds a problem did its job; the failure belongs to the code it checked.
    if (member) addRecord(this.book, member, t.role, t.role === "review" || t.role === "test" ? r.ok : ok, r.costUsd);
    if (verdict === "fail") {
      const w = nearestCode(b.tasks, t);
      if (w && w.by && roster.some((m) => m.id === w.by)) flipRecord(this.book, w.by, w.role);
    }
    const said = verdict === "fail" ? `고칠 점: ${result}` : verdict === "pass" ? `통과: ${result}` : ok ? result : `실패: ${result}`;
    this.post(b, { who: this.nameOf(t.by), kind: "ai", text: said || "(결과 없음)", taskId: t.id, verdict });
    this.save(root, b);
    const tag = verdict === "fail" ? "검토에서 고칠 점" : ok ? "끝" : "실패";
    this.deps.log(ok ? "info" : "warn", `작업반(${path.basename(root)}): ${t.title} ${tag}`);
    // Tasks still waiting for work behind this one get routed with what is known now.
    const fresh = readBoard(root)!;
    fresh.tasks = assign(fresh.tasks, this.members(root), this.book, false, fresh.localOnly === true);
    this.save(root, fresh);
    if (fresh.tasks.every((x) => ["done", "skipped"].includes(x.status))) {
      const v = this.view(root)!;
      this.deps.notify(root, `작업반 목표 완료: ${b.goal.slice(0, 80)}\n쓴 비용 약 $${v.spentUsd.toFixed(2)} (모두 강한 모델이었다면 약 $${v.estTopUsd.toFixed(2)})`);
    } else if (!ok) this.deps.notify(root, `${tag}: ${t.title}\n${result.slice(0, 300)}`);
    // Auto mode: what a review or test found goes back to the author by itself, a few rounds at most.
    if (fresh.auto && verdict === "fail") {
      const code = nearestCode(fresh.tasks, t);
      const rounds = code?.round ?? 0;
      if (code && rounds < MAX_AUTO_FIXES) {
        try {
          this.retry(root, t.id);
          const again = readBoard(root)!;
          this.post(again, { who: "DevHub", kind: "system", text: `자동 진행: 고칠 점을 ${this.nameOf(code.by ?? code.assignee)}에게 넘겼습니다 (${rounds + 1}/${MAX_AUTO_FIXES}번째)`, taskId: t.id });
          this.save(root, again);
        } catch {
          /* stays failed for a person */
        }
      } else if (code) {
        const again = readBoard(root)!;
        this.post(again, { who: "DevHub", kind: "system", text: `고치기를 ${MAX_AUTO_FIXES}번 했는데도 검토를 통과하지 못했습니다. 사람이 보고 정해 주세요`, taskId: t.id });
        this.save(root, again);
        this.deps.notify(root, `자동 고치기 ${MAX_AUTO_FIXES}번 뒤에도 통과 못함: ${t.title}`);
      }
    }
    this.advance(root);
  }

  /** The copy-and-paste packet of a task waiting for a web LLM's answer (again, e.g. after a reload). */
  packet(root: string, taskId: string): CrewPacket {
    const b = this.board(root);
    const t = this.task(b.tasks, taskId);
    if (t.status !== "paste") throw new RunnerError("bad_request", "붙여넣기를 기다리는 작업이 아닙니다");
    return { taskId: t.id, text: taskPrompt(b.goal, t, b.tasks, this.deps.roster(), true) };
  }

  /** Paste the answer a web LLM gave. */
  paste(root: string, taskId: string, text: string, who = "사람"): void {
    const b = this.board(root);
    const t = this.task(b.tasks, taskId);
    if (t.status !== "paste") throw new RunnerError("bad_request", "붙여넣기를 기다리는 작업이 아닙니다");
    const body = text.trim();
    if (!body) throw new RunnerError("bad_request", "답을 붙여 넣으세요");
    this.addNote(t, who, "웹 LLM 답을 붙여 넣음");
    writeBoard(root, b);
    this.complete(root, taskId, { ok: true, lines: body.split("\n"), summary: "", costUsd: 0 });
  }

  /** Anyone working on a task shares progress or a finding. */
  note(root: string, taskId: string, who: string, text: string): void {
    const b = this.board(root);
    const t = this.task(b.tasks, taskId);
    const body = text.trim();
    if (!body) throw new RunnerError("bad_request", "메모를 쓰세요");
    this.addNote(t, who, body);
    this.post(b, { who, kind: who === "사람" ? "person" : "ai", text: body, taskId: t.id });
    this.save(root, b);
  }

  private addNote(t: CrewTask, who: string, text: string): void {
    t.notes = [...t.notes, { at: this.now(), who: who.slice(0, 40) || "?", text: redactSecrets(text).slice(0, 800) }].slice(-MAX_NOTES);
  }

  /** Another tool (over MCP) takes a task whose turn has come. */
  claim(root: string, taskId: string, who: string): CrewTask {
    const b = this.board(root);
    const t = this.task(b.tasks, taskId);
    if (!readyTasks(b.tasks).some((x) => x.id === t.id)) throw new RunnerError("bad_request", "차례가 온 작업만 맡을 수 있습니다");
    const name = who.trim().slice(0, 40);
    if (!name) throw new RunnerError("bad_request", "맡는 쪽 이름이 필요합니다");
    t.status = "running";
    t.by = name;
    t.startedAt = this.now();
    this.addNote(t, name, "맡음");
    this.post(b, { who: "DevHub", kind: "system", text: `${name}가 "${t.title}"을 맡았습니다 (MCP)`, taskId: t.id });
    this.save(root, b);
    this.deps.log("action", `작업반(${path.basename(root)}): ${t.title} → ${name} (MCP)`);
    return t;
  }

  /** The tool that claimed a task reports it done (or failed). */
  finish(root: string, taskId: string, who: string, ok: boolean, result: string): void {
    const b = this.board(root);
    const t = this.task(b.tasks, taskId);
    if (t.status !== "running" || t.sessionId) throw new RunnerError("bad_request", "MCP로 맡은 진행 중 작업이 아닙니다");
    if (t.by !== who.trim().slice(0, 40)) throw new RunnerError("bad_request", `이 작업은 ${t.by}가 맡았습니다`);
    this.complete(root, taskId, { ok, lines: result.split("\n"), summary: result, costUsd: null, by: t.by ?? undefined });
  }

  skip(root: string, taskId: string): void {
    const b = this.board(root);
    const t = this.task(b.tasks, taskId);
    if (t.status === "running") throw new RunnerError("busy", "진행 중인 작업은 건너뛸 수 없습니다");
    t.status = "skipped";
    this.save(root, b);
    this.advance(root);
  }

  /**
   * Try again. A failed review becomes a fix by whoever did the work, with the review's points, and a
   * new review after it; tasks that waited for the old review wait for the new one.
   */
  retry(root: string, taskId: string): void {
    const b = this.board(root);
    const t = this.task(b.tasks, taskId);
    if (t.status !== "failed") throw new RunnerError("bad_request", "실패한 작업만 다시 할 수 있습니다");
    // A failed review or test points at code: the nearest code task it waited for (through reviews).
    const reviewed = t.role === "review" || t.role === "test" ? nearestCode(b.tasks, t) : undefined;
    if (reviewed) {
      const from = t.role === "test" ? "실패한 테스트" : "검토에서 나온 고칠 점";
      const fix = newTask({ id: `${reviewed.id}f${b.tasks.filter((x) => x.id.startsWith(`${reviewed.id}f`)).length + 1}`.slice(0, 12), title: `고치기: ${reviewed.title}`.slice(0, 80), role: "code", detail: `${reviewed.detail}\n\n${from}:\n${t.result}`, done: reviewed.done, deps: [], risk: reviewed.risk });
      fix.assignee = reviewed.by ?? reviewed.assignee;
      fix.why = `처음 작업한 참여자가 ${from}대로 고침`;
      fix.estUsd = reviewed.costUsd ?? reviewed.estUsd;
      fix.round = (reviewed.round ?? 0) + 1;
      const again = reviewTask(fix);
      if (t.role === "test") {
        // The same test runs again once the fix has passed its review.
        this.addNote(t, "DevHub", `실패를 "${fix.title}"로 넘김. 고친 뒤 다시 실행`);
        Object.assign(t, { status: "todo", deps: [again.id], sessionId: null, costUsd: null, by: null, startedAt: null, endedAt: null, result: "" });
        b.tasks.splice(b.tasks.indexOf(t), 0, fix, again);
      } else {
        for (const x of b.tasks) if (x.deps.includes(t.id)) x.deps = [...x.deps.filter((d) => d !== t.id), again.id];
        // The old review has done its job: its points went to the fix. Its result stays readable.
        t.status = "skipped";
        this.addNote(t, "DevHub", `고칠 점을 "${fix.title}"로 넘김`);
        b.tasks.splice(b.tasks.indexOf(t) + 1, 0, fix, again);
      }
      b.tasks = assign(b.tasks, this.members(root), this.book, false, b.localOnly === true);
    } else {
      Object.assign(t, { status: "todo", sessionId: null, result: "", costUsd: null, by: null, startedAt: null, endedAt: null });
    }
    this.save(root, b);
  }

  /**
   * A person says something in the room. With no board (or a finished one) it becomes the next goal
   * and planning starts (not awaited); while work goes on it is kept, put in front of every task that
   * starts from now, and the planner answers when there is a judgment engine.
   */
  say(root: string, text: string, who = "사람", ai = false): "planning" | "noted" {
    const body = text.trim().slice(0, 4000);
    if (!body) throw new RunnerError("bad_request", "할 말을 쓰세요");
    const b = readBoard(root);
    // Another AI (over MCP) speaks in the room: kept and shown, but it neither plans nor gets a reply,
    // so two AIs cannot keep each other talking.
    if (ai) {
      if (!b) throw new RunnerError("not_found", "이 프로젝트에는 작업판이 없습니다");
      this.post(b, { who, kind: "ai", text: body });
      this.save(root, b);
      return "noted";
    }
    const line: RoomMessage = { at: this.now(), who, kind: "person", text: redactSecrets(body) };
    const live = !!b && b.tasks.some((t) => !["done", "skipped"].includes(t.status));
    if (live || this.planning.has(root)) {
      if (b) {
        this.post(b, line);
        this.save(root, b);
      } else this.pending.set(root, [...(this.pending.get(root) ?? []), line]);
      void this.reply(root);
      return "noted";
    }
    if (this.deps.brain.kind === "heuristic") throw new RunnerError("bad_request", "목표를 나누려면 판단 엔진(API 키 또는 Claude Code CLI)이 필요합니다");
    if (b) {
      this.post(b, line);
      this.save(root, b);
    } else {
      this.pending.set(root, [line]);
      this.roots.add(root);
    }
    void this.plan(root, body).catch((e) => this.deps.log("error", `작업반 나누기: ${(e as Error).message}`));
    return "planning";
  }

  /** The planner answers what a person said, from the board and the recent conversation. */
  private async reply(root: string): Promise<void> {
    if (this.deps.brain.kind === "heuristic" || this.replying.has(root)) return;
    this.replying.add(root);
    try {
      const b = readBoard(root);
      if (!b) return;
      const recent = (b.thread ?? []).slice(-12).map((m) => `${m.who}: ${m.text.slice(0, 300)}`).join("\n");
      const answer = await this.deps.brain.complete(REPLY_SYSTEM, [{ role: "user", content: `${this.summary(root)}\n\n## 최근 대화\n${recent}` }]);
      if (!answer?.trim()) return;
      const fresh = readBoard(root);
      if (!fresh) return;
      this.post(fresh, { who: "반장", kind: "ai", text: answer.trim().slice(0, 1200) });
      this.save(root, fresh);
    } catch (e) {
      this.deps.log("warn", `작업반 반장 답: ${(e as Error).message.slice(0, 200)}`);
    } finally {
      this.replying.delete(root);
    }
  }

  /** Auto mode on or off (a person's choice, kept in the room). */
  setAuto(root: string, on: boolean, who = "사람"): void {
    const b = this.board(root);
    if ((b.auto === true) === on) return;
    b.auto = on;
    this.post(b, { who, kind: "person", text: on ? "자동 진행을 켰습니다. 파일을 고치는 작업도 차례가 오면 바로 시작하고, 검토에서 나온 고칠 점은 작성한 AI에게 바로 돌아갑니다" : "자동 진행을 껐습니다. 파일을 고치는 작업은 승인을 기다립니다" });
    this.save(root, b);
    if (on) this.advance(root);
  }

  /** The members, each with what it has done per role ("good at"). */
  roster(): Array<CrewMember & { record: CrewRecord[] }> {
    return this.deps.roster().map((m) => ({ ...m, record: [...this.book.values()].filter((r) => r.member === m.id) }));
  }

  /** A short text of a board for the chat and MCP clients. */
  summary(root: string): string {
    const v = this.view(root);
    if (!v || !v.goal) return "작업판이 없습니다";
    const roster = this.deps.roster();
    const name = (id: string | null) => roster.find((m) => m.id === id)?.name ?? id ?? "담당 없음";
    const lines = [`[${v.name}] 목표: ${v.goal}`, `추정 $${v.estUsd.toFixed(2)} · 쓴 $${v.spentUsd.toFixed(2)} · 모두 강한 모델이면 $${v.estTopUsd.toFixed(2)}`];
    for (const t of v.tasks) lines.push(`- ${t.id} [${t.status}${v.ready.includes(t.id) ? ", 차례" : ""}] ${ROLE_LABEL[t.role]} · ${t.title} → ${name(t.by ?? t.assignee)}${t.result ? ` · 결과: ${t.result.split("\n")[0].slice(0, 120)}` : ""}${t.notes.length ? ` · 메모 ${t.notes.length}` : ""}`);
    return lines.join("\n");
  }
}

/** The closest done code task a task depends on, directly or through the reviews it waits for. */
export function nearestCode(tasks: CrewTask[], t: CrewTask): CrewTask | undefined {
  const seen = new Set<string>();
  let frontier = [...t.deps].reverse();
  while (frontier.length) {
    const next: string[] = [];
    for (const id of frontier) {
      if (seen.has(id)) continue;
      seen.add(id);
      const x = tasks.find((y) => y.id === id);
      if (!x) continue;
      if (x.role === "code" && x.status === "done") return x;
      next.push(...[...x.deps].reverse());
    }
    frontier = next;
  }
  return undefined;
}
