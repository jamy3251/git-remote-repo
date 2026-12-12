import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { MeetingMinutes } from "./protocol.js";
import type { Brain } from "./supervisor/brain.js";
import { proposeMemory } from "./memory.js";
import { redactSecrets } from "./security.js";
import { RunnerError } from "./errors.js";

/**
 * 회의록: a debate, a work-room conversation or pasted text turned into minutes with the parts a team
 * acts on: decisions, action items with owners, open questions. Saved as `.devhub/minutes/<id>.md`
 * (readable, committable, indexed by project knowledge) and `<id>.json`.
 *
 * Decisions are not trusted just because a model wrote them: each becomes a team-memory *proposal*
 * that someone other than the proposer confirms (memory.ts), the same rule as every other memory.
 */

export const MINUTES_DIR = path.join(".devhub", "minutes");
export const MINUTES_AUTHOR = "회의록 AI";

export interface Utterance {
  who: string;
  kind: "person" | "ai" | "system";
  text: string;
  at: number;
}

export const MINUTES_SYSTEM = `너는 소프트웨어 팀의 회의록 담당이다. 주어진 대화만 보고 JSON 하나로 답한다(설명·코드 블록 없이).
{"title":"회의 주제 한 줄","agenda":["다룬 안건"],"discussion":[{"point":"오간 핵심 한 문장","who":["말한 이름"]}],"decisions":["정해진 것: 누가 봐도 결정인 것만"],"actions":[{"text":"할 일","owner":"맡은 이름 또는 null","due":"기한 또는 null"}],"questions":["아직 안 정해진 질문"]}
- 대화에 없는 것은 쓰지 않는다. 결정이 없으면 빈 배열.
- 의견과 결정을 구분한다. 한 사람이 제안만 했으면 결정이 아니다.
- 할 일은 동사로 끝나는 한 줄. 맡은 사람이 대화에 나오면 그 이름.
- 한국어, 쉬운 말, 항목당 120자 이내.`;

const s = (v: unknown, n = 200) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
const list = (v: unknown, n = 12) => (Array.isArray(v) ? v.map((x) => s(x, 240)).filter(Boolean).slice(0, n) : []);

export function parseMinutes(raw: string | null): Omit<MeetingMinutes, "id" | "root" | "at" | "source" | "participants" | "writtenBy" | "memoryProposals"> | null {
  if (!raw) return null;
  const m = /\{[\s\S]*\}/.exec(raw);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]) as Record<string, unknown>;
    const discussion = Array.isArray(j.discussion)
      ? (j.discussion as Array<Record<string, unknown>>).map((d) => ({ point: s(d?.point, 240), who: list(d?.who, 6) })).filter((d) => d.point).slice(0, 15)
      : [];
    const actions = Array.isArray(j.actions)
      ? (j.actions as Array<Record<string, unknown>>).map((a) => ({ text: s(a?.text, 200), owner: s(a?.owner, 40) || null, due: s(a?.due, 40) || null, done: false })).filter((a) => a.text).slice(0, 15)
      : [];
    return { title: s(j.title, 120) || "회의", agenda: list(j.agenda, 8), discussion, decisions: list(j.decisions, 12), actions, questions: list(j.questions, 10) };
  } catch {
    return null;
  }
}

const DECIDE = /(기로 했|기로 결정|로 정했|로 결정|결정:|합의했|합의함|채택|확정|으로 간다|로 가자|로 하죠|로 합시다)/;
const TODO = /(겠습니다|겠어요|ㄹ게요|할게|볼게|을게|맡을|맡아|해야 (해|합)|TODO|할 일|해 ?주세요|부탁)/i;
const ASK = /[?？]\s*$/;

