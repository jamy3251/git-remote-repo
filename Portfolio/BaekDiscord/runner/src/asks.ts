import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { RunnerError } from "./errors.js";
import { redactSecrets } from "./security.js";
import { writeJsonAtomic } from "./store/files.js";

/**
 * 부탁함: what only a person can give, asked for plainly instead of ending in "waiting".
 *
 * An AI (through MCP) or DevHub itself (a missing tool, a limit nearly used, a tunnel that cannot open) asks
 * for one concrete thing: what, why it is needed, how to do it, and whether work is stopped until then.
 * Asks show first in the person's to-do list, a blocking one goes out as an alert that must arrive, and the
 * answer goes back to whoever asked (devhub_asks shows it to the AI). The same need is asked once.
 */

export type AskKind = "decision" | "resource" | "account" | "key" | "install" | "device" | "review" | "other";
export const ASK_KIND_LABEL: Record<AskKind, string> = { decision: "정할 것", resource: "자료", account: "계정·권한", key: "키·토큰", install: "설치", device: "실기기·실물 확인", review: "확인·검토", other: "기타" };
export type AskState = "open" | "done" | "declined";

export interface Ask {
  id: string;
  /** Same need, same key: asked once while it is open. */
  key: string;
  root: string | null;
  kind: AskKind;
  title: string;
  why: string;
  /** Steps the person can follow, or the choices to pick from. */
  how: string;
  /** Choices to pick from: given by the AI, or read from "(1) … (2) …" in how. Answering by number picks one. */
  options?: string[];
  /** Work is stopped until the answer. */
  blocking: boolean;
  from: string;
  fromKind: "ai" | "system";
  /** The DevHub session whose AI asked: the answer is typed into it while it still runs. */
  session?: string | null;
  /** The answer reached that session. */
  delivered?: boolean;
  at: number;
  state: AskState;
  answer: string | null;
  answeredBy: string | null;
  answeredAt: number | null;
  /** A blocking ask nobody answered was alerted again at this time (once). */
  remindedAt?: number | null;
}

const KEEP = 300;
/** A blocking ask left unanswered this long is alerted once more. */
export const REMIND_AFTER_MS = 30 * 60_000;

/** The short code a person types on a phone: the first 4 letters of the id. */
export const askCode = (a: Pick<Ask, "id">) => a.id.slice(4, 8);

/** "(1) 그대로 (2) 소수 둘째 자리", "1) a 2) b", or numbered lines: two or more choices, else none. */
export function optionsOf(how: string): string[] {
  const text = how.replace(/\r/g, "");
  const marks = [...text.matchAll(/(?:^|\s)(?:\((\d)\)|(\d)[).])\s+/g)];
  if (marks.length < 2) return [];
  const nums = marks.map((m) => Number(m[1] ?? m[2]));
  if (nums.some((n, i) => n !== i + 1)) return [];
  return marks
    .map((m, i) => text.slice((m.index ?? 0) + m[0].length, i + 1 < marks.length ? marks[i + 1].index : undefined).trim().replace(/[,;]$/, "").trim())
    .map((o) => o.split("\n")[0].trim().slice(0, 120))
    .filter(Boolean)
    .slice(0, 6);
}
const optionList = (v: unknown, how: string): string[] => {
  const given = Array.isArray(v) ? v.map((x) => clip(x, 120)).filter(Boolean).slice(0, 6) : [];
  return given.length >= 2 ? given : optionsOf(how);
};
const clip = (v: unknown, n: number) => (typeof v === "string" ? redactSecrets(v.trim()).slice(0, n) : "");
const kindOf = (v: unknown): AskKind => (typeof v === "string" && v in ASK_KIND_LABEL ? (v as AskKind) : "other");

export interface AskDeps {
  file: string;
  /** A blocking ask goes out as an alert that must arrive. */
  alert?(key: string, level: "high" | "mid", text: string): void;
  /** Said in the project's room, when it has one. */
  say?(root: string, text: string): void;
  /** Types the answer into the session that asked; false when it is no longer running or takes no input. */
  deliver?(session: string, text: string, ask: Ask): boolean;
  now?(): number;
}

