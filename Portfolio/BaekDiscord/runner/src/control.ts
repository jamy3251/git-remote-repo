import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "./store/files.js";
import type { ChangeReport, ControlOverview, CreateSessionRequest, Policy, SessionInfo, SupervisorEvent, WorkLogEntry } from "./protocol.js";
import type { Brain } from "./supervisor/brain.js";
import { RunnerError } from "./errors.js";
import { ControlStore, dayStart, hasPolicyFile, readPolicy, writePolicy } from "./governance.js";
import { ReportStore, approversOf } from "./report.js";
import { SkillStore, lineDiff } from "./skills.js";
import { digestText, playbookDraft, radar, radarText } from "./radar.js";
import { changedFiles, dropSnapshot, getSnapshot, listSnapshots, repoRoot, requireRepo, restoreSnapshot, takeSnapshot } from "./snapshot.js";
import { memoryContext, readMemory } from "./memory.js";

/**
 * 총괄·통제: one place that ties the change reports, the git scratch snapshots, the shared skills, the
 * friction radar and the runner-wide controls together, for the HTTP routes, the control chat (the
 * overall AI) and the MCP tools the working AIs use.
 */

export interface ControlDeps {
  dataDir: string;
  brain: Brain;
  sessions: () => SessionInfo[];
  killSession: (id: string) => void;
  setPolicy: (id: string, policy: Policy) => void;
  queued: () => number;
  worklog: (limit: number) => WorkLogEntry[];
  events: () => SupervisorEvent[];
  log: (level: SupervisorEvent["level"], sessionId: string | null, actor: SupervisorEvent["actor"], message: string) => void;
  notify: (text: string) => Promise<unknown>;
  resolveCwd: (cwd: string) => string;
  authorOf: (cwd: string) => string;
  saver?: () => boolean;
  /** Urgent alert that must arrive (alerts.ts); falls back to notify. */
  alert?: (key: string, level: "high" | "mid", text: string) => void;
  knowledge?: (root: string, query: string) => string;
  /** Open asks for a person (asks.ts), shown first in the to-do list. */
  asks?: () => Array<{ id: string; title: string; from: string; blocking: boolean; root: string | null }>;
}

type Reply = { status: number; body: unknown } | { status: number; html: string };
type Who = { by: string; kind: "person" | "ai" };

const str = (v: unknown, n = 2000) => (typeof v === "string" ? v.slice(0, n) : "");
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 400)).slice(0, 500) : null);

export class Control {
  readonly store: ControlStore;
  readonly reports: ReportStore;
  readonly skills = new SkillStore();
  private rootCache = new Map<string, { at: number; root: string | null }>();
  private building = new Set<string>();
  /** Repositories a report, snapshot or skill was used in, kept across restarts (control-roots.json). */
  private seen: Set<string>;
  private seenFile: string;

  constructor(private d: ControlDeps) {
    this.store = new ControlStore(path.join(d.dataDir, "control.json"));
    this.seenFile = path.join(d.dataDir, "control-roots.json");
    try {
      this.seen = new Set((JSON.parse(fs.readFileSync(this.seenFile, "utf8")) as string[]).filter((r) => typeof r === "string"));
    } catch {
      this.seen = new Set();
    }
    this.reports = new ReportStore({
      brain: d.brain,
      memory: (root) => memoryContext(readMemory(root)),
      skills: (root) => this.skills.list(root).filter((s) => s.current !== null).map((s) => ({ name: s.name, description: s.description })),
      saver: () => d.saver?.() ?? false,
      knowledge: (root, q) => d.knowledge?.(root, q) ?? "",
    });
  }

  // ---------- roots ----------

  private rootOf(cwd: string): string | null {
    const hit = this.rootCache.get(cwd);
    if (hit && Date.now() - hit.at < 60_000) return hit.root;
    const root = fs.existsSync(cwd) ? repoRoot(cwd) : null;
    this.rootCache.set(cwd, { at: Date.now(), root });
    return root;
  }

