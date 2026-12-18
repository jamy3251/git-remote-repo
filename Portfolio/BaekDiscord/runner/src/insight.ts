import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { KnowledgeKind, PatrolNote, RoomMessage, SupervisorEvent, WorkLogEntry } from "./protocol.js";
import type { Control } from "./control.js";
import { withTimeout, type Brain } from "./supervisor/brain.js";
import { RunnerError } from "./errors.js";
import { TokenLedger, usageText, weekStart } from "./tokens.js";
import { KnowledgeStore } from "./knowledge.js";
import { MinutesStore, type Utterance } from "./minutes.js";
import { PreviewManager } from "./preview.js";
import { cleanName } from "./skills.js";
import { redactSecrets } from "./security.js";
import type { AlertBook } from "./alerts.js";
import { inboxOf, quickBlocker, revertedShas, scorecard } from "./inbox.js";
import { readPolicy } from "./governance.js";
import { StoryStore } from "./story.js";
import { ResearchStore, claudeWebSearch, researchMarkdown, type Fetch } from "./research.js";
import type { ResearchRun } from "./protocol.js";

/**
 * 총괄 보강: token and usage management, project knowledge, meeting minutes, previews and the patrol,
 * next to Control (control.ts), which keeps freeze, reports, snapshots and shared skills.
 *
 * The patrol is the overall AI looking around on its own every few minutes: limits about to run out,
 * agreed reports nobody committed, stale knowledge, open action items, a freeze left on. It writes
 * notes for the dashboard, sends the urgent ones to the messenger once, and freezes the runner at the
 * weekly limit only when the person turned that on.
 */

type Reply = { status: number; body: unknown } | { status: number; bytes: Buffer; type: string };

interface DebateLike {
  id: string;
  topic: string;
  cwd: string;
  participants: Array<{ id: string; label: string }>;
  turns: Array<{ who: string; text: string; at: number; error?: boolean }>;
  verdict: string | null;
  moderator: string;
  state: string;
  updatedAt: number;
}

export interface InsightDeps {
  dataDir: string;
  control: Control;
  brain: Brain | null;
  worklog: (limit: number) => WorkLogEntry[];
  events: () => SupervisorEvent[];
  log: (level: SupervisorEvent["level"], sessionId: string | null, actor: SupervisorEvent["actor"], message: string) => void;
  notify: (text: string) => Promise<unknown>;
  resolveCwd: (cwd: string) => string;
  authorOf: (cwd: string) => string;
  debates: () => DebateLike[];
  debate: (id: string) => DebateLike | null;
  crewThread: (root: string) => RoomMessage[] | null;
  /** Team members who should read a change to these files (team.ts), or none. */
  reviewers?: (root: string, files: string[], author: string) => string[];
  playbookDir?: string | null;
  runnerUsage?: () => { inputTokens: number; outputTokens: number; calls: number; brain: string };
  claudeHome?: string;
  codexHome?: string;
  /** Tests: no timers. */
  noTimers?: boolean;
  /** Urgent alerts that must arrive (alerts.ts). Without it, urgent notes fall back to notify. */
  alerts?: AlertBook;
  /** Tests: where research sends its queries, and the web search stand-in. */
  researchFetch?: Fetch;
  webSearch?: ConstructorParameters<typeof ResearchStore>[0]["webSearch"];
}

const str = (v: unknown, n = 2000) => (typeof v === "string" ? v.slice(0, n) : "");
const KINDS: KnowledgeKind[] = ["readme", "doc", "handoff", "decision", "memory", "report", "minutes", "commit", "worklog", "skill", "playbook", "wiki", "research"];

export const SUGGEST_SYSTEM = `너는 개발팀의 스킬 편집자다. 반복된 막힘과 이미 정리된 해결법을 보고, Claude Code 스킬(SKILL.md)로 만들 만한 것을 최대 3개 고른다.
JSON 배열 하나로만 답한다: [{"name":"kebab-case","description":"언제 쓰는지 한 문장(트리거 낱말 포함)","content":"SKILL.md 본문(마크다운, 단계별, 200줄 이내)","why":"왜 스킬로 만들 만한지 한 줄"}]
- 자료에 있는 해결법만. 지어내지 않는다. 비밀값·개인 경로·이메일은 넣지 않는다.
- 한국어. 이모지 금지.`;

export class Insight {
  readonly ledger: TokenLedger;
  readonly knowledge: KnowledgeStore;
  readonly minutes: MinutesStore;
  readonly previews: PreviewManager;
  readonly story: StoryStore;
  readonly research: ResearchStore;
  private notes: PatrolNote[] = [];
  private patrolAt = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(private d: InsightDeps) {
    this.ledger = new TokenLedger({
      file: path.join(d.dataDir, "token-ledger.json"),
      claudeHome: d.claudeHome,
      codexHome: d.codexHome,
      rootOf: (cwd) => this.rootOf(cwd),
      runnerUsage: d.runnerUsage,
    });
    const saver = () => this.ledger.limits().saver;
    this.knowledge = new KnowledgeStore({
      dir: path.join(d.dataDir, "knowledge"),
      brain: d.brain,
      playbookDir: d.playbookDir ?? null,
      saver,
      worklog: (root) => d.worklog(500).filter((e) => this.rootOf(e.cwd) === root),
    });
    this.minutes = new MinutesStore({ brain: d.brain, saver });
    this.previews = new PreviewManager({ dir: path.join(d.dataDir, "previews") });
    this.story = new StoryStore({ brain: d.brain, authorOf: d.authorOf, saver });
    this.research = new ResearchStore({
      dir: path.join(d.dataDir, "research"),
      // A summary over 20-40 sources takes longer than a judgment.
      brain: d.brain ? withTimeout(d.brain, 300_000) : null,
      fetch: d.researchFetch,
      saver,
      webSearch: d.webSearch !== undefined ? d.webSearch : d.brain?.kind === "claude-cli" ? claudeWebSearch() : null,
      local: (root, query) => this.localSearch(root, query),
      context: (root, purpose) => this.researchContext(root, purpose),
      onDone: (run) => this.researchDone(run),
    });
    if (!d.noTimers) {
      // First scan a little after start (the first one reads up to 40 days of transcripts), then patrol.
      setTimeout(() => void this.ledger.scan(true).then(() => this.patrol()).catch(() => undefined), 15_000).unref();
      this.timer = setInterval(() => void this.ledger.scan().then(() => this.patrol()).catch(() => undefined), 10 * 60_000);
      this.timer.unref();
    }
  }

