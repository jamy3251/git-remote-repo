import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AgendaBook, agendaText, draftAgenda, type AgendaDraft, type CharterSection, type VoteSigner } from "./agenda.js";
import { ALIGN_LABEL, align, alignText, charterBlock, charterHistory, checkStack, cleanCharter, emptyCharter, josa, parseCharter, readCharter, splitOf, suggestCharter, writeCharter, type AlignResult, type Charter } from "./charter.js";
import { RunnerError } from "./errors.js";
import { redactSecrets } from "./security.js";
import type { Brain } from "./supervisor/brain.js";
import { aiName } from "./room.js";
import { SyncBook, compareViews, insightsFrom, type Insight, type Topic } from "./sync.js";

/**
 * 같은 그림: the routes over the charter, agendas, syncs and the checks against the charter
 * (docs/designs/devhub-same-picture.md). An AI (MCP) may read, check its plan, raise an agenda and speak;
 * voting, deciding and changing the charter are refused here, in one place.
 */

export interface PictureDeps {
  dataDir: string;
  root: (cwd: string | undefined) => string;
  brain: Pick<Brain, "complete"> | null;
  /** The owner's name in a project (its git user.name). */
  owner: (root: string) => string;
  /** People of the project, as they should appear in votes. */
  people: (root: string) => string[];
  /** A git name or nickname → the person's name in the team list. */
  alias: (root: string, who: string) => string;
  /** What each person has lately been steering their AIs to do (handoffs, running work, pending memory). */
  directions: (root: string) => Array<{ who: string; view: string }>;
  /** Text of the project's state, for suggestions. */
  material: (root: string) => string;
  /** A finished debate as text. */
  debate: (id: string) => { cwd: string; text: string } | null;
  /** Types a message into a running session; false when it is not running. */
  send: (sessionId: string, text: string) => boolean;
  allowAi: () => boolean;
  log: (text: string) => void;
  alert: (key: string, text: string) => void;
  /** A line in the project's room (room.ts). */
  notice?: (root: string, text: string) => void;
  signer?: VoteSigner;
  version?: (tool: string) => string | null;
}
export interface Caller {
  /** An account's name, or null for this PC's owner: then it is who git says works in that project. */
  name: string | null;
  /** May decide alone (change the charter, override a vote). */
  admin: boolean;
  /** Came in through MCP: an AI, not a person. */
  ai: boolean;
}

export interface AlignRecord {
  id: string;
  root: string;
  at: number;
  what: string;
  who: string;
  sessionId: string | null;
  files: string[];
  result: AlignResult;
  text: string;
  answer: { kind: "fix" | "agenda" | "ok"; note: string; by: string; at: number; agenda: string | null } | null;
}

type Res = { status: number; body: unknown };
const KEEP = 200;
const clip = (s: unknown, n: number) => redactSecrets(String(s ?? "").trim()).slice(0, n);
const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

export class Picture {
  readonly agenda: AgendaBook;
  readonly sync = new SyncBook();
  private readonly file: string;
  private readonly ideasFile: string;
  private records: AlignRecord[] = [];

  /** Why the last AI call failed (a usage limit, say), so the screen can say it instead of "no AI". */
  private aiError: string | null = null;