/** Without an engine: sentences that read like decisions, todos and unanswered questions. */
export function heuristicMinutes(title: string, talk: Utterance[]): ReturnType<typeof parseMinutes> & object {
  const decisions: string[] = [];
  const actions: MeetingMinutes["actions"] = [];
  const questions: string[] = [];
  const by = new Map<string, number>();
  for (const u of talk) {
    if (u.kind === "system") continue;
    by.set(u.who, (by.get(u.who) ?? 0) + 1);
    for (const sent of u.text.split(/(?<=[.!?。])\s+|\n+/)) {
      const t = sent.trim();
      if (t.length < 6 || t.length > 240) continue;
      if (DECIDE.test(t) && decisions.length < 10) decisions.push(t);
      else if (TODO.test(t) && actions.length < 10) actions.push({ text: t, owner: u.who, due: null, done: false });
      else if (ASK.test(t) && questions.length < 8) questions.push(t);
    }
  }
  const answered = (q: string) => talk.some((u) => u.text.includes(q.slice(0, 12)) && false);
  return {
    title,
    agenda: [title],
    discussion: [...by.entries()].map(([who, n]) => ({ point: `${who}: 발언 ${n}번`, who: [who] })),
    decisions,
    actions,
    questions: questions.filter((q) => !answered(q)),
  };
}

export function renderMinutesMd(m: MeetingMinutes): string {
  const d = new Date(m.at);
  const when = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const L = [
    `# 회의록: ${m.title}`,
    "",
    `- 때: ${when}`,
    `- 참석: ${m.participants.map((p) => (p.kind === "ai" ? `${p.name}(AI)` : p.name)).join(", ") || "-"}`,
    `- 자료: ${m.source.kind === "debate" ? `토론 ${m.source.ref}` : m.source.kind === "crew" ? "작업반 대화" : "붙여 넣은 글"}`,
    `- 작성: ${m.writtenBy === "brain" ? "총괄 AI" : "규칙(판단 엔진 없음)"}`,
    "",
    "## 안건",
    ...(m.agenda.length ? m.agenda.map((a) => `- ${a}`) : ["- 없음"]),
    "",
    "## 오간 이야기",
    ...(m.discussion.length ? m.discussion.map((x) => `- ${x.point}${x.who.length ? ` (${x.who.join(", ")})` : ""}`) : ["- 없음"]),
    "",
    "## 결정",
    ...(m.decisions.length ? m.decisions.map((x) => `- ${x}`) : ["- 없음"]),
    "",
    "## 할 일",
    ...(m.actions.length ? m.actions.map((a) => `- [${a.done ? "x" : " "}] ${a.text}${a.owner ? ` — ${a.owner}` : ""}${a.due ? ` (${a.due})` : ""}`) : ["- 없음"]),
    "",
    "## 남은 질문",
    ...(m.questions.length ? m.questions.map((q) => `- ${q}`) : ["- 없음"]),
    "",
    m.memoryProposals.length ? `> 결정 ${m.memoryProposals.length}개를 팀 기억으로 제안했습니다. 다른 사람이 확인하면 AI들이 따릅니다.` : "",
    `<!-- devhub-minutes id=${m.id} -->`,
    "",
  ];
  return L.join("\n");
}

export class MinutesStore {
  constructor(private o: { brain: Brain | null; saver?: () => boolean }) {}

  private dir(root: string) {
    return path.join(root, MINUTES_DIR);
  }