  /**
   * Project folders inside a repository that holds several projects (one git repo for a whole workspace): the
   * nearest folder at or above each recent working folder that looks like a project of its own, below its repo root.
   * Empty when every project is its own repository.
   */
  knownProjects(): string[] {
    const MARK = ["package.json", "pyproject.toml", "Cargo.toml", "go.mod", "pubspec.yaml", "README.md", ".devhub"];
    const out = new Set<string>();
    const cwds = [...this.d.sessions().map((s) => s.cwd), ...this.d.worklog(200).map((e) => e.worktree?.original ?? e.cwd)];
    for (const c of new Set(cwds)) {
      const root = this.rootOf(c);
      if (!root || c.includes(`${path.sep}.devhub-worktrees${path.sep}`)) continue;
      const top = path.resolve(root).toLowerCase();
      let dir = path.resolve(c);
      let found: string | null = null;
      for (let i = 0; i < 30 && dir.toLowerCase() !== top && dir.toLowerCase().startsWith(top); i++) {
        if (MARK.some((m) => fs.existsSync(path.join(dir, m)))) found = dir;
        else if (found) break;
        const up = path.dirname(dir);
        if (up === dir) break;
        dir = up;
      }
      // Climb while folders keep looking like projects: web/ and runner/ of one project count as that project, and an unmarked folder in between ends the climb.
      if (found) out.add(found);
      if (out.size >= 30) break;
    }
    return [...out];
  }

  /** Repositories the runner has worked in lately (sessions, work log). */
  knownRoots(): string[] {
    const cwds = [...this.d.sessions().map((s) => s.cwd), ...this.d.worklog(200).map((e) => e.worktree?.original ?? e.cwd)];
    const out = new Set<string>([...this.seen].filter((r) => fs.existsSync(r)));
    for (const c of new Set(cwds)) {
      const r = this.rootOf(c);
      if (r && !r.includes(`${path.sep}.devhub-worktrees${path.sep}`)) out.add(r);
      if (out.size >= 30) break;
    }
    // One repo can come in under two spellings (a short 8.3 name and the long one): keep it once.
    const byReal = new Map<string, string>();
    for (const r of out) {
      let key = r;
      try {
        key = fs.realpathSync.native(r);
      } catch {
        /* gone */
      }
      if (!byReal.has(key.toLowerCase())) byReal.set(key.toLowerCase(), r);
    }
    return [...byReal.values()];
  }

  private root(cwd: unknown): string {
    if (typeof cwd !== "string" || !cwd.trim()) throw new RunnerError("bad_request", "cwd required");
    return this.remember(requireRepo(this.d.resolveCwd(cwd)));
  }

  remember(root: string): string {
    if (!this.seen.has(root)) {
      this.seen.add(root);
      try {
        writeJsonAtomic(this.seenFile, [...this.seen].slice(-50));
      } catch {
        /* kept in memory */
      }
    }
    return root;
  }

  // ---------- control ----------

  frozen(): boolean {
    return this.store.get().frozen;
  }

  /** Folders the work log remembers that are no longer on the disk: choosing one could only fail. */
  private goneFolders(): string[] {
    const cwds = new Set(this.d.worklog(500).map((e) => e.worktree?.original ?? e.cwd));
    return [...cwds].filter((f) => !fs.existsSync(f));
  }

  todayCost(now = Date.now()): number {
    const start = dayStart(now);
    return this.d.worklog(500).filter((e) => e.endedAt >= start).reduce((n, e) => n + (e.usage?.costUsd ?? 0), 0);
  }

  /** Called before any session starts. Frozen, or over today's budget (which freezes), refuses. */
  guardStart(req: CreateSessionRequest, via: string): void {
    const st = this.store.get();
    if (!st.frozen && st.dailyBudgetUsd !== null) {
      const cost = this.todayCost();
      if (cost >= st.dailyBudgetUsd) this.freeze("총괄 통제", `오늘 추정 비용 $${cost.toFixed(2)}이 한도 $${st.dailyBudgetUsd}를 넘음`);
    }
    if (this.frozen()) {
      const s = this.store.get();
      throw new RunnerError("busy", `전체 멈춤 중이라 새 작업을 시작하지 않습니다(${s.reason ?? "사유 없음"}, ${s.frozenBy ?? ""}). 관제 화면 "총괄 통제"에서 다시 시작하세요. 요청: ${via} ${req.name ?? req.preset}`);
    }
  }

  freeze(by: string, reason: string): ReturnType<ControlStore["get"]> {
    const policies: Record<string, string> = {};
    for (const s of this.d.sessions()) {
      if (s.status !== "running") continue;
      policies[s.id] = s.policy;
      if (s.policy !== "manual") this.d.setPolicy(s.id, "manual");
    }
    const st = this.store.freeze(by, reason, policies);
    this.d.log("warn", null, "system", `전체 멈춤(${by}): ${reason || "사유 없음"} · 실행 중 ${Object.keys(policies).length}개 세션을 수동으로`);
    const msg = `전체 멈춤: ${reason || "사유 없음"} (${by}). 새 작업 시작과 자율 응답을 멈췄습니다.`;
    if (this.d.alert) this.d.alert(`freeze@${Date.now()}`, "high", msg);
    else void this.d.notify(`[DevHub] ${msg}`);
    return st;
  }

