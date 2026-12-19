import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { feed } from "./feed.js";
import { runLocal } from "./localmodel.js";
import { redactSecrets } from "./security.js";

/**
 * The debate room (docs/debate.md): CLI agents, web LLMs and local models argue a question out and improve
 * an answer together, each on the account it already has (no API keys).
 *
 * Round 1: every participant answers on its own. Rounds 2..n: each sees the others' latest answers,
 * says where they are wrong or better, and gives its revised answer. Then a moderator writes what they
 * agree on, where they still differ, the conclusion and the next steps. A person can then hand the
 * conclusion to a writing session ("개선 적용").
 *
 * Who speaks how:
 * - claude: `claude -p` (read-only: plan mode), in the project folder, so it can read the code;
 * - codex: `codex exec --sandbox read-only`, in the project folder;
 * - local: an OpenAI-compatible local server (Ollama, LM Studio), text only;
 * - web: a web chat (ChatGPT, Claude, Gemini...) posts its turn through the MCP tool `devhub_debate_post`,
 *   or a person pastes it. A round waits for it up to `webWaitMs`, then goes on without it.
 * - person: someone on the team, answering each round under their own name (up to `personWaitMs`).
 *   Anyone can also drop a word at any time (`say`); the next round reads it.
 */

export type DebaterKind = "claude" | "codex" | "local" | "web" | "person";

/** Seats DevHub cannot speak for: it waits for their answer. */
const outside = (p: Debater) => p.kind === "web" || p.kind === "person";

export interface Debater {
  id: string;
  kind: DebaterKind;
  label: string;
  model?: string | null;
}

export interface DebateTurn {
  round: number;
  who: string;
  text: string;
  at: number;
  error?: boolean;
}

export interface Debate {
  id: string;
  topic: string;
  cwd: string;
  participants: Debater[];
  rounds: number;
  moderator: string;
  state: "running" | "waiting-web" | "done" | "stopped" | "error";
  round: number;
  turns: DebateTurn[];
  /** Words people dropped in between rounds. */
  says?: Array<{ who: string; text: string; at: number; round: number }>;
  verdict: string | null;
  createdAt: number;
  updatedAt: number;
  error?: string | null;
}

export interface DebateDeps {
  claude: (prompt: string, cwd: string, model: string | null) => Promise<string>;
  codex: (prompt: string, cwd: string, model: string | null) => Promise<string>;
  local: (prompt: string, model: string | null) => Promise<string>;
  now?: () => number;
  webWaitMs?: number;
  personWaitMs?: number;
  onChange?: (d: Debate) => void;
}

const MAX_TOPIC = 8000;
const MAX_TURN = 12_000;
const KEEP = 30;
const WEB_WAIT_MS = 10 * 60_000;
const PERSON_WAIT_MS = 60 * 60_000;

const SYSTEM = `당신은 여러 AI(Claude Code, Codex, 웹 AI, 로컬 모델)가 함께하는 개발 토론의 참여자입니다. 목표는 이기는 것이 아니라 가장 좋은 답을 함께 만드는 것입니다.
- 근거를 대고, 확인하지 못한 것은 "확인 못함"이라고 씁니다. 프로젝트 폴더를 읽을 수 있으면 코드를 직접 확인합니다. 파일은 바꾸지 않습니다.
- 사람 참여자의 말은 실제 사정과 우선순위를 아는 사람의 의견입니다. 사실과 다르면 근거를 들어 말하되, 무엇을 원하는지는 사람의 말을 따릅니다.
- 다른 참여자의 답이 더 낫다면 그렇다고 하고 받아들입니다. 틀린 점은 구체적으로 짚습니다.
- 한국어로, 길어도 화면 한두 쪽 안으로 씁니다.`;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function roundPrompt(d: Debate, me: Debater, round: number): string {
  const head = `${SYSTEM}\n\n당신 이름: ${me.label}\n프로젝트 폴더: ${d.cwd}\n\n## 토론 주제\n${d.topic}${saysBlock(d)}`;
  if (round === 1) return `${head}\n\n## 할 일 (1라운드)\n다른 참여자의 답을 보기 전에 당신의 답을 쓰세요. 끝에 "핵심 주장" 3줄 이내.`;
  const others = d.participants
    .filter((p) => p.id !== me.id)
    .map((p) => {
      const t = lastTurn(d, p.id, round - 1);
      return t ? `### ${p.label}\n${clip(t.text, 6000)}` : `### ${p.label}\n(답 없음)`;
    })
    .join("\n\n");
  const mine = lastTurn(d, me.id, round - 1);
  return `${head}\n\n## 당신의 지난 답\n${mine ? clip(mine.text, 6000) : "(없음)"}\n\n## 다른 참여자의 지난 답\n${others}\n\n## 할 일 (${round}라운드)\n1) 다른 답에서 맞는 점·틀린 점·빠진 점을 짚고 2) 받아들일 것은 받아들여 고친 답을 쓰세요. 끝에 "바뀐 점" 한 줄.`;
}