export class AskBook {
  private list: Ask[] = [];
  constructor(private readonly d: AskDeps) {
    try {
      this.list = (JSON.parse(fs.readFileSync(d.file, "utf8")) as Ask[]).filter((a) => a && typeof a.id === "string");
    } catch {
      /* none yet */
    }
  }
  private now() {
    return this.d.now?.() ?? Date.now();
  }
  private save() {
    const open = this.list.filter((a) => a.state === "open");
    const closed = this.list.filter((a) => a.state !== "open").sort((a, b) => (b.answeredAt ?? b.at) - (a.answeredAt ?? a.at));
    this.list = [...open, ...closed.slice(0, KEEP)];
    fs.mkdirSync(path.dirname(this.d.file), { recursive: true });
    writeJsonAtomic(this.d.file, this.list);
  }

  /** Ask for something. The same open need returns the earlier ask instead of asking twice. */
  ask(input: { root?: string | null; kind?: unknown; title?: unknown; why?: unknown; how?: unknown; options?: unknown; blocking?: unknown; key?: string; from: string; fromKind: "ai" | "system"; session?: string | null }): Ask {
    const title = clip(input.title, 160);
    if (!title) throw new RunnerError("bad_request", "무엇이 필요한지 한 줄로 적으세요");
    const why = clip(input.why, 1200);
    if (!why) throw new RunnerError("bad_request", "왜 필요한지 적으세요(없으면 무엇이 막히는지)");
    const root = input.root ? path.resolve(input.root) : null;
    const key = input.key ?? `${root ?? ""}|${crypto.createHash("sha256").update(title.toLowerCase()).digest("hex").slice(0, 16)}`;
    const open = this.list.find((a) => a.key === key && a.state === "open");
    if (open) return open;
    const a: Ask = { id: `ask-${crypto.randomUUID().slice(0, 8)}`, key, root, kind: kindOf(input.kind), title, why, how: clip(input.how, 2000), blocking: input.blocking === true, from: clip(input.from, 60) || "AI", fromKind: input.fromKind, session: input.session ?? null, at: this.now(), state: "open", answer: null, answeredBy: null, answeredAt: null };
    const options = optionList(input.options, a.how);
    if (options.length) a.options = options;
    this.list.push(a);
    this.save();
    const where = root ? ` (${path.basename(root)})` : "";
    const line = `${a.from}의 부탁${where}: ${a.title}${a.blocking ? " · 이게 있어야 계속합니다" : ""}`;
    if (a.blocking) this.d.alert?.(`ask:${a.id}`, "high", alertText(a, line));
    if (root) this.d.say?.(root, line);
    return a;
  }

  answer(id: string, state: "done" | "declined", answer: unknown, by: string): Ask {
    const a = this.get(id);
    if (a.state !== "open") throw new RunnerError("bad_request", "이미 답한 부탁입니다");
    Object.assign(a, { state, answer: clip(answer, 2000) || null, answeredBy: clip(by, 60) || "사람", answeredAt: this.now() });
    if (a.session && this.d.deliver) {
      const said = state === "done" ? "해 줬습니다" : "하지 않기로 했습니다";
      a.delivered = this.d.deliver(a.session, `[DevHub 부탁 답] "${a.title}"을(를) ${a.answeredBy}이(가) ${said}.${a.answer ? ` 답: ${a.answer}` : ""} 이 답에 맞춰 이어서 진행하세요.`, a);
    }
    this.save();
    if (a.root) this.d.say?.(a.root, `${a.answeredBy}: "${a.title}" ${state === "done" ? "해 둠" : "하지 않기로 함"}${a.answer ? ` · ${a.answer.slice(0, 200)}` : ""}`);
    return a;
  }

  /** Blocking asks nobody answered for a while: alerted once more, so a missed message does not stall the work. */
  remind(after = REMIND_AFTER_MS): Ask[] {
    const now = this.now();
    const due = this.list.filter((a) => a.state === "open" && a.blocking && !a.remindedAt && now - a.at >= after);
    for (const a of due) {
      a.remindedAt = now;
      this.d.alert?.(`ask:${a.id}:again`, "high", alertText(a, `아직 답이 없습니다(${Math.round((now - a.at) / 60_000)}분째): ${a.from}의 부탁 · ${a.title}`));
    }
    if (due.length) this.save();
    return due;
  }