  resume(by: string): ReturnType<ControlStore["get"]> {
    const { restore, ...st } = this.store.resume();
    const alive = new Set(this.d.sessions().filter((s) => s.status === "running").map((s) => s.id));
    for (const [id, p] of Object.entries(restore)) if (alive.has(id) && (p === "assist" || p === "auto")) this.d.setPolicy(id, p);
    this.d.log("action", null, "human", `전체 다시 시작(${by})`);
    return st;
  }

  stopAll(by: string): number {
    const running = this.d.sessions().filter((s) => s.status === "running");
    if (!this.frozen()) this.freeze(by, "비상 정지");
    for (const s of running) this.d.killSession(s.id);
    this.d.log("warn", null, "human", `비상 정지(${by}): 세션 ${running.length}개 종료`);
    return running.length;
  }

  overview(): ControlOverview {
    const st = this.store.get();
    const sessions = this.d.sessions();
    const running = sessions.filter((s) => s.status === "running");
    const reports: ControlOverview["reports"] = [];
    let pendingSkills = 0;
    const actions: ControlOverview["actions"] = [];
    for (const root of this.knownRoots()) {
      const list = this.reports.list(root);
      const live = list.filter((r) => r.status === "open" || r.status === "approved" || r.status === "rejected");
      const skills = this.skills.list(root);
      pendingSkills += skills.reduce((n, s) => n + s.versions.filter((v) => v.state === "proposed").length, 0);
      if (!live.length && !list.length) continue;
      const name = path.basename(root);
      reports.push({ root, name, open: live.filter((r) => r.status === "open").length, approved: live.filter((r) => r.status === "approved").length, risky: live.filter((r) => r.risk === "high").length, stale: 0 });
      for (const r of live) {
        if (r.status === "approved") actions.push({ level: "mid", text: `${name}: "${r.title}" 동의 받음, 커밋만 남음`, target: `${root}#${r.id}` });
        else if (r.status === "rejected") actions.push({ level: "mid", text: `${name}: "${r.title}"에 반대가 있습니다. 고친 뒤 다시 만드세요`, target: `${root}#${r.id}` });
        else actions.push({ level: r.risk === "high" ? "high" : "low", text: `${name}: "${r.title}" 동의 ${approversOf(r).length}/${r.requiredApprovals}${r.risk === "high" ? " · 위험 높음" : ""}`, target: `${root}#${r.id}` });
      }
    }
    const waiting = running.filter((s) => s.state === "waiting_input").length;
    const errored = running.filter((s) => s.state === "error").length;
    if (st.frozen) actions.unshift({ level: "high", text: `전체 멈춤 중: ${st.reason ?? ""}` });
    if (waiting) actions.unshift({ level: "mid", text: `입력을 기다리는 세션 ${waiting}개` });
    if (errored) actions.unshift({ level: "high", text: `오류 상태 세션 ${errored}개` });
    if (pendingSkills) actions.push({ level: "low", text: `승인 기다리는 스킬 버전 ${pendingSkills}개` });
    for (const a of (this.d.asks?.() ?? []).slice(0, 8).reverse()) actions.unshift({ level: a.blocking ? "high" : "mid", text: `${a.from}의 부탁${a.root ? `(${path.basename(a.root)})` : ""}: ${a.title}`, target: `ask:${a.id}` });
    const today = this.todayCost();
    if (st.dailyBudgetUsd !== null && today >= st.dailyBudgetUsd * 0.8) actions.unshift({ level: today >= st.dailyBudgetUsd ? "high" : "mid", text: `오늘 추정 비용 $${today.toFixed(2)} / 한도 $${st.dailyBudgetUsd}` });
    const rank = { high: 0, mid: 1, low: 2 } as const;
    return {
      frozen: st.frozen,
      frozenAt: st.frozenAt,
      frozenBy: st.frozenBy,
      reason: st.reason,
      dailyBudgetUsd: st.dailyBudgetUsd,
      todayCostUsd: Math.round(today * 100) / 100,
      sessions: { running: running.length, waiting, error: errored, queued: this.d.queued() },
      reports,
      skillsPending: pendingSkills,
      radarTop: this.radar().slice(0, 5),
      actions: actions.sort((a, b) => rank[a.level] - rank[b.level]).slice(0, 20),
    };
  }