  constructor(private readonly d: PictureDeps) {
    this.agenda = new AgendaBook(Date.now, d.signer ?? null);
    const b = d.brain;
    if (b)
      this.d = {
        ...d,
        brain: {
          complete: async (system, messages) => {
            this.aiError = null;
            try {
              return await b.complete(system, messages);
            } catch (e) {
              this.aiError = clip((e as Error).message, 200);
              throw e;
            }
          },
        },
      };
    this.file = path.join(d.dataDir, "align.json");
    this.ideasFile = path.join(d.dataDir, "insights.json");
    try {
      const x = JSON.parse(fs.readFileSync(this.file, "utf8")) as AlignRecord[];
      if (Array.isArray(x)) this.records = x;
    } catch {
      /* none yet */
    }
  }
  private save() {
    // Unanswered ones are the point of the list: old answered ones go first.
    const open = this.records.filter((r) => !r.answer);
    const done = this.records.filter((r) => r.answer);
    this.records = [...open, ...done].slice(0, KEEP);
    this.put(this.file, this.records);
  }
  private put(file: string, v: unknown) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(v, null, 1));
    fs.renameSync(tmp, file);
  }
  private ideas(): Record<string, { at: number; ideas: Insight[] }> {
    try {
      return JSON.parse(fs.readFileSync(this.ideasFile, "utf8")) as Record<string, { at: number; ideas: Insight[] }>;
    } catch {
      return {};
    }
  }

  /** What the control AI can start from plain words: read the charter, check a plan against it, put a choice to a vote. */
  chatTools(): Record<string, { doc: string; run: (a: Record<string, unknown>) => Promise<string> | string }> {
    const rootOf = (a: Record<string, unknown>) => this.d.root(typeof a.root === "string" ? a.root : typeof a.cwd === "string" ? a.cwd : undefined);
    return {
      charter_read: {
        doc: 'charter_read {"root":"프로젝트 폴더"} — 기획 기준(대주제·확정 기획·기술 스택·맡은 사람)을 읽음. 방향·범위·"뭘 만들기로 했지"에 답하기 전에.',
        run: (a) => {
          const c = readCharter(rootOf(a));
          return c ? charterBlock(c, { mcp: false }) : "이 프로젝트에는 아직 기획 기준이 없습니다. 기획 기준 페이지에서 README와 커밋으로 초안을 만들 수 있다고 알려 주세요.";
        },
      },
      align_check: {
        doc: 'align_check {"root":"...","text":"하려는 일(목표와 방법)","files":["선택: 고칠 파일"]} — 하려는 일이 기획 기준에 맞는지 점검(확정 기획과 어긋남·범위 넓힘·쓰지 않기로 한 것·남이 맡은 곳). 큰 일을 맡기기 전, "기준에 맞아?"에.',
        run: async (a) => {
          const text = clip(a.text, 4000);
          if (!text) return "점검할 일을 text로 주세요";
          const files = Array.isArray(a.files) ? a.files.map((f) => clip(f, 300)).filter(Boolean).slice(0, 50) : [];
          const r = await this.check(rootOf(a), { what: text.split("\n")[0].slice(0, 200), text, files, who: "관제 AI" }, this.d.allowAi());
          return r ? `${ALIGN_LABEL[r.result.verdict]}\n${r.text}` : "이 프로젝트에는 기획 기준이 없어 점검할 수 없습니다.";
        },
      },
      agenda_propose: {
        doc: 'agenda_propose {"root":"...","title":"한 문장 질문","why":"왜 지금 정해야 하나","options":[{"label":"...","pros":["..."],"cons":["..."]}],"recommended":0,"recommendedWhy":"..."} — 안건 올리기: 방향이 갈리거나 기준을 바꿔야 할 때 선택지 2~4개로 투표에 부침. 결정은 사람이. "투표하자", "어느 쪽으로 할지 정하자"에.',
        run: (a) => {
          const root = rootOf(a);
          const x = this.agenda.create(root, { ...(a as unknown as AgendaDraft), voters: this.d.people(root) }, "관제 AI", "ai");
          this.d.log(`안건 올라옴(${path.basename(root)}): ${x.title} — 관제 AI (AI)`);
          this.d.notice?.(root, `${aiName("관제 AI")} 안건을 올림: ${x.title}`);
          this.d.alert(`agenda:${x.id}`, `투표할 안건: ${x.title} (${path.basename(root)})`);
          return `안건을 올렸습니다(${x.id}): ${x.title}. 사람이 투표해 정할 때까지 그 부분은 진행하지 않습니다.`;
        },
      },
    };
  }

  /** In front of a session's instruction. */
  promptBlock(root: string): string {
    return charterBlock(readCharter(root));
  }

  /** Checks a plan or finished work; only what needs a person is kept. */
  async check(root: string, work: { what: string; text: string; files: string[]; who: string; sessionId?: string | null }, useAi = true): Promise<{ result: AlignResult; text: string; record: AlignRecord | null } | null> {
    const c = readCharter(root);
    if (!c) return null;
    const result = await align(root, c, { text: work.text, files: work.files, by: this.d.alias(root, work.who) }, useAi ? this.d.brain : null, this.d.version);
    const text = alignText(result, c);
    let record: AlignRecord | null = null;
    if (result.verdict === "off" || result.verdict === "ask") {
      record = { id: `al-${randomBytes(4).toString("hex")}`, root, at: Date.now(), what: clip(work.what, 200), who: work.who, sessionId: work.sessionId ?? null, files: work.files.slice(0, 50), result, text, answer: null };
      // The same plan checked again replaces its earlier, unanswered record.
      this.records = [record, ...this.records.filter((r) => r.answer || !same(r.root, root) || r.what !== record!.what)];
      this.save();
    }
    return { result, text, record };
  }

  /** After a session that changed files: rules always, the AI's reading when allowed. */
  async sessionDone(root: string, work: { what: string; summary: string; files: string[]; who: string; sessionId: string }): Promise<void> {
    if (!work.files.length) return;
    const r = await this.check(root, { what: work.what, text: `${work.what}\n\n${work.summary}`, files: work.files, who: work.who, sessionId: work.sessionId }, this.d.allowAi());
    if (!r?.record) return;
    if (r.result.verdict === "off") this.d.notice?.(root, `기획 기준과 다른 작업: ${r.record.what.slice(0, 120)} (${r.record.who})`);
    this.d.log(`기획 기준 점검(${path.basename(root)}): ${ALIGN_LABEL[r.result.verdict]} — ${r.record.what.slice(0, 80)}`);
    if (r.result.verdict === "off") this.d.alert(`align:${r.record.id}`, `기획 기준과 다른 작업이 있습니다: ${r.record.what.slice(0, 80)} (${path.basename(root)}). 같은 그림 화면에서 답해 주세요`);
  }

  /** Tells people once about each open agenda whose deadline has passed. */
  remind(roots: string[], now = Date.now()): number {
    let n = 0;
    for (const root of roots)
      for (const a of this.agenda.list(root, null)) {
        if (a.state !== "open" || a.deadline === null || a.deadline > now || this.reminded.has(a.id)) continue;
        this.reminded.add(a.id);
        n++;
        const left = a.waiting.length ? ` 아직 투표하지 않은 사람: ${a.waiting.join(", ")}.` : "";
        this.d.notice?.(root, `투표 마감이 지났습니다: ${a.title}.${left} 결과를 정해 주세요`);
        this.d.alert(`agenda-due:${a.id}`, `투표 마감이 지난 안건: ${a.title} (${path.basename(root)}).${left}`);
      }
    return n;
  }
  private readonly reminded = new Set<string>();

  /** A git name or account name as the team list writes it. */
  personOf(root: string, name: string): string {
    return this.d.alias(root, name);
  }

  openCount(root?: string): number {
    return this.records.filter((r) => !r.answer && (!root || same(r.root, root))).length;
  }

  private applyResult(root: string, id: string, by: string, apply: { section?: unknown; text?: unknown; owner?: unknown; where?: unknown }): Charter {
    const a = this.agenda.raw(root, id);
    if (!a.result?.text) throw new RunnerError("bad_request", "정해진 결과가 없습니다");
    const prev = readCharter(root) ?? emptyCharter();
    const text = clip(apply.text, 400).replace(/\s+/g, " ") || a.result.text;
    const section = apply.section as CharterSection;
    const next: Charter = JSON.parse(JSON.stringify(prev));
    let ref = section as string;
    if (section === "fixed") {
      const old = a.about ? next.fixed.find((f) => f.id === a.about) : undefined;
      const setAt = new Date().toISOString().slice(0, 10);
      if (old) Object.assign(old, { text, setAt, source: id });
      else next.fixed.push({ id: "", text, owner: clip(apply.owner, 40) || null, where: clip(apply.where, 200) || null, setAt, source: id });
      ref = old?.id ?? "new";
    } else if (section === "theme") next.theme = text;
    else if (section === "not") next.not.push(text);
    else if (section === "stack" || section === "folders") {
      const line = parseCharter(`## ${section === "stack" ? "기술 스택" : "폴더 약속"}\n- ${text}`);
      if (section === "stack") next.stack = [...next.stack.filter((s) => s.name.toLowerCase() !== line.stack[0]?.name.toLowerCase()), ...line.stack];
      else {
        if (!line.folders.length) throw new RunnerError("bad_request", "폴더 약속은 '역할: 폴더'로 적어 주세요");
        next.folders = [...next.folders.filter((s) => s.role !== line.folders[0].role), ...line.folders];
      }
    } else throw new RunnerError("bad_request", "기준의 어느 자리에 넣을지 고르세요");
    if (!next.theme) throw new RunnerError("bad_request", "먼저 기획 기준에 대주제를 적어 주세요");
    const before = new Set(prev.fixed.map((f) => f.id));
    const done = writeCharter(root, next, by, `안건 투표: ${a.title}`, id);
    if (ref === "new") ref = done.charter.fixed.find((f) => !before.has(f.id))?.id ?? "fixed";
    this.agenda.linkCharter(root, id, ref);
    return done.charter;
  }

  private async raise(root: string, material: string, by: { name: string }, source: { kind: string; ref: string | null }, about: string | null): Promise<{ draft: AgendaDraft | null }> {
    const draft = await draftAgenda(this.d.brain, material, charterBlock(readCharter(root), { mcp: false }));
    if (draft) this.d.log(`안건 초안(${source.kind}): ${draft.title} — ${by.name}`);
    return { draft: draft ? ({ ...draft, about, source } as AgendaDraft) : null };
  }

  async handle(method: string, route: string, url: URL, readJson: () => Promise<unknown>, caller: Caller): Promise<Res | null> {
    if (!/^\/(charter|align|agenda|sync)(\/|$)/.test(route)) return null;
    const named = (root: string) => ({ ...caller, name: caller.name ?? (caller.ai ? "AI" : this.d.owner(root)) });
    let who = { ...caller, name: caller.name ?? "" };
    const ok = (body: unknown, status = 200): Res => ({ status, body });
    const person = (what: string) => {
      if (who.ai) throw new RunnerError("bad_request", `${josa(what, "은", "는")} 사람만 합니다. 의견은 devhub_agenda_say로 남기세요`);
    };
    const q = (k: string) => url.searchParams.get(k);

    if (method === "GET") {
      const root = this.d.root(q("cwd") ?? undefined);
      who = named(root);
      const me = who.ai ? null : this.d.alias(root, who.name);
      const c = readCharter(root);
      if (route === "/charter") return ok({ root, charter: c, people: this.d.people(root), me, history: charterHistory(root, 30), split: c ? splitOf(root, c, this.d.people(root), (w) => this.d.alias(root, w)) : [], block: charterBlock(c) });
      // Runs each tool's --version, so it is its own request.
      if (route === "/charter/stack") return ok({ findings: c ? checkStack(root, c, this.d.version) : [] });
      if (route === "/align") return ok({ records: this.records.filter((r) => same(r.root, root)) });
      if (route === "/agenda") return ok({ agendas: this.agenda.list(root, me), me });
      const ag = /^\/agenda\/(ag-[a-z0-9]{8})$/.exec(route);
      if (ag) {
        const v = this.agenda.view(root, ag[1], me);
        return ok({ agenda: v, text: agendaText(v) });
      }
      if (route === "/sync") return ok({ rounds: this.sync.list(root, me), me, ideas: this.ideas()[root.toLowerCase()] ?? null });
      return null;
    }

    const body = ((await readJson()) ?? {}) as Record<string, unknown>;
    // mcp.ts puts the connected AI's name here; a person's name never comes from the body.
    if (who.ai) who = { ...who, admin: false, name: clip(body.who, 40) || "AI" };
    const root = this.d.root(typeof body.root === "string" ? body.root : undefined);
    if (!who.ai) who = named(root);
    const me = this.d.alias(root, who.name);

    if (route === "/charter" && method === "PUT") {
      person("기획 기준 변경");
      if (!who.admin) throw new RunnerError("level_forbidden", "기준을 직접 바꾸는 것은 관리 단계만 합니다. 안건으로 올려 주세요");
      const r = writeCharter(root, body.charter, me, clip(body.why, 400));
      if (r.changes.length) this.d.notice?.(root, `${me} 기획 기준을 바꿈: ${r.changes.slice(0, 4).join(" / ").slice(0, 300)}`);
      if (r.changes.length) this.d.log(`기획 기준 바뀜(${path.basename(root)}): ${r.changes.join(" / ").slice(0, 300)}`);
      return ok({ charter: r.charter, changes: r.changes });
    }
    if (method !== "POST") return null;
    if (route === "/charter/preview") return ok({ charter: cleanCharter(body.charter, readCharter(root)) });
    if (route === "/charter/suggest") {
      person("기획 기준 초안 만들기");
      if (!who.admin) throw new RunnerError("level_forbidden", "기준 초안은 관리 단계만 만듭니다");
      if (!this.d.brain) throw new RunnerError("bad_request", "관제 AI(판단 엔진)가 꺼져 있어 초안을 만들 수 없습니다");
      const r = await suggestCharter(root, this.d.brain);
      if (!r) throw new RunnerError("bad_request", "README나 커밋이 없거나 AI가 초안을 만들지 못했습니다. 대주제 한 줄을 직접 적어 주세요");
      this.d.log(`기획 기준 초안 만듦(${path.basename(root)}): ${r.from.join(", ")}`);
      return ok({ ...r, saved: false });
    }

    if (route === "/align") {
      const text = clip(body.text, 12_000);
      if (!text) throw new RunnerError("bad_request", "점검할 계획이나 작업 내용을 적어 주세요");
      const files = (Array.isArray(body.files) ? body.files : []).map((f) => clip(f, 300)).filter(Boolean).slice(0, 300);
      const r = await this.check(root, { what: text.split("\n")[0].slice(0, 160), text, files, who: who.name });
      if (!r) throw new RunnerError("bad_request", "이 프로젝트에는 아직 기획 기준이 없습니다. 관제 화면의 정하기에서 먼저 정해 주세요");
      return ok(r);
    }
    const al = /^\/align\/(al-[a-z0-9]{8})\/answer$/.exec(route);
    if (al) {
      person("기준 점검에 답하기");
      const r = this.records.find((x) => x.id === al[1] && same(x.root, root));
      if (!r) throw new RunnerError("not_found", "그 점검 기록이 없습니다");
      const kind = body.kind;
      const note = clip(body.note, 500);
      if (kind !== "fix" && kind !== "agenda" && kind !== "ok") throw new RunnerError("bad_request", "고치기, 안건, 괜찮음 중 하나를 고르세요");
      if (kind === "ok" && !note) throw new RunnerError("bad_request", "괜찮다고 보는 이유를 적어 주세요");
      let draft: AgendaDraft | null = null;
      let sent = false;
      const fix = `방금 작업이 기획 기준과 다릅니다. 기준에 맞게 고쳐 주세요.\n${r.text}${note ? `\n사람의 말: ${note}` : ""}`;
      if (kind === "fix" && r.sessionId) sent = this.d.send(r.sessionId, fix);
      if (kind === "agenda") draft = (await this.raise(root, `작업: ${r.what}\n점검:\n${r.text}\n${note}`, who, { kind: "align", ref: r.id }, r.result.hits.find((h) => h.verdict === "breaks" && h.id.startsWith("F"))?.id ?? null)).draft;
      r.answer = { kind, note, by: me, at: Date.now(), agenda: null };
      this.save();
      return ok({ record: r, sent, instruction: kind === "fix" && !sent ? fix : null, draft });
    }

    if (route === "/agenda") {
      const people = this.d.people(root);
      const a = this.agenda.create(root, { ...(body as unknown as AgendaDraft), voters: Array.isArray(body.voters) && body.voters.length ? body.voters : people }, who.ai ? who.name : me, who.ai ? "ai" : "person");
      this.d.log(`안건 올라옴(${path.basename(root)}): ${a.title} — ${a.by}${who.ai ? " (AI)" : ""}`);
      this.d.notice?.(root, `${who.ai ? aiName(a.by) : a.by} 안건을 올림: ${a.title}`);
      this.d.alert(`agenda:${a.id}`, `투표할 안건: ${a.title} (${path.basename(root)})`);
      return ok({ agenda: this.agenda.view(root, a.id, who.ai ? null : me) }, 201);
    }
    if (route === "/agenda/draft") {
      const from = clip(body.text, 14_000);
      let material = from;
      let source = { kind: "person", ref: null as string | null };
      if (typeof body.debate === "string") {
        const d = this.d.debate(body.debate);
        const rel = d ? path.relative(root, d.cwd) : "..";
        if (!d || rel.startsWith("..") || path.isAbsolute(rel)) throw new RunnerError("not_found", "이 프로젝트에 그 토론이 없습니다");
        material = d.text;
        source = { kind: "debate", ref: body.debate };
      }
      if (!material) throw new RunnerError("bad_request", "안건으로 만들 글이 필요합니다");
      const r = await this.raise(root, material, who, source, null);
      if (!r.draft) throw new RunnerError("bad_request", this.aiError ? `판단 AI가 답하지 못했습니다(${this.aiError}). 선택지를 직접 적어 주세요` : "판단 AI가 없거나 갈리는 지점을 찾지 못했습니다. 선택지를 직접 적어 주세요");
      return ok(r);
    }
    const ag = /^\/agenda\/(ag-[a-z0-9]{8})\/(vote|say|option|close|drop|apply)$/.exec(route);
    if (ag) {
      const [, id, act] = ag;
      let charter: Charter | null = null;
      if (act === "say") this.agenda.say(root, id, who.ai ? who.name : me, who.ai ? "ai" : "person", body.text);
      else if (act === "option") this.agenda.addOption(root, id, body, who.ai ? who.name : me);
      else if (act === "vote") {
        person("투표");
        this.agenda.vote(root, id, me, body);
        const v = this.agenda.view(root, id, null);
        this.d.notice?.(root, `${me} 투표함: ${v.title} (${v.voted.length}${v.voters.length ? `/${v.voters.length}` : ""}명)`);
      } else {
        person("안건 정하기");
        if (act === "close") {
          // Choosing against (or before) the vote is a decision made alone.
          if (body.pick && !who.admin) throw new RunnerError("level_forbidden", "투표와 다르게 정하는 것은 관리 단계만 합니다");
          const a = this.agenda.close(root, id, me, body);
          this.d.notice?.(root, `${me} 안건을 정함: ${a.title} → ${a.result?.text}`);
          this.d.log(`안건 정해짐(${path.basename(root)}): ${a.title} → ${a.result?.text}`);
          if (body.apply && typeof body.apply === "object") charter = this.applyResult(root, id, me, body.apply as Record<string, unknown>);
        } else if (act === "apply") {
          if (this.agenda.raw(root, id).result?.charter) throw new RunnerError("bad_request", "이미 기준에 들어간 결과입니다");
          charter = this.applyResult(root, id, me, body);
        } else this.agenda.drop(root, id, me, body.why);
      }
      return ok({ agenda: this.agenda.view(root, id, who.ai ? null : me), charter });
    }

    if (route === "/sync") {
      person("생각 맞추기 시작");
      const r = this.sync.start(root, me, { questions: body.questions, people: Array.isArray(body.people) ? body.people : this.d.people(root) });
      this.d.notice?.(root, `${me} 생각 맞추기를 시작함: 질문 ${r.questions.length}개에 각자 답해 주세요`);
      this.d.log(`생각 맞추기 시작(${path.basename(root)}): 질문 ${r.questions.length}개`);
      return ok({ round: this.sync.view(root, r.id, me) }, 201);
    }
    if (route === "/sync/directions") {
      const views = this.d.directions(root).map((v) => ({ who: this.d.alias(root, v.who), view: v.view }));
      const by = new Map<string, string[]>();
      for (const v of views) by.set(v.who, [...(by.get(v.who) ?? []), v.view]);
      const topic: Topic = { topic: "요즘 각자 AI에게 시키는 방향", views: [...by].map(([w, x]) => ({ who: w, view: x.join("\n").slice(0, 1500) })) };
      if (topic.views.length < 2) return ok({ compare: null, people: topic.views.map((v) => v.who), note: "비교하려면 두 사람 이상의 인계 기록이나 작업이 있어야 합니다" });
      return ok({ compare: await compareViews(this.d.brain, [topic], readCharter(root)), people: topic.views.map((v) => v.who) });
    }
    if (route === "/sync/insights") {
      const c = readCharter(root);
      if (!c) throw new RunnerError("bad_request", "기획 기준을 먼저 정해 주세요. 제안은 그 기준에서 나옵니다");
      const ideas = await insightsFrom(this.d.brain, c, this.d.material(root));
      if (!ideas) throw new RunnerError("bad_request", this.aiError ? `판단 AI가 답하지 못했습니다(${this.aiError})` : "판단 AI가 없어 제안을 만들 수 없습니다");
      this.put(this.ideasFile, { ...this.ideas(), [root.toLowerCase()]: { at: Date.now(), ideas } });
      return ok({ at: Date.now(), ideas });
    }
    const sy = /^\/sync\/(sy-[a-z0-9]{8})\/(answer|compare|close)$/.exec(route);
    if (sy) {
      person("생각 맞추기 답");
      const [, id, act] = sy;
      if (act === "answer") {
        this.sync.answer(root, id, me, body.answers);
        this.d.notice?.(root, `${me} 생각 맞추기에 답함`);
      }
      else if (act === "close") this.sync.close(root, id);
      else {
        const v = this.sync.view(root, id, me);
        if (!v.answers) throw new RunnerError("bad_request", "내 답을 먼저 적어야 다른 사람의 답과 비교할 수 있습니다");
        if (v.answers.length < 2) throw new RunnerError("bad_request", "두 사람 이상 답해야 비교할 수 있습니다");
        const topics = v.questions.map((t, i) => ({ topic: t, views: v.answers!.map((a) => ({ who: a.who, view: a.answers[i] ?? "" })) }));
        this.sync.saveCompare(root, id, await compareViews(this.d.brain, topics, readCharter(root)));
      }
      return ok({ round: this.sync.view(root, id, me) });
    }
    return null;
  }
}