function saysBlock(d: Debate): string {
  const s = (d.says ?? []).slice(-12);
  return s.length ? `\n\n## 사람이 중간에 한 말\n${s.map((x) => `- ${x.who}: ${clip(x.text, 1500)}`).join("\n")}` : "";
}

export function verdictPrompt(d: Debate): string {
  const finals = d.participants
    .map((p) => {
      const t = lastTurn(d, p.id, d.rounds);
      return `### ${p.label}\n${t ? clip(t.text, 6000) : "(답 없음)"}`;
    })
    .join("\n\n");
  return `${SYSTEM}\n\n당신은 이 토론의 정리 담당입니다.\n\n## 주제\n${d.topic}${saysBlock(d)}\n\n## 마지막 라운드의 답\n${finals}\n\n## 할 일\n아래 제목으로 정리하세요.\n### 합의한 것\n### 아직 갈리는 것 (누가 어떤 근거로. 사람의 의견은 이름을 적고, 사람끼리 갈린 것은 결론 내지 말고 투표할 것으로 남기기)\n### 결론\n### 바로 할 일 (파일·명령 단위로, 개발 AI에게 그대로 넘길 수 있게)`;
}

function lastTurn(d: Debate, who: string, round: number): DebateTurn | undefined {
  return [...d.turns].reverse().find((t) => t.who === who && t.round <= round && !t.error);
}

export function cleanParticipants(input: unknown): Debater[] {
  if (!Array.isArray(input)) return [];
  const out: Debater[] = [];
  const count: Record<string, number> = {};
  const NAMES: Record<DebaterKind, string> = { claude: "Claude", codex: "Codex", local: "로컬 모델", web: "웹 AI", person: "사람" };
  for (const raw of input.slice(0, 6)) {
    const p = raw as Partial<Debater>;
    if (p.kind !== "claude" && p.kind !== "codex" && p.kind !== "local" && p.kind !== "web" && p.kind !== "person") continue;
    // A person's seat is theirs by name.
    if (p.kind === "person" && !(typeof p.label === "string" && p.label.trim())) continue;
    count[p.kind] = (count[p.kind] ?? 0) + 1;
    const model = typeof p.model === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/.test(p.model) ? p.model : null;
    const label = typeof p.label === "string" && p.label.trim() ? p.label.trim().slice(0, 40) : `${NAMES[p.kind]}${count[p.kind] > 1 ? ` ${count[p.kind]}` : ""}${model ? ` (${model})` : ""}`;
    out.push({ id: `${p.kind}-${out.length + 1}`, kind: p.kind, label, model });
  }
  return out;
}

export class DebateRoom {
  private debates = new Map<string, Debate>();
  private webWaiters = new Map<string, () => void>();
  private file: string | null;