  overviewText(): string {
    const o = this.overview();
    const lines = [`${o.frozen ? `전체 멈춤 중(${o.reason ?? ""}) · ` : ""}실행 ${o.sessions.running}(기다림 ${o.sessions.waiting}, 오류 ${o.sessions.error}) · 대기열 ${o.sessions.queued} · 오늘 $${o.todayCostUsd}${o.dailyBudgetUsd !== null ? `/$${o.dailyBudgetUsd}` : ""}`];
    for (const r of o.reports) lines.push(`보고서 ${r.name}: 검토 중 ${r.open}, 커밋 대기 ${r.approved}${r.risky ? `, 위험 ${r.risky}` : ""} (${r.root})`);
    if (o.actions.length) lines.push("할 일:", ...o.actions.slice(0, 8).map((a) => `- [${a.level}] ${a.text}`));
    if (o.radarTop.length) lines.push("반복된 막힘:", radarText(o.radarTop));
    return lines.join("\n");
  }

  radar() {
    return radar({ events: this.d.events(), worklog: this.d.worklog(500) });
  }

  allReports(): ChangeReport[] {
    return this.knownRoots().flatMap((r) => this.reports.list(r));
  }

  digest(): string {
    return digestText({ reports: this.allReports(), skills: this.knownRoots().map((root) => ({ root, skills: this.skills.list(root) })), radar: this.radar(), worklog: this.d.worklog(500) });
  }

  // ---------- reports ----------

  async makeReport(input: { cwd: string; paths?: string[] | null; title?: string; note?: string; author: string; source?: ChangeReport["source"] }): Promise<ChangeReport> {
    const root = this.remember(requireRepo(this.d.resolveCwd(input.cwd)));
    if (this.building.has(root)) throw new RunnerError("busy", "이 저장소의 보고서를 만드는 중입니다");
    this.building.add(root);
    try {
      // An AI's report names the person who runs that AI as answerable for it.
      const aiAuthor = input.source?.kind === "session" || input.source?.kind === "ai" || /^AI\b|관제 AI/.test(input.author);
      const r = await this.reports.create({ cwd: this.d.resolveCwd(input.cwd), paths: input.paths, title: input.title, note: input.note, author: input.author, source: input.source, owner: aiAuthor ? this.d.authorOf(root) : null });
      this.d.log("action", r.source.sessionId ?? null, input.source?.kind === "human" || !input.source ? "human" : "system", `보고서 만듦(${path.basename(root)}): ${r.title} · 파일 ${r.files.length}개 · ${r.risk === "high" ? "위험 높음" : r.risk === "mid" ? "확인 필요" : "위험 낮음"} · 동의 ${r.requiredApprovals}명 필요`);
      void this.d.notify(`[DevHub] 변경 보고서: ${r.title} (${path.basename(root)}, 파일 ${r.files.length}개 +${r.insertions} −${r.deletions}). 동의 ${r.requiredApprovals}명이 필요합니다.`);
      return r;
    } finally {
      this.building.delete(root);
    }
  }

  /**
   * A session that changed files ended: if the project wants it, the overall AI writes the report. A session in
   * its own worktree counts once its work is applied to the original folder (that is where the report reads).
   */
  async sessionEnded(entry: WorkLogEntry, tags: string[]): Promise<ChangeReport | null> {
    const files = entry.git?.files ?? [];
    if (tags.includes("review") || !files.length) return null;
    if (entry.worktree && (entry.worktree.state !== "applied" || entry.worktree.error)) return null;
    const cwd = entry.worktree ? entry.worktree.original : entry.cwd;
    const root = this.rootOf(cwd);
    if (!root || !hasPolicyFile(root) || !readPolicy(root).autoReport) return null;
    const changed = new Set(changedFiles(root).map((c) => c.path));
    const sub = path.relative(root, cwd).replace(/\\/g, "/");
    const paths = files.map((f) => (sub && !sub.startsWith("..") && !changed.has(f) ? `${sub}/${f}` : f)).filter((f) => changed.has(f));
    if (!paths.length) return null;
    return this.makeReport({
      cwd: root,
      paths,
      title: entry.goal ?? entry.name,
      author: `AI · ${entry.name}`.slice(0, 60),
      source: { kind: "session", sessionId: entry.id, sessionName: entry.name, goal: entry.goal, note: entry.summary || null },
    });
  }

