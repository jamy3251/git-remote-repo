import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { lastAssistantFromCodexRollout, lastAssistantFromTranscript, readTail } from "./links.js";
import type { OutsideSession } from "./protocol.js";
import { redactSecrets } from "./security.js";
import { findConversation, listConversations, type ConvSummary, type Homes } from "./takeover.js";

/**
 * Conversations a person opened in their own terminal, not through DevHub. Claude Code keeps one small file
 * per open conversation (~/.claude/sessions/<pid>.json: folder, name, busy or not), which is enough to show it
 * here and to say when it stopped and waits. Codex keeps no such list, so a Codex conversation counts while its
 * record is still being written. Read only: nothing here types into them, and the key files next to them are
 * never opened.
 */
const CODEX_WORKING_MS = 60_000;
const CODEX_OPEN_MS = 10 * 60_000;
/** Work shorter than this ends with the person still at the keyboard: no message to the phone. */
export const LONG_WORK_MS = 3 * 60_000;

interface Live {
  id: string;
  pid: number;
  cwd: string;
  name: string;
  working: boolean;
  since: number;
}

export interface OutsideDeps extends Homes {
  /** Claude conversation ids and folders of DevHub's own sessions, which the session board already shows. */
  own: () => { claude: Set<string>; codexFolders: Set<string>; taken?: Set<string> };
  /** Throws for a folder this runner may not open. */
  allowed: (cwd: string) => unknown;
  /** The list changed: a conversation opened, closed, started working or stopped. */
  changed?: () => void;
  /** One stopped and waits for its person. */
  stopped?: (s: OutsideSession, workedMs: number) => void;
  alive?: (pid: number) => boolean;
  now?: () => number;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export class OutsideWatch {
  private timer: NodeJS.Timeout | null = null;
  private last = new Map<string, Live>();
  private seeded = false;
  private told = "";
  private read = new Map<string, { mtime: number; conv: ConvSummary; answer: string | null }>();

  constructor(private d: OutsideDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  private live(): Live[] {
    const dir = path.join(this.d.claude ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(this.d.home ?? os.homedir(), ".claude"), "sessions");
    let names: string[];
    try {
      names = fs.readdirSync(dir).filter((n) => /^\d+\.json$/.test(n));
    } catch {
      return [];
    }
    const own = this.d.own().claude;
    const out: Live[] = [];
    for (const n of names) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")) as Record<string, unknown>;
        const pid = Number(j.pid);
        if (typeof j.sessionId !== "string" || typeof j.cwd !== "string" || j.kind !== "interactive" || own.has(j.sessionId)) continue;
        if (!(this.d.alive ?? alive)(pid)) continue; // left behind by a closed window
        this.d.allowed(j.cwd);
        out.push({
          id: j.sessionId,
          pid,
          cwd: j.cwd,
          name: typeof j.name === "string" && j.name ? j.name : path.basename(j.cwd),
          // "shell": a command it started still runs.
          working: j.status === "busy" || j.status === "shell",
          since: Number(j.statusUpdatedAt) || Number(j.updatedAt) || Number(j.startedAt) || 0,
        });
      } catch {
        /* half written, or a folder this runner may not open */
      }
    }
    return out;
  }

  private detail(conv: ConvSummary): { conv: ConvSummary; answer: string | null } {
    const hit = this.read.get(conv.file);
    if (hit && hit.mtime === conv.updatedAt) return hit;
    let answer: string | null = null;
    try {
      const tail = readTail(conv.file);
      answer = conv.agent === "claude" ? lastAssistantFromTranscript(tail) : lastAssistantFromCodexRollout(tail);
    } catch {
      /* gone */
    }
    const e = { mtime: conv.updatedAt, conv, answer };
    this.read.set(conv.file, e);
    if (this.read.size > 60) this.read.delete(this.read.keys().next().value!);
    return e;
  }