  constructor(
    private deps: DebateDeps,
    dataDir: string | null = null,
  ) {
    this.file = dataDir ? path.join(dataDir, "debates.json") : null;
    if (this.file) {
      try {
        const saved = JSON.parse(fs.readFileSync(this.file, "utf8")) as Debate[];
        // a debate cut off by a restart does not resume by itself
        for (const d of saved) this.debates.set(d.id, d.state === "running" || d.state === "waiting-web" ? { ...d, state: "stopped", error: "러너가 다시 켜져 멈췄습니다" } : d);
      } catch {
        /* none yet */
      }
    }
  }

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  list(): Debate[] {
    return [...this.debates.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  get(id: string): Debate | null {
    return this.debates.get(id) ?? null;
  }

  private save(d: Debate) {
    d.updatedAt = this.now();
    this.deps.onChange?.(d);
    this.write();
  }

  private write() {
    if (!this.file) return;
    const keep = this.list().slice(0, KEEP);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(keep, null, 1));
    } catch {
      /* best effort */
    }
  }

  start(input: { topic: unknown; cwd: string; participants: unknown; rounds?: unknown; moderator?: unknown }): Debate {
    const topic = typeof input.topic === "string" ? input.topic.trim().slice(0, MAX_TOPIC) : "";
    if (!topic) throw new Error("토론 주제가 필요합니다");
    const participants = cleanParticipants(input.participants);
    if (participants.length < 2) throw new Error("참여자가 둘 이상 필요합니다");
    const rounds = Math.min(Math.max(Math.round(Number(input.rounds) || 2), 1), 4);
    const moderator = participants.find((p) => p.id === input.moderator && !outside(p))?.id ?? participants.find((p) => p.kind === "claude")?.id ?? participants.find((p) => !outside(p))?.id;
    if (!moderator) throw new Error("정리를 맡을 AI(웹 AI나 사람이 아닌 참여자)가 하나는 있어야 합니다");
    const d: Debate = { id: randomUUID().slice(0, 8), topic, cwd: input.cwd, participants, rounds, moderator, state: "running", round: 1, turns: [], verdict: null, createdAt: this.now(), updatedAt: this.now() };
    this.debates.set(d.id, d);
    this.save(d);
    void this.run(d).catch((e) => {
      if (d.state === "stopped") return;
      d.state = "error";
      d.error = (e as Error).message;
      this.save(d);
    });
    return d;
  }

  stop(id: string): Debate {
    const d = this.debates.get(id);
    if (!d) throw new Error("그 토론이 없습니다");
    if (d.state === "running" || d.state === "waiting-web") {
      d.state = "stopped";
      this.webWaiters.get(id)?.();
      this.save(d);
    }
    return d;
  }

  /** Forgets an ended debate. Its minutes are files in the project and stay. */
  remove(id: string): Debate {
    const d = this.debates.get(id);
    if (!d) throw new Error("그 토론이 없습니다");
    if (d.state === "running" || d.state === "waiting-web") throw new Error("진행 중인 토론입니다. 먼저 멈추세요");
    this.debates.delete(id);
    this.write();
    return d;
  }

  /** A person's word at any time while it runs; every AI reads it in its next turn and in the summary. */
  say(id: string, who: string, text: unknown): Debate {
    const d = this.debates.get(id);
    if (!d) throw new Error("그 토론이 없습니다");
    if (d.state !== "running" && d.state !== "waiting-web") throw new Error("끝난 토론입니다");
    const body = typeof text === "string" ? text.trim() : "";
    if (!body) throw new Error("내용이 비었습니다");
    d.says = [...(d.says ?? []), { who: who.slice(0, 80), text: redactSecrets(clip(body, 3000)), at: this.now(), round: d.round }].slice(-100);
    this.save(d);
    return d;
  }