  // ---------- routes ----------

  async handle(route: string, method: string, url: URL, body: () => Promise<unknown>, via: "local" | "tunnel" | "mcp"): Promise<Reply | null> {
    const q = (k: string) => url.searchParams.get(k);
    const human = (root: string): Who => ({ by: this.d.authorOf(root), kind: "person" });
    const who = (root: string, b: Record<string, unknown>): Who => (via === "mcp" ? { by: `AI · ${str(b.who, 50) || "MCP"}`, kind: "ai" } : human(root));

    if (route === "/control" && method === "GET") return { status: 200, body: { overview: this.overview(), digest: this.digest() } };
    if (route === "/control/freeze" && method === "POST") {
      if (via === "mcp") throw new RunnerError("bad_request", "AI는 전체 멈춤을 할 수 없습니다");
      const b = (await body()) as Record<string, unknown>;
      this.freeze(this.d.authorOf(process.cwd()), str(b.reason, 200));
      return { status: 200, body: { overview: this.overview() } };
    }
    if (route === "/control/resume" && method === "POST") {
      if (via === "mcp") throw new RunnerError("bad_request", "AI는 다시 시작할 수 없습니다");
      this.resume(this.d.authorOf(process.cwd()));
      return { status: 200, body: { overview: this.overview() } };
    }
    if (route === "/control/stop-all" && method === "POST") {
      const b = (await body()) as Record<string, unknown>;
      if (via !== "local") throw new RunnerError("remote_forbidden", "비상 정지는 PC에서만 합니다");
      if (b.confirm !== true) throw new RunnerError("bad_request", "confirm: true가 필요합니다");
      const n = this.stopAll(this.d.authorOf(process.cwd()));
      return { status: 200, body: { stopped: n, overview: this.overview() } };
    }
    if (route === "/control/budget" && method === "POST") {
      const b = (await body()) as Record<string, unknown>;
      this.store.setBudget(typeof b.dailyUsd === "number" ? b.dailyUsd : null);
      return { status: 200, body: { overview: this.overview() } };
    }
    if (route === "/control/digest" && method === "POST") {
      const text = this.digest();
      const b = (await body()) as Record<string, unknown>;
      if (b.send === true) await this.d.notify(text);
      return { status: 200, body: { text } };
    }
    if (route === "/radar" && method === "GET") return { status: 200, body: { items: this.radar() } };
    const draft = route.match(/^\/radar\/(p-[0-9a-f]{8})\/playbook$/);
    if (draft && method === "GET") {
      const item = this.radar().find((i) => i.id === draft[1]);
      if (!item) throw new RunnerError("not_found", "그 막힘이 없습니다");
      return { status: 200, body: { draft: playbookDraft(item) } };
    }

    if (route === "/governance" && method === "GET") {
      const root = this.root(q("cwd"));
      return { status: 200, body: { root, policy: readPolicy(root), saved: hasPolicyFile(root) } };
    }
    if (route === "/governance" && method === "POST") {
      const b = (await body()) as Record<string, unknown>;
      if (via === "mcp") throw new RunnerError("bad_request", "AI는 통제 규칙을 바꿀 수 없습니다");
      const root = this.root(b.cwd);
      const policy = writePolicy(root, b.policy);
      this.d.log("action", null, "human", `통제 규칙 저장(${path.basename(root)}): 동의 ${policy.requiredApprovals}명, 보호 경로 ${policy.protectedApprovals}명, 자동 보고서 ${policy.autoReport ? "켬" : "끔"}`);
      return { status: 200, body: { root, policy, saved: true } };
    }

    if (route === "/repo/changes" && method === "GET") {
      const root = this.root(q("cwd"));
      return { status: 200, body: { root, changes: changedFiles(root) } };
    }
    if (route === "/repos" && method === "GET") return { status: 200, body: { roots: this.knownRoots(), projects: this.knownProjects(), gone: this.goneFolders() } };

    if (route === "/snapshots" && method === "GET") {
      const root = this.root(q("cwd"));
      return { status: 200, body: { root, snapshots: listSnapshots(root).slice(0, 100) } };
    }
    if (route === "/snapshots" && method === "POST") {
      const b = (await body()) as Record<string, unknown>;
      const root = this.root(b.cwd);
      const w = who(root, b);
      const s = takeSnapshot(root, { paths: strs(b.paths), message: str(b.message, 200) || "임시 저장", author: w.by, cwd: this.d.resolveCwd(String(b.cwd)) });
      this.d.log("action", null, via === "mcp" ? "system" : "human", `임시 저장(${path.basename(root)}): ${s.message} · 파일 ${s.paths.length}개 · ${s.commit.slice(0, 10)}`);
      return { status: 200, body: { snapshot: s } };
    }
    const snapRoute = route.match(/^\/snapshots\/([A-Za-z0-9_-]{1,60})(?:\/(restore|drop))?$/);
    if (snapRoute) {
      const [, id, action] = snapRoute;
      if (!action && method === "GET") {
        const root = this.root(q("cwd"));
        return { status: 200, body: { snapshot: getSnapshot(root, id) } };
      }
      if (method === "POST" && action) {
        const b = (await body()) as Record<string, unknown>;
        if (via === "mcp") throw new RunnerError("bad_request", "AI는 임시 저장을 되돌리거나 지울 수 없습니다");
        const root = this.root(b.cwd);
        if (action === "drop") {
          dropSnapshot(root, id);
          return { status: 200, body: { ok: true } };
        }
        const r = restoreSnapshot(root, id, strs(b.paths), this.d.authorOf(root));
        this.d.log("action", null, "human", `임시 저장 되돌림(${path.basename(root)}): ${id} · 파일 ${r.restored.length}개${r.backup ? ` · 되돌리기 전 상태는 ${r.backup.id}` : ""}`);
        return { status: 200, body: r };
      }
    }

    if (route === "/reports" && method === "GET") {
      const cwd = q("cwd");
      const roots = cwd ? [this.root(cwd)] : this.knownRoots();
      return { status: 200, body: { reports: roots.flatMap((r) => this.reports.list(r)).slice(0, 200) } };
    }
    if (route === "/reports" && method === "POST") {
      const b = (await body()) as Record<string, unknown>;
      const root = this.root(b.cwd);
      const w = who(root, b);
      const r = await this.makeReport({ cwd: String(b.cwd), paths: strs(b.paths), title: str(b.title, 120), note: str(b.note, 1000), author: w.by, source: { kind: w.kind === "ai" ? "ai" : "human", note: str(b.note, 1000) || null } });
      return { status: 200, body: { report: r } };
    }
    const rep = route.match(/^\/reports\/(r-[A-Za-z0-9-]{1,40})(?:\/(html|review|commit|rebuild|log))?$/);
    if (rep) {
      const [, id, action] = rep;
      if (method === "GET") {
        const root = this.root(q("cwd"));
        if (action === "html") return { status: 200, html: this.reports.html(root, id) };
        if (action === "log") return { status: 200, body: { log: this.reports.log(root).filter((l) => l.report === id) } };
        if (!action) return { status: 200, body: { report: this.reports.get(root, id) } };
      }
      if (method === "POST") {
        const b = (await body()) as Record<string, unknown>;
        const root = this.root(b.cwd);
        const w = who(root, b);
        if (action === "review") {
          const verdict = b.verdict === "approve" || b.verdict === "reject" || b.verdict === "comment" || b.verdict === "ack" ? b.verdict : null;
          if (!verdict) throw new RunnerError("bad_request", "verdict: approve | reject | comment | ack");
          const r = this.reports.review(root, id, { by: w.by, kind: w.kind, verdict, note: str(b.note, 2000) });
          this.d.log("action", null, w.kind === "ai" ? "system" : "human", `보고서 ${verdict === "approve" ? "동의" : verdict === "reject" ? "반대" : verdict === "ack" ? "읽음 기록" : "의견"}(${w.by}): ${r.title}`);
          if (r.status === "approved") void this.d.notify(`[DevHub] 보고서 동의 완료: ${r.title} (${path.basename(root)}). 커밋할 수 있습니다.`);
          return { status: 200, body: { report: r } };
        }
        if (action === "commit") {
          if (w.kind === "ai") throw new RunnerError("bad_request", "AI는 커밋할 수 없습니다. 사람이 합니다");
          const r = this.reports.commit(root, id, w.by, str(b.message, 1500) || null);
          this.d.log("action", null, "human", `보고서 커밋 ${r.committed?.sha.slice(0, 10)}(${path.basename(root)}): ${r.title}`);
          return { status: 200, body: { report: r } };
        }
        if (action === "rebuild") {
          const r = await this.reports.rebuild(root, id, w.by);
          return { status: 200, body: { report: r } };
        }
      }
    }

    if (route === "/skills" && method === "GET") {
      const root = this.root(q("cwd"));
      return { status: 200, body: { root, skills: this.skills.list(root), unregistered: this.skills.unregistered(root), personal: this.skills.personal(), log: this.skills.log(root).slice(-50).reverse() } };
    }
    if (route === "/skills" && method === "POST") {
      const b = (await body()) as Record<string, unknown>;
      const root = this.root(b.cwd);
      const w = who(root, b);
      const s = this.skills.propose(root, { name: b.name, description: b.description, content: b.content, note: b.note }, w.by, w.kind);
      this.d.log("action", null, w.kind === "ai" ? "system" : "human", `스킬 제안(${w.by}): ${s.name} v${s.versions[s.versions.length - 1].v}`);
      return { status: 200, body: { skill: s } };
    }
    if ((route === "/skills/import" || route === "/skills/adopt") && method === "POST") {
      const b = (await body()) as Record<string, unknown>;
      if (via === "mcp") throw new RunnerError("bad_request", "사람만 합니다");
      const root = this.root(b.cwd);
      const s = route === "/skills/import" ? this.skills.importPersonal(root, String(b.name), this.d.authorOf(root)) : this.skills.adopt(root, String(b.name), this.d.authorOf(root));
      return { status: 200, body: { skill: s } };
    }
    const sk = route.match(/^\/skills\/([a-z0-9-]{1,63})(?:\/(content|diff|export|v\/(\d{1,4})\/(approve|reject)))?$/);
    if (sk) {
      const [, name, action, v, decision] = sk;
      if (method === "GET") {
        const root = this.root(q("cwd"));
        if (action === "content") return { status: 200, body: { content: this.skills.content(root, name, Number(q("v")) || null) } };
        if (action === "diff") return { status: 200, body: { rows: this.skills.diff(root, name, Number(q("to")), Number(q("from")) || null) } };
        if (!action) return { status: 200, body: { skill: this.skills.get(root, name) } };
      }
      if (method === "POST") {
        const b = (await body()) as Record<string, unknown>;
        const root = this.root(b.cwd);
        const w = who(root, b);
        if (action === "export") {
          if (via !== "local") throw new RunnerError("remote_forbidden", "내 스킬로 받기는 PC에서만 합니다");
          return { status: 200, body: { file: this.skills.exportPersonal(root, name, w.by) } };
        }
        if (decision === "approve") {
          const s = this.skills.approve(root, name, Number(v), w.by, w.kind);
          this.d.log("action", null, "human", `스킬 승인(${w.by}): ${s.name} v${v} → .claude/skills에 설치`);
          return { status: 200, body: { skill: s } };
        }
        if (decision === "reject") return { status: 200, body: { skill: this.skills.reject(root, name, Number(v), w.by, str(b.note, 300)) } };
      }
    }
    return null;
  }

