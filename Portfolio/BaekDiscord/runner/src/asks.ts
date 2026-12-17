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
  /** Work is stopped until the answer. */
  blocking: boolean;
  from: string;
  fromKind: "ai" | "system";
  at: number;
  state: AskState;
  answer: string | null;
  answeredBy: string | null;
  answeredAt: number | null;
}

const KEEP = 300;
const clip = (v: unknown, n: number) => (typeof v === "string" ? redactSecrets(v.trim()).slice(0, n) : "");
const kindOf = (v: unknown): AskKind => (typeof v === "string" && v in ASK_KIND_LABEL ? (v as AskKind) : "other");

export interface AskDeps {
  file: string;
  /** A blocking ask goes out as an alert that must arrive. */
  alert?(key: string, level: "high" | "mid", text: string): void;
  /** Said in the project's room, when it has one. */
  say?(root: string, text: string): void;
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
  ask(input: { root?: string | null; kind?: unknown; title?: unknown; why?: unknown; how?: unknown; blocking?: unknown; key?: string; from: string; fromKind: "ai" | "system" }): Ask {
    const title = clip(input.title, 160);
    if (!title) throw new RunnerError("bad_request", "무엇이 필요한지 한 줄로 적으세요");
    const why = clip(input.why, 1200);
    if (!why) throw new RunnerError("bad_request", "왜 필요한지 적으세요(없으면 무엇이 막히는지)");
    const root = input.root ? path.resolve(input.root) : null;
    const key = input.key ?? `${root ?? ""}|${crypto.createHash("sha256").update(title.toLowerCase()).digest("hex").slice(0, 16)}`;
    const open = this.list.find((a) => a.key === key && a.state === "open");
    if (open) return open;
    const a: Ask = { id: `ask-${crypto.randomUUID().slice(0, 8)}`, key, root, kind: kindOf(input.kind), title, why, how: clip(input.how, 2000), blocking: input.blocking === true, from: clip(input.from, 60) || "AI", fromKind: input.fromKind, at: this.now(), state: "open", answer: null, answeredBy: null, answeredAt: null };
    this.list.push(a);
    this.save();
    const where = root ? ` (${path.basename(root)})` : "";
    const line = `${a.from}의 부탁${where}: ${a.title}${a.blocking ? " · 이게 있어야 계속합니다" : ""}`;
    if (a.blocking) this.d.alert?.(`ask:${a.id}`, "high", `${line}\n왜: ${a.why}${a.how ? `\n어떻게: ${a.how.slice(0, 400)}` : ""}`);
    if (root) this.d.say?.(root, line);
    return a;
  }

  answer(id: string, state: "done" | "declined", answer: unknown, by: string): Ask {
    const a = this.get(id);
    if (a.state !== "open") throw new RunnerError("bad_request", "이미 답한 부탁입니다");
    Object.assign(a, { state, answer: clip(answer, 2000) || null, answeredBy: clip(by, 60) || "사람", answeredAt: this.now() });
    this.save();
    if (a.root) this.d.say?.(a.root, `${a.answeredBy}: "${a.title}" ${state === "done" ? "해 둠" : "하지 않기로 함"}${a.answer ? ` · ${a.answer.slice(0, 200)}` : ""}`);
    return a;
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

/** For an AI: its asks and the answers, so it knows what came back. */
export function asksText(list: Ask[]): string {
  if (!list.length) return "부탁한 것이 없습니다";
  return list
    .slice(0, 30)
    .map((a) => `- ${a.id} [${a.state === "open" ? "기다림" : a.state === "done" ? "해 줌" : "안 하기로"}] ${ASK_KIND_LABEL[a.kind]}: ${a.title}${a.answer ? ` → ${a.answer}` : ""}`)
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

export async function askRoutes(book: AskBook, method: string, route: string, url: URL, readJson: () => Promise<unknown>, who: { by: string; ai: boolean }, root: (cwd: string) => string): Promise<{ status: number; body: unknown } | null> {
  if (route !== "/asks" && !route.startsWith("/asks/")) return null;
  if (route === "/asks" && method === "GET") {
    const cwd = url.searchParams.get("cwd");
    const list = book.all(cwd ? root(cwd) : null);
    return { status: 200, body: { asks: list, text: url.searchParams.get("text") ? asksText(list) : undefined } };
  }
  if (route === "/asks" && method === "POST") {
    const b = (await readJson()) as Record<string, unknown>;
    const a = book.ask({ ...b, root: typeof b.root === "string" && b.root ? root(b.root) : null, from: clip(b.who, 60) || who.by, fromKind: who.ai ? "ai" : "system" });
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