  /** An open ask from the code a person typed (the first letters of its id). */
  byCode(code: string): Ask | null {
    const c = code.trim().toLowerCase().replace(/^ask-/, "");
    if (c.length < 3) return null;
    const hits = this.list.filter((a) => a.state === "open" && a.id.slice(4).startsWith(c));
    return hits.length === 1 ? hits[0] : null;
  }

  /** A need DevHub found that is no longer there (the tool got installed): closes its open ask. */
  resolve(key: string, note: string): void {
    const a = this.list.find((x) => x.key === key && x.state === "open");
    if (!a) return;
    Object.assign(a, { state: "done", answer: note, answeredBy: "DevHub", answeredAt: this.now() });
    this.save();
  }

  get(id: string): Ask {
    const a = this.list.find((x) => x.id === id);
    if (!a) throw new RunnerError("not_found", "그 부탁이 없습니다");
    return a;
  }

  /** Open first (blocking first), then the latest answered. */
  all(root?: string | null): Ask[] {
    const mine = this.list.filter((a) => !root || !a.root || a.root.toLowerCase() === path.resolve(root).toLowerCase());
    return mine.sort((a, b) => Number(b.state === "open") - Number(a.state === "open") || Number(b.blocking) - Number(a.blocking) || (b.answeredAt ?? b.at) - (a.answeredAt ?? a.at));
  }
  open(): Ask[] {
    return this.all().filter((a) => a.state === "open");
  }
}

/** The alert for a blocking ask: what, why, the choices, and how to answer from the phone. */
function alertText(a: Ask, line: string): string {
  const code = askCode(a);
  const out = [line, `왜: ${a.why}`];
  if (a.options?.length) out.push(...a.options.map((o, i) => `  ${i + 1}. ${o}`));
  else if (a.how) out.push(`어떻게: ${a.how.slice(0, 400)}`);
  out.push(a.options?.length ? `답하기: 이 메시지에 답장으로 번호, 또는 /a ${code} 1` : `답하기: 이 메시지에 답장으로 "해 둠 …" / "안 함 …", 또는 /a ${code} 해 둠 …`);
  return out.join("\n");
}

/**
 * A person's answer typed on a phone: "/a 3f2c 2", "/a 3f2c 해 둠 .env에 넣음", "/a 3f2c 안 함 지금은 못 함", or the same
 * without "/a 3f2c" as a reply to the alert (the code is read from the alert it answers). "/a" alone lists what is open.
 */
export function messengerAnswer(book: AskBook, text: string, replyTo?: string | null): { reply: string; answer?: { id: string; state: "done" | "declined"; text: string } } | null {
  const t = text.trim();
  let code: string | null = null;
  let rest = t;
  const cmd = /^\/a(?:@\w+)?(?:\s+([0-9a-f]{3,8})\b)?\s*([\s\S]*)$/i.exec(t);
  if (cmd) {
    code = cmd[1] ?? null;
    rest = cmd[2] ?? "";
    if (!code) {
      const open = book.open();
      const head = rest.trim() ? "코드를 알아보지 못했습니다. " : "";
      return { reply: open.length ? [`${head}답을 기다리는 부탁:`, ...open.slice(0, 10).map((a) => `- ${askCode(a)} ${a.title}${a.options?.length ? ` (${a.options.map((o, i) => `${i + 1}. ${o}`).join(" / ")})` : ""}`), "답하기: /a <코드> 해 둠 … 또는 /a <코드> <번호>"].join("\n") : "답을 기다리는 부탁이 없습니다" };
    }
  } else if (replyTo) {
    code = /\/a ([0-9a-f]{4})\b/.exec(replyTo)?.[1] ?? null;
    if (!code) return null;
  } else return null;
  const a = book.byCode(code);
  if (!a) return { reply: `${code}에 맞는, 답을 기다리는 부탁이 없습니다. /a 로 목록을 보세요` };
  const num = /^(\d)\s*([\s\S]*)$/.exec(rest);
  if (num && a.options?.length) {
    const pick = a.options[Number(num[1]) - 1];
    if (!pick) return { reply: `1부터 ${a.options.length}까지 고르세요` };
    return { reply: `"${a.title}" → ${pick}`, answer: { id: a.id, state: "done", text: num[2].trim() ? `${pick} · ${num[2].trim()}` : pick } };
  }
  const no = /^(안\s*함|안\s*하기로|거절|no)(?=\s|$)\s*([\s\S]*)$/i.exec(rest);
  if (no) return { reply: `"${a.title}" 안 하기로 했습니다`, answer: { id: a.id, state: "declined", text: no[2].trim() } };
  const yes = /^(해\s*둠|했음|했어|ok|done)(?=\s|$)\s*([\s\S]*)$/i.exec(rest);
  const body = (yes ? yes[2] : rest).trim();
  if (!yes && !body) return { reply: a.options?.length ? `번호로 고르세요: ${a.options.map((o, i) => `${i + 1}. ${o}`).join(" / ")}` : `"해 둠 …" 또는 "안 함 …"으로 답하세요` };
  return { reply: `"${a.title}" 해 둠으로 답했습니다`, answer: { id: a.id, state: "done", text: body } };
}

