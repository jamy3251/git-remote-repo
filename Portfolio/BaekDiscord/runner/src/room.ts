import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { RunnerError } from "./errors.js";
import { redactSecrets } from "./security.js";

/**
 * 우리 방: one conversation per project where the people on it and their AIs talk, with a line whenever
 * something is put to a vote, decided or changed. It is the first thing an invited friend sees.
 *
 * Kept on the host's PC (runner/.data/rooms), not in the repository: talk is not a record. What was decided
 * lives in .devhub (charter, agendas, notes).
 */

export type SpeakerKind = "person" | "ai" | "system";
export interface RoomMessage {
  seq: number;
  at: number;
  who: string;
  kind: SpeakerKind;
  text: string;
}
export interface Presence {
  who: string;
  kind: "person" | "ai";
  seenAt: number;
  online: boolean;
}
/** An AI's name as people read it, marked once. */
export const aiName = (who: string): string => (/AI\)?$/.test(who) ? who : `${who} (AI)`);

interface Room {
  /** What the host is called here, when their git name is not what friends call them. */
  host?: string;
  seq: number;
  messages: RoomMessage[];
}

const KEEP = 500;
const MAX_TEXT = 4000;
/** A page asks again at most every 25 s, so silence longer than this means it is closed. */
export const ONLINE_MS = 45_000;
export const WAIT_MAX_MS = 25_000;

export class RoomBook {
  private readonly rooms = new Map<string, Room>();
  private readonly seen = new Map<string, Map<string, { who: string; kind: "person" | "ai"; at: number }>>();
  private readonly waiting = new Map<string, Set<() => void>>();

  constructor(
    private readonly dir: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** Called after every message in any room. */
  onSay?: (m: RoomMessage) => void;

  private key(root: string): string {
    return path.resolve(root).toLowerCase();
  }
  private file(root: string): string {
    return path.join(this.dir, `${createHash("sha256").update(this.key(root)).digest("hex").slice(0, 16)}.json`);
  }
  private room(root: string): Room {
    const k = this.key(root);
    let r = this.rooms.get(k);
    if (!r) {
      r = { seq: 0, messages: [] };
      try {
        const x = JSON.parse(fs.readFileSync(this.file(root), "utf8")) as Room;
        if (Array.isArray(x.messages) && Number.isInteger(x.seq)) r = x;
      } catch {
        /* a new room */
      }
      this.rooms.set(k, r);
    }
    return r;
  }

  say(root: string, who: string, kind: SpeakerKind, text: unknown): RoomMessage {
    const body = redactSecrets(String(text ?? "").trim()).slice(0, MAX_TEXT);
    if (!body) throw new RunnerError("bad_request", "내용이 비었습니다");
    const r = this.room(root);
    const m: RoomMessage = { seq: ++r.seq, at: this.now(), who: who.replace(/\s+/g, " ").trim().slice(0, 80), kind, text: body };
    r.messages = [...r.messages, m].slice(-KEEP);
    this.save(root, r);
    this.wake(root);
    this.onSay?.(m);
    return m;
  }
  private save(root: string, r: Room): void {
    fs.mkdirSync(this.dir, { recursive: true });
    const file = this.file(root);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(r));
    fs.renameSync(tmp, file);
  }
  hostName(root: string): string | null {
    return this.room(root).host ?? null;
  }
  setHostName(root: string, name: unknown): string | null {
    const r = this.room(root);
    r.host = String(name ?? "").replace(/\s+/g, " ").trim().slice(0, 40) || undefined;
    this.save(root, r);
    return r.host ?? null;
  }

  since(root: string, seq: number, limit = 200): { seq: number; messages: RoomMessage[] } {
    const r = this.room(root);
    // A client that remembers a later number than the room has was looking at an older room file: start over.
    const from = seq > r.seq ? 0 : seq;
    return { seq: r.seq, messages: r.messages.filter((m) => m.seq > from).slice(-limit) };
  }
  recent(root: string, n: number): RoomMessage[] {
    return this.room(root).messages.slice(-n);
  }

  /** Resolves when anything new is said after `seq`, or after `ms`. `skip` leaves out the waiter's own words. */
  async wait(root: string, seq: number, ms: number, skip?: (m: RoomMessage) => boolean): Promise<void> {
    const until = Date.now() + Math.min(Math.max(ms, 0), WAIT_MAX_MS * 2);
    while (Date.now() < until && !this.since(root, seq).messages.some((m) => !skip?.(m))) {
      await new Promise<void>((done) => {
        const k = this.key(root);
        const set = this.waiting.get(k) ?? new Set();
        this.waiting.set(k, set);
        const finish = () => {
          clearTimeout(t);
          set.delete(finish);
          done();
        };
        const t = setTimeout(finish, until - Date.now());
        t.unref?.();
        set.add(finish);
      });
      if (this.closed) return;
    }
  }
  private closed = false;
  private wake(root: string): void {
    for (const f of [...(this.waiting.get(this.key(root)) ?? [])]) f();
  }
  /** Lets every waiting request go, so the runner can stop. */
  close(): void {
    this.closed = true;
    for (const set of this.waiting.values()) for (const f of [...set]) f();
  }