  list(root: string): MeetingMinutes[] {
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.dir(root)).filter((n) => n.endsWith(".json"));
    } catch {
      return [];
    }
    const out: MeetingMinutes[] = [];
    for (const n of names) {
      try {
        out.push(JSON.parse(fs.readFileSync(path.join(this.dir(root), n), "utf8")) as MeetingMinutes);
      } catch {
        /* broken */
      }
    }
    return out.sort((a, b) => b.at - a.at);
  }

  get(root: string, id: string): MeetingMinutes | null {
    if (!/^mt-[0-9a-z-]{4,40}$/.test(id)) return null;
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir(root), `${id}.json`), "utf8")) as MeetingMinutes;
    } catch {
      return null;
    }
  }

  private save(m: MeetingMinutes): void {
    fs.mkdirSync(this.dir(m.root), { recursive: true });
    fs.writeFileSync(path.join(this.dir(m.root), `${m.id}.json`), JSON.stringify(m, null, 2), "utf8");
    fs.writeFileSync(path.join(this.dir(m.root), `${m.id}.md`), renderMinutesMd(m), "utf8");
  }

  async write(input: { root: string; title?: string; talk: Utterance[]; source: MeetingMinutes["source"]; proposeDecisions?: boolean; now?: number }): Promise<MeetingMinutes> {
    const talk = input.talk.filter((u) => u.text.trim()).map((u) => ({ ...u, text: redactSecrets(u.text).slice(0, 4000) }));
    if (!talk.some((u) => u.kind !== "system")) throw new RunnerError("bad_request", "회의록을 쓸 대화가 없습니다");
    const now = input.now ?? Date.now();
    const title = s(input.title, 120) || "회의";
    let body: ReturnType<typeof parseMinutes> = null;
    let writtenBy: MeetingMinutes["writtenBy"] = "heuristic";
    const brain = this.o.brain;
    if (brain && brain.kind !== "heuristic" && !this.o.saver?.()) {
      // Keep the end of long talks: decisions come late.
      let text = talk.map((u) => `${u.who}${u.kind === "ai" ? "(AI)" : ""}: ${u.text}`).join("\n");
      if (text.length > 24_000) text = `(앞부분 생략)\n${text.slice(-24_000)}`;
      body = parseMinutes(await brain.complete(MINUTES_SYSTEM, [{ role: "user", content: `주제: ${title}\n\n대화:\n${text}` }]).catch(() => null));
      if (body) writtenBy = "brain";
    }
    if (!body) body = heuristicMinutes(title, talk);
    if (input.title) body.title = title;
    const seen = new Map<string, "person" | "ai">();
    for (const u of talk) if (u.kind !== "system" && !seen.has(u.who)) seen.set(u.who, u.kind as "person" | "ai");
    const m: MeetingMinutes = {
      id: `mt-${new Date(now).toISOString().slice(0, 10).replace(/-/g, "")}-${randomUUID().slice(0, 6)}`,
      root: input.root,
      at: now,
      source: input.source,
      participants: [...seen.entries()].map(([name, kind]) => ({ name, kind })),
      ...body,
      writtenBy,
      memoryProposals: [],
    };
    if (input.proposeDecisions !== false) {
      for (const d of m.decisions.slice(0, 8)) {
        try {
          const e = proposeMemory(input.root, { kind: "decision", topic: m.title.slice(0, 60), text: d, source: `회의록 ${m.id}` }, MINUTES_AUTHOR, now);
          m.memoryProposals.push(e.id);
        } catch {
          /* a bad line is skipped */
        }
      }
    }
    this.save(m);
    return m;
  }

  /** Tick an action item done or not. */
  setAction(root: string, id: string, index: number, done: boolean): MeetingMinutes {
    const m = this.get(root, id);
    if (!m) throw new RunnerError("not_found", "회의록이 없습니다");
    const a = m.actions[index];
    if (!a) throw new RunnerError("bad_request", "그런 할 일이 없습니다");
    a.done = done;
    this.save(m);
    return m;
  }

  /** Open action items across all minutes of a project, newest first. */
  openActions(root: string): Array<{ minutesId: string; title: string; index: number; text: string; owner: string | null; at: number }> {
    const out: Array<{ minutesId: string; title: string; index: number; text: string; owner: string | null; at: number }> = [];
    for (const m of this.list(root)) m.actions.forEach((a, i) => !a.done && out.push({ minutesId: m.id, title: m.title, index: i, text: a.text, owner: a.owner, at: m.at }));
    return out;
  }
}