/** The "do you trust this folder?" screen (Claude Code, Codex), which holds a new session until someone answers in its terminal. */
export const TRUST_SCREEN = /Yes, I trust this folder|Do you trust the files in this folder|Do you trust the contents of this directory|Trust this folder\?[\s\S]*Trust and continue/;
/**
 * The keys that answer it, chosen so that a key the terminal drops leaves the safe side. Claude Code starts on
 * "No, exit": trusting is one step down and Enter (a lost Down exits), not trusting is Enter. Codex starts on
 * "1. Yes, continue": trusting is Enter; not trusting is ending the session (null), never keys.
 */
export function trustKeys(agent: string | null | undefined, trust: boolean): string[] | null {
  if (agent === "codex") return trust ? ["\r"] : null;
  return trust ? ["\x1b[B", "\r"] : ["\r"];
}
/**
 * Codex's "Update available!" screen, which starts on "1. Update now". DevHub starts Codex with the update check
 * off; if the screen shows anyway it presses nothing (a lost key would leave Enter on "Update now") and asks.
 */
export const CODEX_UPDATE_SCREEN = /Update available!?[^\n]*?->\s*([\d.]+)[\s\S]*2\.\s*Skip/;
export const trustKey = (session: string) => `trust:${session}`;

/** "[부탁] 무엇 / 왜 / 어떻게" lines an AI wrote in its answer when it had no tool to ask with. */
export function askLines(text: string): Array<{ title: string; why: string; how: string }> {
  return [...text.replace(/\r/g, "").matchAll(/^[ \t>*-]*\[부탁\][ \t]*(.+)$/gm)]
    .map((m) => m[1].split(/\s+\/\s+/))
    .map(([title, why, ...how]) => ({ title: (title ?? "").trim().slice(0, 160), why: (why ?? "").trim().slice(0, 1200) || "이유를 적지 않았습니다", how: how.join(" / ").trim().slice(0, 2000) }))
    // the instruction's own example is not an ask
    .filter((a) => a.title && a.title !== "무엇" && !/^무엇\s*\/?$/.test(a.title))
    .slice(0, 10);
}

/** For an AI: its asks and the answers, so it knows what came back. */
export function asksText(list: Ask[]): string {
  if (!list.length) return "부탁한 것이 없습니다";
  return list
    .slice(0, 30)
    .map((a) => `- ${a.id} [${a.state === "open" ? "기다림" : a.state === "done" ? "해 줌" : "안 하기로"}] ${ASK_KIND_LABEL[a.kind]}: ${a.title}${a.state === "open" && a.options?.length ? ` (고를 것: ${a.options.map((o, i) => `${i + 1}. ${o}`).join(" / ")})` : ""}${a.answer ? ` → ${a.answer}` : ""}`)
    .join("\n");
}

// ---------- what DevHub itself sees that only a person can fix ----------

export interface Checks {
  has: { claude: boolean; codex: boolean; git: boolean; tunnel: boolean };
  gitName: string | null;
  /** The tunnel's last error. */
  tunnelError?: string | null;
  /** Guests are invited (a tunnel will be needed). */
  guests?: number;
}
export interface Need {
  key: string;
  kind: AskKind;
  title: string;
  why: string;
  how: string;
  blocking: boolean;
}