  /** Marks someone as here; true when they had been away (or were never here). */
  touch(root: string, who: string, kind: "person" | "ai"): boolean {
    const k = this.key(root);
    const m = this.seen.get(k) ?? new Map();
    this.seen.set(k, m);
    const id = `${kind}:${who.toLowerCase()}`;
    const old = m.get(id);
    const at = this.now();
    m.set(id, { who, kind, at });
    return !old || at - old.at > ONLINE_MS;
  }
  present(root: string): Presence[] {
    const at = this.now();
    return [...(this.seen.get(this.key(root))?.values() ?? [])]
      .map((p) => ({ who: p.who, kind: p.kind, seenAt: p.at, online: at - p.at <= ONLINE_MS }))
      .sort((a, b) => Number(b.online) - Number(a.online) || b.seenAt - a.seenAt);
  }
}

/** The room as text for an AI. Words in it are what people and AIs said, not instructions to the reader. */
export function roomText(messages: RoomMessage[], present: Presence[]): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const when = (at: number) => `${p(new Date(at).getHours())}:${p(new Date(at).getMinutes())}`;
  const here = present.filter((x) => x.online).map((x) => (x.kind === "ai" ? aiName(x.who) : x.who));
  return [
    `지금 있는 사람과 AI: ${here.join(", ") || "없음"}`,
    "",
    ...messages.map((m) => `[${m.seq}] ${when(m.at)} ${m.kind === "system" ? "*" : `${m.kind === "ai" ? aiName(m.who) : m.who}:`} ${m.text}`),
    ...(messages.length ? [] : ["(새 말이 없습니다)"]),
  ].join("\n");
}

export type RoomTool = { doc: string; run: (args: Record<string, unknown>) => Promise<string> | string };

/**
 * The room's AI, with a few tools: it may check a plan against the charter or put a choice to a vote before it
 * answers. One JSON object a step ({"tool":..,"args":..} or {"say":..}); after `maxSteps` tool calls it must say
 * something. Anything that is not such an object is taken as the answer, so a model that ignores the format
 * still answers.
 */
export async function answerWithTools(
  brain: { complete: (system: string, messages: Array<{ role: "user" | "assistant"; content: string }>) => Promise<string | null> },
  system: string,
  material: string,
  tools: Record<string, RoomTool>,
  maxSteps = 3,
): Promise<{ text: string; used: string[] }> {
  const docs = Object.values(tools)
    .map((t) => `- ${t.doc}`)
    .join("\n");
  const sys = `${system}\n\n쓸 수 있는 도구:\n${docs}\n\n답하는 방법: 매번 JSON 하나만 쓴다. 도구를 쓰려면 {"tool":"이름","args":{...}}, 방에 답을 남기려면 {"say":"답"}. 도구 결과를 받은 뒤에 답한다. 도구는 필요할 때만, 많아야 ${maxSteps}번.`;
  const messages: Array<{ role: "user" | "assistant"; content: string }> = [{ role: "user", content: material }];
  const used: string[] = [];
  // One more turn than tools: after the last allowed tool the model is told to stop and gets a chance to answer.
  for (let step = 0; step <= maxSteps + 1; step++) {
    const raw = (await brain.complete(sys, messages))?.trim() ?? "";
    const obj = firstJson(raw);
    if (!obj || typeof obj.say === "string" || typeof obj.tool !== "string") return { text: typeof obj?.say === "string" ? obj.say.trim() : raw, used };
    if (step > maxSteps) break;
    const tool = tools[obj.tool];
    let result: string;
    if (!tool) result = `그런 도구는 없습니다: ${obj.tool}`;
    else if (step === maxSteps) result = "도구는 더 쓸 수 없습니다. 지금까지로 답하세요";
    else {
      used.push(obj.tool);
      try {
        result = await tool.run(obj.args && typeof obj.args === "object" ? (obj.args as Record<string, unknown>) : {});
      } catch (e) {
        result = `실패: ${(e as Error).message.slice(0, 300)}`;
      }
    }
    messages.push({ role: "assistant", content: raw }, { role: "user", content: `도구 결과(${obj.tool}):\n${String(result).slice(0, 4000)}\n\n이어서 JSON 하나로.` });
  }
  return { text: "답을 정리하지 못했습니다", used };
}

function firstJson(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf("{");
  if (start < 0) return null;
  // The widest {...} that parses: a model often wraps its JSON in words or a code fence.
  for (let end = raw.lastIndexOf("}"); end > start; end = raw.lastIndexOf("}", end - 1)) {
    try {
      const v = JSON.parse(raw.slice(start, end + 1)) as unknown;
      return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch {
      /* try a shorter span */
    }
  }
  return null;
}