  private show(l: Live): OutsideSession {
    const conv = findConversation("claude", l.id, this.d);
    const d = conv ? this.detail(conv) : null;
    return {
      agent: "claude",
      id: l.id,
      name: clip(l.name, 80),
      cwd: l.cwd,
      state: l.working ? "working" : "waiting",
      since: l.since,
      asked: d?.conv.lastPrompt ? redactSecrets(clip(d.conv.lastPrompt, 200)) : null,
      said: d?.answer ? redactSecrets(clip(d.answer.replace(/\s+/g, " ").trim(), 400)) : null,
    };
  }

  /** Everything open outside DevHub now: who waits first, then the latest. */
  list(): OutsideSession[] {
    const now = this.now();
    const { codexFolders: folders, taken } = this.d.own();
    // One that already goes on in DevHub is not waiting for anyone, though its old window is still open.
    const out = this.live().filter((l) => l.working || !taken?.has(`claude:${l.id.slice(0, 8)}`)).map((l) => this.show(l));
    for (const c of listConversations({ ...this.d, cwd: null, limit: 40, scan: 60 })) {
      if (c.agent !== "codex" || now - c.updatedAt > CODEX_OPEN_MS || folders.has(path.resolve(c.cwd).toLowerCase()) || taken?.has(`codex:${c.id.slice(0, 8)}`)) continue;
      try {
        this.d.allowed(c.cwd);
      } catch {
        continue;
      }
      const d = this.detail(c);
      out.push({ agent: "codex", id: c.id, name: clip(c.title || path.basename(c.cwd), 80), cwd: c.cwd, state: now - c.updatedAt < CODEX_WORKING_MS ? "working" : "waiting", since: c.updatedAt, asked: c.lastPrompt ? redactSecrets(c.lastPrompt) : null, said: d.answer ? redactSecrets(clip(d.answer.replace(/\s+/g, " ").trim(), 400)) : null });
    }
    return out.sort((a, b) => Number(a.state === "working") - Number(b.state === "working") || b.since - a.since);
  }

  /** Is that conversation open in a window of its own now, and is it at work? */
  openState(conv: Pick<ConvSummary, "agent" | "id" | "updatedAt">): "working" | "waiting" | null {
    if (conv.agent === "claude") {
      const l = this.live().find((x) => x.id === conv.id);
      return l ? (l.working ? "working" : "waiting") : null;
    }
    const idle = this.now() - conv.updatedAt;
    return idle < CODEX_WORKING_MS ? "working" : idle < CODEX_OPEN_MS ? "waiting" : null;
  }

  /** One look at the live files: cheap, transcripts are opened only for one that just stopped. */
  tick(): void {
    const live = this.live();
    const before = this.last;
    // Busy and "a command still runs" take turns during one piece of work: it began at the first of them.
    for (const l of live) {
      const was = before.get(l.id);
      if (l.working && was?.working) l.since = Math.min(l.since, was.since);
    }
    this.last = new Map(live.map((l) => [l.id, l]));
    if (this.seeded)
      for (const l of live) {
        const was = before.get(l.id);
        if (was?.working && !l.working) this.d.stopped?.(this.show(l), Math.max(0, l.since - was.since));
      }
    this.seeded = true;
    const key = live.map((l) => `${l.id}:${l.working}:${l.name}`).sort().join("|");
    if (key !== this.told) {
      this.told = key;
      this.d.changed?.();
    }
  }

  start(everyMs = 5000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.tick();
      } catch {
        /* the next look */
      }
    }, everyMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** For the control AI and messengers. */
export function outsideText(list: OutsideSession[], now = Date.now()): string {
  if (!list.length) return "DevHub 밖에서 따로 켜 둔 대화 없음";
  return list.map((s) => `- ${s.agent === "claude" ? "Claude Code" : "Codex"} "${s.name}" (${s.cwd}) — ${s.state === "working" ? "일하는 중" : "답을 기다림"}, ${Math.max(0, Math.round((now - s.since) / 60_000))}분째${s.asked ? ` / 시킨 일: ${s.asked.slice(0, 120)}` : ""}${s.state === "waiting" && s.said ? ` / 마지막 말: ${s.said.slice(0, 200)}` : ""}`).join("\n");
}