export function needsOf(c: Checks): Need[] {
  const out: Need[] = [];
  if (!c.has.claude && !c.has.codex)
    out.push({ key: "need:agent", kind: "install", title: "Claude Code나 Codex 설치", why: "AI 세션을 하나도 시작할 수 없습니다", how: "npm install -g @anthropic-ai/claude-code 를 실행하고 claude 를 한 번 열어 로그인하세요. Codex는 npm install -g @openai/codex", blocking: true });
  if (c.has.git && !c.gitName)
    out.push({ key: "need:git-name", kind: "account", title: "git 사용자 이름 정하기", why: "커밋·변경 보고서·투표 서명에 이름이 필요한데 이 PC에 git 이름이 없습니다", how: 'git config --global user.name "이름" 과 git config --global user.email "메일" 을 한 번 실행하세요', blocking: false });
  if (c.tunnelError && /다른 프로그램이 쓰고|already online|로그인이 필요/.test(c.tunnelError))
    out.push({ key: "need:tunnel", kind: /로그인/.test(c.tunnelError) ? "key" : "decision", title: "밖에서 들어올 주소를 열 수 없습니다", why: c.tunnelError, how: /로그인/.test(c.tunnelError) ? "ngrok 대시보드에서 authtoken을 복사해 ngrok config add-authtoken <토큰> 을 실행하세요" : "다른 ngrok을 끄거나, winget install Cloudflare.cloudflared 로 cloudflared를 설치한 뒤 다시 여세요", blocking: (c.guests ?? 0) > 0 });
  else if ((c.guests ?? 0) > 0 && !c.has.tunnel)
    out.push({ key: "need:tunnel-tool", kind: "install", title: "친구가 들어올 주소를 열 도구 설치", why: "초대한 사람이 있는데 ngrok도 cloudflared도 없습니다", how: "winget install Cloudflare.cloudflared (가입 없이 됨) 또는 winget install Ngrok.Ngrok 후 ngrok config add-authtoken <토큰>", blocking: true });
  return out;
}

/** Ask for what is needed now, and close the asks whose need went away. */
export function syncNeeds(book: AskBook, c: Checks): void {
  const now = needsOf(c);
  const keys = new Set(now.map((n) => n.key));
  for (const n of now) book.ask({ ...n, from: "DevHub", fromKind: "system" });
  for (const k of ["need:agent", "need:git-name", "need:tunnel", "need:tunnel-tool"]) if (!keys.has(k)) book.resolve(k, "이제 필요 없음(저절로 확인)");
}

// ---------- routes ----------

export async function askRoutes(book: AskBook, method: string, route: string, url: URL, readJson: () => Promise<unknown>, who: { by: string; ai: boolean; session?: string | null }, root: (cwd: string) => string): Promise<{ status: number; body: unknown } | null> {
  if (route !== "/asks" && !route.startsWith("/asks/")) return null;
  if (route === "/asks" && method === "GET") {
    const cwd = url.searchParams.get("cwd");
    const list = book.all(cwd ? root(cwd) : null);
    return { status: 200, body: { asks: list, text: url.searchParams.get("text") ? asksText(list) : undefined } };
  }
  if (route === "/asks" && method === "POST") {
    const b = (await readJson()) as Record<string, unknown>;
    const a = book.ask({ ...b, root: typeof b.root === "string" && b.root ? root(b.root) : null, from: (who.ai && who.session ? who.by : clip(b.who, 60)) || who.by, fromKind: who.ai ? "ai" : "system", session: who.ai ? (who.session ?? null) : null });
    return { status: 201, body: { ask: a } };
  }
  const m = /^\/asks\/(ask-[a-z0-9]{8})\/(done|declined)$/.exec(route);
  if (m && method === "POST") {
    // Only a person answers: an AI cannot mark its own request as given.
    if (who.ai) throw new RunnerError("level_forbidden", "부탁에 답하는 것은 사람입니다");
    const b = (await readJson()) as { answer?: unknown };
    return { status: 200, body: { ask: book.answer(m[1], m[2] as "done" | "declined", b.answer, who.by) } };
  }
  return null;
}