  // ---------- the overall AI's tools ----------

  chatTools(): Record<string, { doc: string; run: (args: Record<string, unknown>) => Promise<string> | string }> {
    const rootArg = (a: Record<string, unknown>) => this.root(a.root ?? a.cwd);
    return {
      control_status: {
        doc: 'control_status {} — 총괄 현황: 전체 멈춤 여부, 실행·기다림·오류 세션, 오늘 비용/한도, 저장소별 변경 보고서(검토 중·커밋 대기·위험), 사람이 할 일, 반복된 막힘. "전체 상황", "뭐 해야 돼", "검토할 거"에 먼저.',
        run: () => this.overviewText(),
      },
      control_freeze: {
        doc: 'control_freeze {"reason":"..."} — 전체 멈춤: 새 세션 시작을 막고 실행 중 세션을 수동 정책으로(나중에 되돌림). 사용자가 멈추라고 했거나 비용·위험이 급할 때만.',
        run: (a) => {
          this.freeze("관제 AI", str(a.reason, 200) || "관제 AI 판단");
          return "전체 멈춤했습니다. 다시 시작은 control_resume(사용자가 말할 때만).";
        },
      },
      control_resume: {
        doc: "control_resume {} — 전체 멈춤 풀기(정책 되돌림). 사용자가 다시 시작하라고 했을 때만.",
        run: () => {
          this.resume("관제 AI");
          return "다시 시작했습니다.";
        },
      },
      report_make: {
        doc: 'report_make {"root":"저장소 폴더","paths":["선택: 파일들"],"title":"한 줄","note":"선택"} — 변경 보고서: 바뀐 파일을 임시 저장(git 숨은 ref)하고 저장소 전체와 대조, 코드 캡처와 설명이 든 HTML 보고서를 만듦(1분쯤). 팀이 읽고 동의하면 커밋됨. "보고서 만들어", "검토받게 해", "커밋 준비"에.',
        run: async (a) => {
          const r = await this.makeReport({ cwd: String(a.root ?? a.cwd ?? ""), paths: strs(a.paths), title: str(a.title, 120), note: str(a.note, 1000), author: "관제 AI", source: { kind: "ai", note: str(a.note, 1000) || null } });
          return `보고서 ${r.id}: ${r.title} · 파일 ${r.files.length}개 +${r.insertions} −${r.deletions} · ${r.risk} · 동의 ${r.requiredApprovals}명 필요\n${r.summary}\n${r.findings.map((f) => `- [${f.level}] ${f.text}`).join("\n")}`;
        },
      },
      report_list: {
        doc: 'report_list {"root":"선택"} — 변경 보고서 목록(상태, 위험, 동의 수).',
        run: (a) => (a.root ? this.reports.text(rootArg(a)) : this.knownRoots().map((r) => this.reports.text(r, 5)).join("\n") || "보고서 없음"),
      },
      report_review: {
        doc: 'report_review {"root":"...","id":"r-...","verdict":"approve|reject|comment|ack","note":"..."} — 사용자 이름으로 보고서에 동의·반대·의견·읽음 기록. 사용자가 그렇게 하라고 말했을 때만. 작성자는 자기 보고서에 동의 못 함.',
        run: (a) => {
          const root = rootArg(a);
          const v = a.verdict === "approve" || a.verdict === "reject" || a.verdict === "ack" ? a.verdict : "comment";
          const r = this.reports.review(root, String(a.id), { by: this.d.authorOf(root), kind: "person", verdict: v, note: str(a.note, 2000) });
          return `${r.title}: ${r.status} (동의 ${approversOf(r).length}/${r.requiredApprovals})`;
        },
      },
      report_commit: {
        doc: 'report_commit {"root":"...","id":"r-..."} — 동의 받은 보고서를 검토한 내용 그대로 커밋. 사용자가 커밋하라고 했을 때만.',
        run: (a) => {
          const root = rootArg(a);
          const r = this.reports.commit(root, String(a.id), this.d.authorOf(root));
          return `커밋했습니다 ${r.committed?.sha.slice(0, 10)}: ${r.title}`;
        },
      },
      snapshot_save: {
        doc: 'snapshot_save {"root":"...","paths":["선택"],"message":"한 줄"} — 지금 바뀐 파일을 git 숨은 ref에 임시 저장(브랜치·파일은 그대로). 위험한 작업 전에.',
        run: (a) => {
          const root = rootArg(a);
          const s = takeSnapshot(root, { paths: strs(a.paths), message: str(a.message, 200) || "관제 AI 임시 저장", author: "관제 AI" });
          return `임시 저장 ${s.id} (${s.commit.slice(0, 10)}) · 파일 ${s.paths.length}개`;
        },
      },
      skills_list: {
        doc: 'skills_list {"root":"..."} — 프로젝트 공유 스킬(버전, 설치 여부, 승인 기다림).',
        run: (a) => this.skills.text(rootArg(a)),
      },
      skill_propose: {
        doc: 'skill_propose {"root":"...","name":"kebab-name","description":"언제 쓰는지","content":"SKILL.md 본문","note":"왜"} — 공유 스킬 제안(다른 사람이 승인해야 설치됨). 반복된 막힘을 푼 방법을 남길 때.',
        run: (a) => {
          const s = this.skills.propose(rootArg(a), { name: a.name, description: a.description, content: a.content, note: a.note }, "관제 AI", "ai");
          return `제안했습니다: ${s.name} v${s.versions[s.versions.length - 1].v}. 사람이 승인하면 설치됩니다`;
        },
      },
      radar: {
        doc: "radar {} — 막힘 레이더: 최근 2주 반복된 오류·실패·검토 지적(세션당 3번까지 셈, 한 날에 몰린 것 표시).",
        run: () => radarText(this.radar()),
      },
    };
  }
}

export { lineDiff };