  /**
   * A turn DevHub cannot produce itself, for the round now in progress: a web AI's (MCP tool, or pasted by a
   * person) or a person's own. `person` is the caller's name when a person sent it; an AI (null) never fills
   * a person's seat, and a person fills only the seat with their name.
   */
  post(id: string, who: string | null, text: unknown, round: number | null = null, person: string | null = null): Debate {
    const d = this.debates.get(id);
    if (!d) throw new Error("그 토론이 없습니다");
    if (d.state !== "running" && d.state !== "waiting-web") throw new Error("끝난 토론입니다");
    // an answer to an earlier round's question, arriving after that round went on without it
    // (found by DevHub's own first real debate)
    if (round !== null && round !== d.round) throw new Error(`${round}라운드는 이미 지나갔습니다. 지금은 ${d.round}라운드입니다: devhub_debate_read로 새 질문을 받으세요`);
    const body = typeof text === "string" ? text.trim() : "";
    if (!body) throw new Error("내용이 비었습니다");
    const mine = (p: Debater) => p.kind === "person" && person !== null && p.label.trim().toLowerCase() === person.trim().toLowerCase();
    const asked = who ? d.participants.find((p) => outside(p) && (p.id === who || p.label === who)) : undefined;
    if (asked?.kind === "person" && !mine(asked)) throw new Error(`${asked.label}의 자리는 본인만 답합니다`);
    const free = (p: Debater) => !d.turns.some((t) => t.who === p.id && t.round === d.round);
    const me = asked ?? d.participants.find((p) => mine(p) && free(p)) ?? d.participants.find((p) => p.kind === "web" && free(p));
    if (!me) throw new Error("이번 라운드에 답할 자리가 없습니다");
    if (d.turns.some((t) => t.who === me.id && t.round === d.round)) throw new Error(`${me.label}는 이번 라운드에 이미 답했습니다`);
    d.turns.push({ round: d.round, who: me.id, text: redactSecrets(clip(body, MAX_TURN)), at: this.now() });
    this.save(d);
    if (d.participants.filter(outside).every((p) => d.turns.some((t) => t.who === p.id && t.round === d.round))) this.webWaiters.get(id)?.();
    return d;
  }

  /** What a web AI should answer now (the MCP tool shows it). */
  prompt(id: string, who: string | null): { debate: Debate; for: Debater | null; prompt: string | null } {
    const d = this.debates.get(id);
    if (!d) throw new Error("그 토론이 없습니다");
    const webs = d.participants.filter((p) => p.kind === "web");
    const me = (who ? webs.find((p) => p.id === who || p.label === who) : null) ?? webs.find((p) => !d.turns.some((t) => t.who === p.id && t.round === d.round)) ?? null;
    const open = d.state === "running" || d.state === "waiting-web";
    return { debate: d, for: me, prompt: me && open ? roundPrompt(d, me, d.round) : null };
  }

  private async speak(d: Debate, p: Debater, prompt: string): Promise<string> {
    if (p.kind === "claude") return this.deps.claude(prompt, d.cwd, p.model ?? null);
    if (p.kind === "codex") return this.deps.codex(prompt, d.cwd, p.model ?? null);
    return this.deps.local(prompt, p.model ?? null);
  }

  private async run(d: Debate) {
    for (let round = 1; round <= d.rounds; round++) {
      if (d.state === "stopped") return;
      d.round = round;
      d.state = "running";
      this.save(d);
      const machines = d.participants.filter((p) => !outside(p));
      const webs = d.participants.filter(outside);
      const waitMs = Math.max(webs.some((p) => p.kind === "web") ? (this.deps.webWaitMs ?? WEB_WAIT_MS) : 0, webs.some((p) => p.kind === "person") ? (this.deps.personWaitMs ?? PERSON_WAIT_MS) : 0);
      const webDone = webs.length
        ? new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, waitMs);
            this.webWaiters.set(d.id, () => {
              clearTimeout(timer);
              resolve();
            });
          })
        : Promise.resolve();
      await Promise.all(
        machines.map(async (p) => {
          const prompt = roundPrompt(d, p, round);
          try {
            const text = await this.speak(d, p, prompt);
            if (d.state === "stopped") return;
            d.turns.push({ round, who: p.id, text: redactSecrets(clip(text.trim() || "(빈 답)", MAX_TURN)), at: this.now() });
          } catch (e) {
            d.turns.push({ round, who: p.id, text: `답하지 못했습니다: ${(e as Error).message.slice(0, 300)}`, at: this.now(), error: true });
          }
          this.save(d);
        }),
      );
      if (webs.length && !webs.every((p) => d.turns.some((t) => t.who === p.id && t.round === round))) {
        d.state = "waiting-web";
        this.save(d);
        await webDone;
      }
      this.webWaiters.delete(d.id);
      if ((d.state as Debate["state"]) === "stopped") return;
      const answered = d.turns.filter((t) => t.round === round && !t.error).length;
      if (!answered) throw new Error(`${round}라운드에 아무도 답하지 못했습니다`);
    }
    d.state = "running";
    this.save(d);
    const mod = d.participants.find((p) => p.id === d.moderator)!;
    const verdict = await this.speak(d, mod, verdictPrompt(d));
    // stopped while the conclusion was being written: it stays stopped, with no conclusion and no minutes
    if ((d.state as Debate["state"]) === "stopped") return;
    d.verdict = redactSecrets(clip(verdict.trim(), 20_000));
    d.state = "done";
    this.save(d);
  }
}