  saver(): boolean {
    return this.ledger.limits().saver;
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.previews.stopAll();
  }

  private rootCache = new Map<string, string | null>();
  private rootOf(cwd: string): string | null {
    if (this.rootCache.has(cwd)) return this.rootCache.get(cwd)!;
    let root: string | null = null;
    // Walk up to a folder with .git; no git process per transcript folder.
    let dir = path.resolve(cwd);
    for (let i = 0; i < 12; i++) {
      if (fs.existsSync(path.join(dir, ".git"))) {
        root = dir;
        break;
      }
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
    this.rootCache.set(cwd, root);
    return root;
  }

  private root(cwd: unknown): string {
    const c = str(cwd, 1000);
    if (!c) throw new RunnerError("bad_request", "폴더(cwd)를 주세요");
    const abs = this.d.resolveCwd(c);
    return this.rootOf(abs) ?? abs;
  }

  /** Knowledge for a change report or a new session: short, only what matches. */
  contextFor(root: string, query: string): string {
    try {
      return this.knowledge.context(root, query, 1500);
    } catch {
      return "";
    }
  }

  // ---------- minutes ----------

  talkOfDebate(id: string): { title: string; root: string; talk: Utterance[] } {
    const db = this.d.debate(id);
    if (!db) throw new RunnerError("not_found", "그런 토론이 없습니다");
    const label = new Map(db.participants.map((p) => [p.id, p.label]));
    const talk: Utterance[] = db.turns.filter((t) => !t.error).map((t) => ({ who: label.get(t.who) ?? t.who, kind: "ai", text: t.text, at: t.at }));
    if (db.verdict) talk.push({ who: `${label.get(db.moderator) ?? db.moderator}(정리)`, kind: "ai", text: db.verdict, at: db.updatedAt });
    // The folder the debate was opened on, not its git root: one repository may hold many projects.
    return { title: db.topic, root: db.cwd, talk };
  }

  async writeMinutes(input: { cwd?: unknown; from?: unknown; ref?: unknown; text?: unknown; title?: unknown }): Promise<ReturnType<MinutesStore["write"]>> {
    const from = input.from === "debate" || input.from === "crew" ? input.from : "text";
    if (from === "debate") {
      const t = this.talkOfDebate(str(input.ref, 80));
      return this.minutes.write({ root: t.root, title: str(input.title, 120) || t.title, talk: t.talk, source: { kind: "debate", ref: str(input.ref, 80) } });
    }
    const root = this.root(input.cwd);
    if (from === "crew") {
      const thread = this.d.crewThread(root);
      if (!thread?.length) throw new RunnerError("not_found", "이 폴더의 작업반 대화가 없습니다");
      return this.minutes.write({ root, title: str(input.title, 120) || "작업반 회의", talk: thread.map((m) => ({ who: m.who, kind: m.kind, text: m.text, at: m.at })), source: { kind: "crew", ref: null } });
    }
    // Pasted text: "이름: 말" lines become speakers; other lines continue the last speaker.
    const talk: Utterance[] = [];
    for (const line of str(input.text, 60_000).split(/\r?\n/)) {
      const m = /^\s*([^:：]{1,24})[:：]\s*(.+)$/.exec(line);
      if (m) talk.push({ who: m[1].trim(), kind: /AI|Claude|Codex|GPT|Gemini|봇/i.test(m[1]) ? "ai" : "person", text: m[2], at: Date.now() });
      else if (line.trim() && talk.length) talk[talk.length - 1].text += `\n${line.trim()}`;
      else if (line.trim()) talk.push({ who: "참석자", kind: "person", text: line.trim(), at: Date.now() });
    }
    return this.minutes.write({ root, title: str(input.title, 120) || "회의", talk, source: { kind: "text", ref: null } });
  }

  // ---------- skills (sharing between projects, usage, suggestions) ----------

  skillUsage(root: string | null) {
    const used = this.ledger.report().skills;
    const roots = root ? [root] : this.d.control.knownRoots();
    const shared = roots.flatMap((r) => this.d.control.skills.list(r).map((s) => ({ root: r, project: path.basename(r), name: s.name, installed: s.installed, current: s.current })));
    return { used, shared };
  }

  shareSkill(fromRoot: string, name: string, toRoot: string, by: string) {
    const n = cleanName(name);
    const src = this.d.control.skills.get(fromRoot, n);
    if (!src || src.current === null) throw new RunnerError("not_found", "보낼 스킬(승인된 버전)이 없습니다");
    if (fromRoot === toRoot) throw new RunnerError("bad_request", "같은 프로젝트입니다");
    const content = this.d.control.skills.content(fromRoot, n, src.current);
    const s = this.d.control.skills.propose(toRoot, { name: n, description: src.description, content, note: `${path.basename(fromRoot)}에서 받음(v${src.current})` }, by, by.startsWith("AI") || by === "관제 AI" ? "ai" : "person");
    // The receiving project now has something waiting: the overview and patrol should see it.
    this.d.control.remember(fromRoot);
    this.d.control.remember(toRoot);
    return s;
  }

  async suggestSkills(root: string): Promise<Array<{ name: string; description: string; content: string; why: string }>> {
    const radar = this.d.control.radar().slice(0, 8);
    const hits = this.knowledge.search(root, radar.map((r) => r.signature).join(" ") || "해결 방법 반복", 8, ["playbook", "decision", "memory", "handoff"]);
    if (!radar.length && !hits.length) return [];
    const brain = this.d.brain;
    if (!brain || brain.kind === "heuristic" || this.saver()) {
      return radar.slice(0, 3).map((r) => ({
        name: cleanName(`fix-${r.signature.replace(/[^a-z0-9]+/gi, "-").slice(0, 30)}`) || "fix-repeated",
        description: `"${(r.evidence[0]?.text ?? r.title).slice(0, 60)}" 같은 막힘이 다시 나올 때`,
        content: `# ${r.signature}\n\n## 언제\n- ${r.evidence[0]?.text ?? r.title}\n\n## 먼저 볼 것\n- (해결한 사람이 채우기)\n\n## 고치는 순서\n1. \n`,
        why: `최근 2주 ${r.count}번 반복(세션 ${r.sessions}개)`,
      }));
    }
    const ctx = [`반복된 막힘:\n${radar.map((r) => `- ${r.signature} (${r.count}번): ${r.evidence[0]?.text ?? r.title}`).join("\n") || "없음"}`, `정리된 자료:\n${hits.map((h, i) => `[${i + 1}] ${h.title} (${h.ref})\n${h.text.slice(0, 800)}`).join("\n\n") || "없음"}`].join("\n\n");
    const out = await brain.complete(SUGGEST_SYSTEM, [{ role: "user", content: ctx }]).catch(() => null);
    const m = out ? /\[[\s\S]*\]/.exec(out) : null;
    if (!m) return [];
    try {
      return (JSON.parse(m[0]) as Array<Record<string, unknown>>)
        .map((x) => ({ name: cleanName(str(x.name, 63)), description: str(x.description, 300), content: redactSecrets(str(x.content, 20_000)), why: str(x.why, 200) }))
        .filter((x) => x.name && x.content)
        .slice(0, 3);
    } catch {
      return [];
    }
  }

  // ---------- patrol ----------

  patrolNotes(): PatrolNote[] {
    return [...this.notes];
  }

  /** Look around once. Returns the notes; urgent new ones go to the messenger once. */
  patrol(now = Date.now()): PatrolNote[] {
    const notes: PatrolNote[] = [];
    const add = (level: PatrolNote["level"], text: string, action: PatrolNote["action"] = null, alertKey: string | null = null) => {
      const id = createHash("sha1").update(`${action?.kind ?? ""}|${action?.ref ?? ""}|${text.replace(/[\d.$%]+/g, "#")}`).digest("hex").slice(0, 10);
      notes.push({ id, at: now, level, text, action });
      if (alertKey && this.ledger.alertOnce(alertKey, now)) {
        if (this.d.alerts) void this.d.alerts.raise(alertKey, level === "high" ? "high" : "mid", text, now);
        else void this.d.notify(`[DevHub 총괄] ${text}`);
      }
    };
    // Usage and limits.
    const u = this.ledger.report(now);
    const lim = u.limits;
    const period = weekStart(now, lim.weekResetDay, lim.weekResetHour).since;
    if (u.week.percent !== null) {
      if (u.week.percent >= 100) {
        add("high", `주간 한도를 다 썼습니다(${u.week.percent}%)${lim.freezeAtLimit ? ". 전체 멈춤했습니다" : ""}`, lim.freezeAtLimit ? { kind: "resume" } : { kind: "saver" }, `week-100@${period}`);
        if (lim.freezeAtLimit && !this.d.control.frozen()) this.d.control.freeze("총괄 순찰", `주간 사용량 ${u.week.percent}%`);
      } else if (u.week.percent >= 90) add("high", `주간 한도 ${u.week.percent}% 사용. 남은 작업을 고르세요`, { kind: "saver" }, `week-90@${period}`);
      else if (u.week.percent >= 75) add("mid", `주간 한도 ${u.week.percent}% 사용(예상 ${u.week.projectedPercent ?? "-"}%)`, null, `week-75@${period}`);
    } else if (u.week.costUsd > 0) add("low", "사용 한도가 없어 남은 양을 모릅니다. Claude 앱의 % 하나만 넣으면 보정됩니다", { kind: "calibrate" });
    if (u.window.percent !== null && u.window.percent >= 90) add("mid", `5시간 창 ${u.window.percent}% 사용. 큰 작업은 조금 뒤에`);
    for (const p of u.byProject) if (p.budgetUsd && p.month.costUsd >= p.budgetUsd) add("high", `${p.name}: 이번 달 $${p.month.costUsd.toFixed(2)}로 예산 $${p.budgetUsd} 넘음`, null, `proj-${p.root}@${new Date(now).getMonth()}`);
    // Control state.
    const st = this.d.control.store.get();
    if (st.frozen && st.frozenAt && now - st.frozenAt > 2 * 3_600_000) add("mid", `전체 멈춤이 ${Math.round((now - st.frozenAt) / 3_600_000)}시간째입니다(${st.reason ?? ""})`, { kind: "resume" });
    // Reports, minutes, knowledge per project.
    for (const root of this.d.control.knownRoots()) {
      const name = path.basename(root);
      let list: ReturnType<Control["allReports"]> = [];
      try {
        list = this.d.control.reports.list(root);
      } catch {
        continue;
      }
      for (const r of list) {
        if (r.status === "approved" && now - (r.reviews.at(-1)?.at ?? r.createdAt) > 2 * 3_600_000) add("mid", `${name}: "${r.title}" 동의를 받고 2시간 넘게 커밋되지 않았습니다`, { kind: "commit-report", root, ref: r.id });
        if (r.status === "open" && now - r.createdAt > 2 * 86_400_000) add("low", `${name}: "${r.title}" 이틀째 검토 중`, { kind: "open-report", root, ref: r.id });
      }
      const acts = this.minutes.openActions(root).filter((a) => now - a.at > 3 * 86_400_000);
      if (acts.length) add("low", `${name}: 회의록 할 일 ${acts.length}개가 사흘 넘게 열려 있습니다(예: ${acts[0].text.slice(0, 50)})`, { kind: "make-minutes", root, ref: acts[0].minutesId });
      try {
        const ks = this.knowledge.status(root);
        if (ks.wikiAt && ks.commitsSinceWiki >= 30) add("low", `${name}: 안내 페이지 이후 커밋 ${ks.commitsSinceWiki}개. 다시 쓸 때입니다`, { kind: "refresh-knowledge", root });
        else if (!ks.wikiAt && ks.chunks >= 60) add("low", `${name}: 자료 ${ks.chunks}조각이 있는데 안내 페이지가 없습니다`, { kind: "refresh-knowledge", root });
      } catch {
        /* unreadable project */
      }
    }
    // Debates that ended without minutes.
    const debatesNow = this.d.debates();
    const minuteRoots = new Set([...this.d.control.knownRoots(), ...debatesNow.map((db) => db.cwd)]);
    const withMinutes = new Set([...minuteRoots].flatMap((r) => this.minutes.list(r).map((m) => m.source.ref)));
    for (const db of debatesNow) if (db.state === "done" && now - db.updatedAt < 7 * 86_400_000 && !withMinutes.has(db.id)) add("low", `토론 "${db.topic.slice(0, 40)}"의 회의록이 없습니다`, { kind: "make-minutes", ref: db.id });
    const running = this.previews.list().filter((p) => p.state === "ready" || p.state === "shot");
    if (running.length) add("low", `미리보기 서버 ${running.length}개가 켜져 있습니다(30분 쓰지 않으면 저절로 꺼짐)`);
    const rank = { high: 0, mid: 1, low: 2 } as const;
    this.notes = notes.sort((a, b) => rank[a.level] - rank[b.level]).slice(0, 30);
    this.patrolAt = now;
    return this.patrolNotes();
  }

  patrolText(): string {
    const n = this.patrolAt ? this.notes : this.patrol();
    return n.length ? n.map((x) => `- [${x.level}] ${x.text}`).join("\n") : "순찰: 특이 사항 없음";
  }

  // ---------- routes ----------

  async handle(route: string, method: string, url: URL, body: () => Promise<unknown>, via: "local" | "tunnel" | "mcp"): Promise<Reply | null> {
    const q = (k: string) => url.searchParams.get(k);
    const human = via !== "mcp";
    const B = async () => ((await body()) ?? {}) as Record<string, unknown>;

    // usage
    if (route === "/usage" && method === "GET") {
      void this.ledger.scan().catch(() => undefined);
      return { status: 200, body: { usage: this.ledger.report() } };
    }
    if (route === "/usage/scan" && method === "POST") {
      await this.ledger.scan(true);
      return { status: 200, body: { usage: this.ledger.report() } };
    }
    if (route === "/usage/limits" && method === "POST") {
      if (!human) throw new RunnerError("bad_request", "AI는 한도를 바꿀 수 없습니다");
      const b = await B();
      this.ledger.setLimits(b);
      this.patrol();
      return { status: 200, body: { usage: this.ledger.report() } };
    }
    if (route === "/usage/calibrate" && method === "POST") {
      if (!human) throw new RunnerError("bad_request", "AI는 한도를 바꿀 수 없습니다");
      const b = await B();
      await this.ledger.scan(true);
      this.ledger.calibrate({ windowPercent: b.windowPercent as number, weekPercent: b.weekPercent as number });
      this.patrol();
      return { status: 200, body: { usage: this.ledger.report() } };
    }

    // knowledge
    if (route === "/knowledge" && method === "GET") return { status: 200, body: { status: this.knowledge.status(this.root(q("cwd"))) } };
    if (route === "/knowledge/search" && method === "GET") {
      const kinds = (q("kinds") ?? "").split(",").filter((k): k is KnowledgeKind => (KINDS as string[]).includes(k));
      return { status: 200, body: { hits: this.knowledge.search(this.root(q("cwd")), str(q("q"), 400), Math.min(30, Number(q("limit")) || 10), kinds) } };
    }
    if (route === "/knowledge/ask" && method === "POST") {
      const b = await B();
      return { status: 200, body: await this.knowledge.ask(this.root(b.cwd), str(b.question, 600)) };
    }
    if (route === "/knowledge/refresh" && method === "POST") {
      const b = await B();
      const root = this.root(b.cwd);
      this.knowledge.index(root, true);
      return { status: 200, body: { status: this.knowledge.status(root) } };
    }
    if (route === "/knowledge/wiki" && method === "GET") {
      const root = this.root(q("cwd"));
      let markdown: string | null = null;
      try {
        markdown = fs.readFileSync(path.join(root, ".devhub", "wiki.md"), "utf8");
      } catch {
        markdown = null;
      }
      return { status: 200, body: { markdown, status: this.knowledge.status(root) } };
    }
    if (route === "/knowledge/wiki" && method === "POST") {
      const b = await B();
      const root = this.root(b.cwd);
      const w = await this.knowledge.writeWiki(root);
      this.d.log("action", null, human ? "human" : "system", `안내 페이지 씀(${path.basename(root)}, ${w.by === "brain" ? "총괄 AI" : "규칙"})`);
      return { status: 200, body: { markdown: w.markdown, status: this.knowledge.status(root) } };
    }

    // minutes
    if (route === "/minutes" && method === "GET") {
      const root = this.root(q("cwd"));
      return { status: 200, body: { minutes: this.minutes.list(root), open: this.minutes.openActions(root) } };
    }
    if (route === "/minutes" && method === "POST") {
      const m = await this.writeMinutes(await B());
      this.d.log("action", null, human ? "human" : "system", `회의록 씀(${path.basename(m.root)}): ${m.title} · 결정 ${m.decisions.length} · 할 일 ${m.actions.length}`);
      return { status: 200, body: { minutes: m } };
    }
    const mt = route.match(/^\/minutes\/(mt-[0-9a-z-]{4,40})(?:\/(action))?$/);
    if (mt) {
      if (method === "GET") {
        const m = this.minutes.get(this.root(q("cwd")), mt[1]);
        if (!m) throw new RunnerError("not_found", "회의록이 없습니다");
        return { status: 200, body: { minutes: m } };
      }
      if (method === "POST" && mt[2] === "action") {
        const b = await B();
        return { status: 200, body: { minutes: this.minutes.setAction(this.root(b.cwd), mt[1], Number(b.index), b.done === true) } };
      }
    }

    // previews
    if (route === "/previews" && method === "GET") return { status: 200, body: { previews: this.previews.list() } };
    if (route === "/previews" && method === "POST") {
      if (via === "tunnel" && !human) throw new RunnerError("remote_forbidden", "원격에서는 미리보기를 켤 수 없습니다");
      const b = await B();
      const cwd = this.d.resolveCwd(str(b.cwd, 1000));
      const root = this.rootOf(cwd) ?? cwd;
      let run = await this.previews.start({ root, cwd, url: str(b.url, 500) || null, reportId: str(b.reportId, 60) || null });
      if (run.state === "ready" && b.shoot !== false) run = await this.previews.shoot(run.id, { path: str(b.path, 300) || null });
      if (run.reportId && run.shots.length) this.attach(run.id, run.reportId, human ? this.d.authorOf(root) : "AI");
      return { status: 200, body: { preview: this.previews.get(run.id) ?? run, log: this.previews.logOf(run.id).slice(-20) } };
    }
    const pv = route.match(/^\/previews\/(pv-[\w-]{4,20})(?:\/(shoot|stop|attach|log|shot\/([\w-]+\.png)))?$/);
    if (pv) {
      const id = pv[1];
      if (method === "GET" && pv[3]) {
        const buf = this.previews.readShot(id, pv[3]);
        if (!buf) throw new RunnerError("not_found", "그림이 없습니다");
        return { status: 200, bytes: buf, type: "image/png" };
      }
      if (method === "GET" && pv[2] === "log") return { status: 200, body: { log: this.previews.logOf(id) } };
      if (method === "GET" && !pv[2]) return { status: 200, body: { preview: this.previews.get(id) } };
      if (method === "POST" && pv[2] === "shoot") {
        const b = await B();
        return { status: 200, body: { preview: await this.previews.shoot(id, { path: str(b.path, 300) || null }) } };
      }
      if (method === "POST" && pv[2] === "stop") return { status: 200, body: { preview: this.previews.stop(id) } };
      if (method === "POST" && pv[2] === "attach") {
        const b = await B();
        const p = this.previews.get(id);
        if (!p) throw new RunnerError("not_found", "그런 미리보기가 없습니다");
        const r = this.attach(id, str(b.reportId, 60), this.d.authorOf(p.root));
        return { status: 200, body: { report: r } };
      }
    }

    // morning inbox and scorecard
    if (route === "/inbox" && method === "GET") return { status: 200, body: { items: this.inbox(), alerts: this.d.alerts?.open() ?? [] } };
    if (route === "/inbox/approve" && method === "POST") {
      if (!human) throw new RunnerError("bad_request", "AI는 동의할 수 없습니다");
      const b = await B();
      const items = Array.isArray(b.items) ? (b.items as Array<Record<string, unknown>>).slice(0, 50) : [];
      const done: string[] = [];
      const skipped: Array<{ id: string; why: string }> = [];
      for (const it of items) {
        const root = this.root(it.root);
        const id = str(it.id, 60);
        try {
          const me = this.d.authorOf(root);
          const r = this.d.control.reports.get(root, id);
          // Checked again here: the list on the screen may be old.
          const why = quickBlocker(r, me, readPolicy(root));
          if (why) {
            skipped.push({ id, why });
            continue;
          }
          this.d.control.reports.review(root, id, { by: me, kind: "person", verdict: "approve", note: str(b.note, 300) || "결재함에서 한꺼번에 동의(작고 위험 낮음)" });
          done.push(id);
        } catch (e) {
          skipped.push({ id, why: (e as Error).message.slice(0, 120) });
        }
      }
      if (done.length) this.d.log("action", null, "human", `결재함에서 ${done.length}개 동의${skipped.length ? `, ${skipped.length}개 건너뜀` : ""}`);
      return { status: 200, body: { done, skipped, items: this.inbox() } };
    }
    if (route === "/scorecard" && method === "GET") return { status: 200, body: { rows: this.scorecard() } };
    if (route === "/alerts" && method === "GET") return { status: 200, body: { alerts: this.d.alerts?.all() ?? [] } };
    if (route === "/alerts/ack" && method === "POST") {
      if (!human) throw new RunnerError("bad_request", "AI는 알림을 확인 처리할 수 없습니다");
      const b = await B();
      const n = this.d.alerts?.ack(str(b.id, 40) || "all", this.d.authorOf(process.cwd())) ?? 0;
      return { status: 200, body: { acked: n, alerts: this.d.alerts?.all() ?? [] } };
    }

    // story and contribution tree
    if (route === "/story" && method === "GET") {
      const roots = this.storyRoots({ cwd: q("cwd"), scope: q("scope") });
      const aliases = (q("aliases") ?? "").split(",").map((a) => a.trim()).filter(Boolean).slice(0, 10);
      return { status: 200, body: { report: this.story.build(roots, { person: q("person"), aliases }).report } };
    }
    if (route === "/story/write" && method === "POST") {
      const b = await B();
      const roots = this.storyRoots(b);
      const aliases = Array.isArray(b.aliases) ? (b.aliases as unknown[]).map((a) => str(a, 60)).filter(Boolean).slice(0, 10) : [];
      const person = str(b.person, 60) || null;
      const saveTo = b.save === false ? null : roots.length === 1 ? path.join(roots[0], ".devhub", "story.md") : path.join(this.d.dataDir, "story-all.md");
      const out = await this.story.write(roots, { person, aliases, saveTo });
      return { status: 200, body: out };
    }

    // purpose research
    if (route === "/research" && method === "GET") return { status: 200, body: { runs: this.research.list() } };
    if (route === "/research" && method === "POST") {
      const b = await B();
      const purpose = str(b.purpose, 2000).trim();
      if (purpose.length < 8) throw new RunnerError("bad_request", "목적을 한두 문장으로 적어 주세요");
      const root = str(b.cwd, 1000) ? this.d.resolveCwd(str(b.cwd, 1000)) : null;
      const previous = str(b.previous, 40) || null;
      const run = this.research.start({ purpose, root, depth: b.depth === "deep" ? "deep" : "quick", previous: previous && this.research.get(previous) ? previous : null });
      this.d.log("action", null, human ? "human" : "supervisor", `조사 시작: ${purpose.split("\n")[0].slice(0, 60)}`);
      return { status: 200, body: { run } };
    }
    const rs = route.match(/^\/research\/(rs-[A-Za-z0-9-]{1,40})(\/md)?$/);
    if (rs && method === "GET") {
      const run = this.research.get(rs[1]);
      if (!run) throw new RunnerError("not_found", "그 조사가 없습니다");
      if (rs[2]) return { status: 200, bytes: Buffer.from(researchMarkdown(run), "utf8"), type: "text/markdown; charset=utf-8" };
      return { status: 200, body: { run } };
    }

    // patrol
    if (route === "/patrol" && method === "GET") return { status: 200, body: { notes: this.patrolAt ? this.patrolNotes() : this.patrol(), at: this.patrolAt } };
    if (route === "/patrol/run" && method === "POST") return { status: 200, body: { notes: this.patrol(), at: this.patrolAt } };

    // skills extras
    if (route === "/skills/usage" && method === "GET") return { status: 200, body: this.skillUsage(q("cwd") ? this.root(q("cwd")) : null) };
    if (route === "/skills/share" && method === "POST") {
      const b = await B();
      const from = this.root(b.from);
      const to = this.root(b.to);
      const s = this.shareSkill(from, str(b.name, 80), to, human ? this.d.authorOf(to) : `AI · ${str(b.who, 40) || "MCP"}`);
      return { status: 200, body: { skill: s } };
    }
    if (route === "/skills/suggest" && method === "POST") {
      const b = await B();
      return { status: 200, body: { drafts: await this.suggestSkills(this.root(b.cwd)) } };
    }
    return null;
  }

  inbox() {
    const items = inboxOf(
      this.d.control.knownRoots().map((root) => {
        let reports: ReturnType<Control["allReports"]> = [];
        try {
          reports = this.d.control.reports.list(root).map((r) => (r.status === "open" || r.status === "approved" ? this.d.control.reports.get(root, r.id) : r));
        } catch {
          reports = [];
        }
        return { root, project: path.basename(root), reports, me: this.d.authorOf(root), policy: readPolicy(root) };
      }),
    );
    const pick = this.d.reviewers;
    if (!pick) return items;
    return items.map((it) => {
      try {
        const reviewers = pick(it.root, it.report.files.map((f) => f.path), it.report.author);
        return reviewers.length ? { ...it, reviewers } : it;
      } catch {
        return it;
      }
    });
  }

  scorecard() {
    return scorecard(this.d.control.knownRoots().map((root) => ({ reports: (() => { try { return this.d.control.reports.list(root); } catch { return []; } })(), reverted: revertedShas(root) })));
  }

  /** The project's own knowledge, and the same search over the person's other known projects. */
  private localSearch(root: string | null, query: string) {
    // The folder itself: a project inside a bigger repository is searched on its own.
    const kr = root;
    const own = kr ? this.knowledge.search(kr, query, 8).filter((h) => h.kind !== "research") : [];
    const others = this.d.control
      .knownRoots()
      // A repository that contains this folder is not another project.
      .filter((r) => !kr || !(path.resolve(kr) + path.sep).toLowerCase().startsWith((path.resolve(r) + path.sep).toLowerCase()))
      .slice(0, 12)
      .flatMap((r) => {
        try {
          return this.knowledge.search(r, query, 3).filter((h) => h.kind !== "commit" && h.kind !== "research").map((h) => ({ ...h, project: path.basename(r) }));
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 6);
    return { own, others };
  }

  /** What the project already is, so the plan asks about what is missing rather than what exists. */
  private researchContext(root: string | null, purpose: string): string {
    if (!root) return "";
    const kr = root;
    const parts: string[] = [`프로젝트: ${path.basename(root)}`];
    try {
      const s = this.story.build([root]).report.summary;
      if (s.topFields.length) parts.push(`지금까지 일한 분야: ${s.topFields.map((f) => `${f.field} ${f.share}%`).join(", ")} (커밋 ${s.commits}개)`);
    } catch {
      /* not a repository */
    }
    const k = this.knowledge.context(kr, purpose, 2500);
    if (k) parts.push(k);
    return parts.join("\n");
  }

  private researchDone(run: ResearchRun): void {
    if (run.root) {
      try {
        const dir = path.join(run.root, ".devhub", "research");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `${run.id}.md`), researchMarkdown(run), "utf8");
      } catch {
        /* the run is still kept in the runner */
      }
    }
    this.d.log("info", null, "supervisor", `조사 끝: ${run.purpose.split("\n")[0].slice(0, 60)} (자료 ${run.sources.length}건${run.failures.length ? `, 실패 출처 ${run.failures.length}` : ""})`);
  }

  private storyRoots(b: { cwd?: unknown; scope?: unknown }): string[] {
    if (b.scope === "all") {
      const extra = str(b.cwd, 1000) ? [this.d.resolveCwd(str(b.cwd, 1000))] : [];
      const roots = [...new Set([...extra, ...this.d.control.knownRoots()])].filter((r) => fs.existsSync(r));
      if (!roots.length) throw new RunnerError("bad_request", "아는 프로젝트가 없습니다. 폴더를 골라 주세요");
      return roots;
    }
    const c = str(b.cwd, 1000);
    if (!c) throw new RunnerError("bad_request", "폴더(cwd)를 주세요");
    return [this.d.resolveCwd(c)];
  }

  /** Put a preview's newest shots (one per size) on a report. */
  private attach(previewId: string, reportId: string, by: string) {
    const p = this.previews.get(previewId);
    if (!p) throw new RunnerError("not_found", "그런 미리보기가 없습니다");
    const newest = new Map<string, (typeof p.shots)[number]>();
    for (const s of p.shots) if (!newest.has(`${s.width}x${s.height}`)) newest.set(`${s.width}x${s.height}`, s);
    const shots = [...newest.values()].map((s) => ({ name: s.name, width: s.width, height: s.height, png: this.previews.readShot(previewId, s.file)! })).filter((s) => s.png);
    if (!shots.length) throw new RunnerError("bad_request", "붙일 그림이 없습니다. 먼저 찍으세요");
    return this.d.control.reports.attachPreview(p.root, reportId, shots, by);
  }

  // ---------- the overall AI's tools ----------

  chatTools(): Record<string, { doc: string; run: (args: Record<string, unknown>) => Promise<string> | string }> {
    return {
      usage_status: {
        doc: 'usage_status {} — 토큰·사용량: 5시간 창·주간(한도 대비 %, 이 속도의 예상), 오늘·이번 달, 프로젝트·모델별, 캐시 비율, 아끼는 법. 이 PC의 모든 Claude Code·Codex 대화를 셈(API 정가 환산). "얼마나 썼어", "한도", "토큰"에.',
        run: async () => {
          await this.ledger.scan();
          return usageText(this.ledger.report());
        },
      },
      usage_calibrate: {
        doc: 'usage_calibrate {"weekPercent":87,"windowPercent":40} — 사용자가 Claude 앱에서 본 사용량 %를 말했을 때 한도를 보정. 사용자가 숫자를 말했을 때만.',
        run: async (a) => {
          await this.ledger.scan(true);
          const l = this.ledger.calibrate({ weekPercent: a.weekPercent as number, windowPercent: a.windowPercent as number });
          return `보정했습니다: 주간 한도 ≈ $${l.weekUsd ?? "-"}, 5시간 ≈ $${l.windowUsd ?? "-"} (API 정가 환산)\n${usageText(this.ledger.report())}`;
        },
      },
      knowledge_ask: {
        doc: 'knowledge_ask {"root":"프로젝트 폴더","question":"..."} — 프로젝트 지식(문서·팀 기억·결정·인계·보고서·회의록·스킬·난제 사전·커밋)에서 찾아 근거 번호와 함께 답함. "예전에 왜 이렇게 했지", "이 프로젝트 규칙", 작업 지시 전 배경 확인에.',
        run: async (a) => {
          const r = await this.knowledge.ask(this.root(a.root ?? a.cwd), str(a.question, 600));
          return `${r.answer}\n\n근거:\n${r.hits.slice(0, 6).map((h, i) => `[${i + 1}] ${h.kind} · ${h.ref} · ${h.title}`).join("\n")}`;
        },
      },
      wiki_write: {
        doc: 'wiki_write {"root":"..."} — 프로젝트 안내 페이지(.devhub/wiki.md)를 자료에서 새로 씀: 목적·구조·결정·자주 막히는 곳·용어·진행 중. 새 사람·새 AI가 읽을 첫 페이지. 1분쯤.',
        run: async (a) => {
          const w = await this.knowledge.writeWiki(this.root(a.root ?? a.cwd));
          return `썼습니다(${w.by === "brain" ? "총괄 AI" : "규칙"}). 앞부분:\n${w.markdown.split("\n").slice(1, 14).join("\n")}`;
        },
      },
      minutes_write: {
        doc: 'minutes_write {"from":"debate|crew|text","ref":"토론 id(debate일 때)","root":"폴더(crew·text)","text":"붙여 넣은 대화(text)","title":"선택"} — 회의록: 안건·오간 이야기·결정·할 일(맡은 사람)·남은 질문. 결정은 팀 기억 제안으로 올라감(다른 사람이 확인).',
        run: async (a) => {
          const m = await this.writeMinutes({ cwd: a.root ?? a.cwd, from: a.from, ref: a.ref, text: a.text, title: a.title });
          return `회의록 ${m.id}: ${m.title}\n결정: ${m.decisions.join(" / ") || "없음"}\n할 일: ${m.actions.map((x) => `${x.text}${x.owner ? `(${x.owner})` : ""}`).join(" / ") || "없음"}\n남은 질문: ${m.questions.join(" / ") || "없음"}`;
        },
      },
      preview: {
        doc: 'preview {"root":"프로젝트 폴더","url":"선택: 이미 켜진 localhost 주소","path":"선택: /page","report":"선택: 붙일 보고서 id"} — 프로젝트를 띄워(dev 스크립트나 index.html) PC·폰 너비 화면을 찍음. 보고서 id를 주면 보고서에 붙임. 화면이 바뀐 변경을 보고할 때.',
        run: async (a) => {
          const cwd = this.d.resolveCwd(str(a.root ?? a.cwd, 1000));
          let run = await this.previews.start({ root: this.rootOf(cwd) ?? cwd, cwd, url: str(a.url, 500) || null, reportId: str(a.report, 60) || null });
          if (run.state !== "ready") return `미리보기 실패: ${run.error}`;
          run = await this.previews.shoot(run.id, { path: str(a.path, 300) || null });
          if (run.reportId) this.attach(run.id, run.reportId, "관제 AI");
          return `미리보기 ${run.id} (${run.command}, ${run.url}): ${run.shots.length}장 찍음${run.reportId ? `, 보고서 ${run.reportId}에 붙임` : ""}. 관제 화면 "프리뷰"에서 봄`;
        },
      },
      inbox: {
        doc: "inbox {} — 아침 결재함: 고칠 것(반대·파일 바뀜), 커밋만 남은 것, 열어 볼 것(위험·보호 경로), 한꺼번에 동의해도 되는 작은 것. 동의는 사용자가 화면에서.",
        run: () => {
          const items = this.inbox();
          if (!items.length) return "결재함이 비었습니다";
          const L = { fix: "고칠 것", commit: "커밋만", look: "열어 볼 것", quick: "한꺼번에 가능" } as const;
          return items.slice(0, 20).map((i) => `- [${L[i.lane]}] ${i.project}: ${i.report.title} (${i.report.id}) · ${i.reason}`).join("\n");
        },
      },
      scorecard: {
        doc: "scorecard {} — AI 성적표: 작성자(AI·사람)별 보고서 수, 첫 번에 동의받은 수, 반대, 다시 만듦, 커밋, 나중에 되돌려진 커밋, 커밋까지 걸린 시간. 어느 AI에 얼마나 맡길지 정할 때.",
        run: () => this.scorecard().map((r) => `- ${r.author}(${r.kind === "ai" ? "AI" : "사람"}): 보고서 ${r.reports}, 첫 번 동의 ${r.approvedFirstTime}, 반대 ${r.rejected}, 다시 만듦 ${r.rebuilt}, 커밋 ${r.committed}, 되돌림 ${r.reverted}${r.medianToCommitMin !== null ? `, 커밋까지 중앙 ${r.medianToCommitMin}분` : ""}`).join("\n") || "아직 보고서가 없습니다",
      },
      story: {
        doc: "story {cwd?, scope?: 'project'|'all', person?} — 프로젝트 이야기와 기여 나무 요약: 분야별 내 몫, AI와 함께한 커밋, 장(시기)별 흐름, 함께한 사람.",
        run: (a: Record<string, unknown>) => {
          const roots = this.storyRoots({ cwd: a.cwd ?? process.cwd(), scope: a.scope });
          const r = this.story.build(roots, { person: str(a.person, 60) || null }).report;
          return [
            `${r.person}: 커밋 ${r.summary.mineCommits}/${r.summary.commits} (AI와 함께 ${r.summary.withAi}), 분야 ${r.summary.topFields.map((f) => `${f.field} ${f.share}%`).join(", ")}`,
            ...r.chapters.map((c) => `- ${c.title}: ${c.text.slice(0, 220)}`),
          ].join("\n");
        },
      },
      research: {
        doc: "research {purpose, cwd?, depth?: 'quick'|'deep'} — 목적에 맞춘 조사 시작(질문 설계→학술·GitHub·HN·위키·우리/다른 프로젝트 지식 수집→근거 확인된 요약). id를 돌려주고, research_get으로 결과를 본다.",
        run: (a: Record<string, unknown>) => {
          const purpose = str(a.purpose, 2000);
          if (purpose.trim().length < 8) return "목적을 한두 문장으로 주세요";
          const run = this.research.start({ purpose, root: str(a.cwd, 1000) ? this.d.resolveCwd(str(a.cwd, 1000)) : null, depth: a.depth === "deep" ? "deep" : "quick" });
          return `조사 시작: ${run.id}`;
        },
      },
      research_get: {
        doc: "research_get {id} — 조사 결과(요약·질문별 답과 근거 번호·다음 할 일·자료 목록).",
        run: (a: Record<string, unknown>) => {
          const run = this.research.get(str(a.id, 40));
          if (!run) return "그 조사가 없습니다";
          if (run.state === "running") return `진행 중: ${run.step} (${Math.round(run.progress * 100)}%)`;
          return researchMarkdown(run).slice(0, 8000);
        },
      },
      patrol: {
        doc: "patrol {} — 총괄 순찰: 한도 임박, 동의 받고 커밋 안 된 보고서, 오래된 검토, 열린 회의록 할 일, 낡은 안내 페이지, 회의록 없는 토론, 오래 켜진 전체 멈춤. control_status와 함께 쓰기.",
        run: () => this.patrolText(),
      },
      skill_share: {
        doc: 'skill_share {"from":"보낼 프로젝트","to":"받을 프로젝트","name":"스킬 이름"} — 한 프로젝트의 승인된 공유 스킬을 다른 프로젝트에 제안으로 보냄(받는 쪽 사람이 승인해야 설치).',
        run: (a) => {
          const s = this.shareSkill(this.root(a.from), str(a.name, 80), this.root(a.to), "관제 AI");
          return `보냈습니다: ${s.name} → ${path.basename(this.root(a.to))} (승인 기다림)`;
        },
      },
    };
  }
}