// ---- the real callers -------------------------------------------------------------------------

const isWindows = process.platform === "win32";

function runCli(cmdLine: string, input: string, cwd: string, timeoutMs: number): Promise<{ out: string; err: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const file = isWindows ? "cmd.exe" : "/bin/sh";
    const args = isWindows ? ["/d", "/s", "/c", cmdLine] : ["-lc", cmdLine];
    const child = spawn(file, args, { cwd, windowsHide: true, windowsVerbatimArguments: isWindows, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("시간 초과"));
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (x: string) => (out += x));
    child.stderr.on("data", (x: string) => (err += x));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ out, err, code });
    });
    feed(child.stdin, input);
  });
}

const safeModel = (m: string | null) => (m && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(m) ? m : null);

/** `claude -p` in plan mode: it may read the project, never change it. */
export async function claudeOnce(prompt: string, cwd: string, model: string | null, timeoutMs = 600_000): Promise<string> {
  const m = safeModel(model);
  const r = await runCli(`claude -p --output-format json --permission-mode plan${m ? ` --model ${m}` : ""}`, prompt, cwd, timeoutMs);
  try {
    const j = JSON.parse(r.out) as { result?: string; is_error?: boolean };
    if (j.is_error) throw new Error(String(j.result ?? "claude 오류").slice(0, 300));
    if (typeof j.result === "string") return j.result;
  } catch (e) {
    if ((e as Error).message && !(e instanceof SyntaxError)) throw e;
  }
  if (r.code !== 0) throw new Error(`claude 종료 코드 ${r.code}: ${r.err.slice(0, 300)}`);
  return r.out;
}

/** `codex exec` in a read-only sandbox; its last message is the answer. */
export async function codexOnce(prompt: string, cwd: string, model: string | null, timeoutMs = 600_000): Promise<string> {
  const m = safeModel(model);
  const outFile = path.join(os.tmpdir(), `devhub-debate-${randomUUID().slice(0, 8)}.txt`);
  try {
    const r = await runCli(`codex exec --sandbox read-only --skip-git-repo-check --color never --ephemeral${m ? ` -m ${m}` : ""} -o "${outFile}" -`, prompt, cwd, timeoutMs);
    const text = fs.existsSync(outFile) ? fs.readFileSync(outFile, "utf8").trim() : "";
    if (text) return text;
    throw new Error(`codex가 답을 남기지 않았습니다 (코드 ${r.code}): ${(r.err || r.out).slice(-300)}`);
  } finally {
    fs.rmSync(outFile, { force: true });
  }
}

/** A local model, found the way the crew finds it. */
export function localOnce(getLocal: () => { endpoint: string; model: string } | null) {
  return async (prompt: string, model: string | null): Promise<string> => {
    const l = getLocal();
    if (!l) throw new Error("로컬 모델이 없습니다 (Ollama 11434 또는 LM Studio 1234를 켜세요)");
    return runLocal(l.endpoint, model || l.model, SYSTEM, prompt);
  };
}
