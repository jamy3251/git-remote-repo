import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SharedSkill, SkillLogEntry, SkillVersion } from "./protocol.js";
import { RunnerError } from "./errors.js";
import { redactSecrets } from "./security.js";

/**
 * 스킬 공유: people and AIs share Claude Code skills (SKILL.md) inside a project.
 *
 * Every change is a numbered version kept in `.devhub/skills/<name>/v<n>.md` with who wrote it and why.
 * A version reaches the AIs only after someone other than its writer approves it (same rule as team
 * memory); the approved version is then installed at `.claude/skills/<name>/SKILL.md`, where Claude Code
 * picks it up in every session of the project. `log.jsonl` keeps every proposal, decision and install.
 * A person can share a personal skill (~/.claude/skills) with the team, and take a team skill home.
 */

export const SKILLS_DIR = path.join(".devhub", "skills");
export const INSTALL_DIR = path.join(".claude", "skills");
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MAX_CONTENT = 60_000;

export function personalSkillsDir(): string {
  return process.env.DEVHUB_PERSONAL_SKILLS ?? path.join(os.homedir(), ".claude", "skills");
}

export function cleanName(raw: unknown): string {
  const n = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
  if (!NAME.test(n)) throw new RunnerError("bad_request", "스킬 이름은 영어 소문자·숫자·하이픈으로 쓰세요");
  return n;
}

const hash = (s: string) => crypto.createHash("sha256").update(s.replace(/\r\n/g, "\n")).digest("hex").slice(0, 12);
const one = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const same = (a: string | null, b: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** Frontmatter fields of a SKILL.md (name, description). */
export function frontmatter(content: string): { name: string | null; description: string | null; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
  if (!m) return { name: null, description: null, body: content };
  const field = (k: string) => {
    const f = new RegExp(`^${k}:\\s*(.*)$`, "m").exec(m[1]);
    return f ? f[1].trim().replace(/^["']|["']$/g, "") : null;
  };
  return { name: field("name"), description: field("description"), body: m[2] };
}

/** Make sure the file has the frontmatter Claude Code needs; the given name always wins. */
export function normalizeSkill(name: string, description: string, content: string): string {
  const fm = frontmatter(content);
  const desc = one(description || fm.description || "", 1000);
  if (!desc) throw new RunnerError("bad_request", "스킬 설명(언제 쓰는지)을 쓰세요. AI가 이 설명을 보고 스킬을 고릅니다");
  const body = fm.body.trim();
  if (!body) throw new RunnerError("bad_request", "스킬 본문이 비었습니다");
  return `---\nname: ${name}\ndescription: ${desc.replace(/\n/g, " ")}\n---\n\n${body}\n`;
}

interface Registry {
  skills: Array<Omit<SharedSkill, "installed">>;
}

export class SkillStore {
  private reg(root: string): Registry {
    try {
      const r = JSON.parse(fs.readFileSync(path.join(root, SKILLS_DIR, "registry.json"), "utf8")) as Registry;
      return Array.isArray(r.skills) ? r : { skills: [] };
    } catch {
      return { skills: [] };
    }
  }

  private saveReg(root: string, r: Registry): void {
    fs.mkdirSync(path.join(root, SKILLS_DIR), { recursive: true });
    fs.writeFileSync(path.join(root, SKILLS_DIR, "registry.json"), `${JSON.stringify(r, null, 2)}\n`, "utf8");
  }

  private versionFile(root: string, name: string, v: number): string {
    return path.join(root, SKILLS_DIR, name, `v${v}.md`);
  }

  private installFile(root: string, name: string): string {
    return path.join(root, INSTALL_DIR, name, "SKILL.md");
  }

  log(root: string): SkillLogEntry[] {
    try {
      return fs
        .readFileSync(path.join(root, SKILLS_DIR, "log.jsonl"), "utf8")
        .split(/\r?\n/)
        .filter(Boolean)
        .map((l) => JSON.parse(l) as SkillLogEntry);
    } catch {
      return [];
    }
  }

  private appendLog(root: string, e: SkillLogEntry): void {
    fs.mkdirSync(path.join(root, SKILLS_DIR), { recursive: true });
    fs.appendFileSync(path.join(root, SKILLS_DIR, "log.jsonl"), `${JSON.stringify(e)}\n`, "utf8");
  }

  list(root: string): SharedSkill[] {
    return this.reg(root).skills.map((s) => ({ ...s, installed: this.isInstalled(root, s.name, s.current) }));
  }

  private isInstalled(root: string, name: string, current: number | null): boolean {
    if (current === null) return false;
    try {
      return hash(fs.readFileSync(this.installFile(root, name), "utf8")) === hash(fs.readFileSync(this.versionFile(root, name, current), "utf8"));
    } catch {
      return false;
    }
  }

  get(root: string, rawName: string): SharedSkill {
    const name = cleanName(rawName);
    const s = this.list(root).find((x) => x.name === name);
    if (!s) throw new RunnerError("not_found", `스킬 ${name} 없음`);
    return s;
  }

  content(root: string, rawName: string, v?: number | null): string {
    const s = this.get(root, rawName);
    const ver = v ?? s.current ?? s.versions[s.versions.length - 1]?.v;
    if (!ver || !s.versions.some((x) => x.v === ver)) throw new RunnerError("not_found", "그 버전이 없습니다");
    return fs.readFileSync(this.versionFile(root, s.name, ver), "utf8");
  }

  /** Propose a new skill or a new version of one. The same content as the newest version is not a change. */
  propose(root: string, input: { name: unknown; description?: unknown; content: unknown; note?: unknown }, by: string, byKind: "person" | "ai", now = Date.now()): SharedSkill {
    const name = cleanName(input.name);
    const raw = typeof input.content === "string" ? input.content : "";
    if (raw.length > MAX_CONTENT) throw new RunnerError("bad_request", "스킬이 너무 깁니다(6만 자 상한)");
    if (redactSecrets(raw) !== raw) throw new RunnerError("bad_request", "스킬에 비밀값처럼 보이는 값이 있습니다. 지우고 다시 올리세요");
    const reg = this.reg(root);
    let s = reg.skills.find((x) => x.name === name);
    const content = normalizeSkill(name, one(input.description, 1000) || s?.description || "", raw);
    const h = hash(content);
    const last = s?.versions[s.versions.length - 1];
    if (last && last.hash === h && last.state !== "rejected") return { ...s!, installed: this.isInstalled(root, name, s!.current) };
    if (!s) {
      s = { name, description: frontmatter(content).description ?? "", current: null, versions: [] };
      reg.skills.push(s);
    }
    const v = (last?.v ?? 0) + 1;
    const who = one(by, 60) || "알 수 없음";
    const ver: SkillVersion = { v, by: who, byKind, at: now, note: one(input.note, 300), state: "proposed", decidedBy: null, decidedAt: null, hash: h };
    fs.mkdirSync(path.dirname(this.versionFile(root, name, v)), { recursive: true });
    fs.writeFileSync(this.versionFile(root, name, v), content, "utf8");
    s.versions.push(ver);
    this.saveReg(root, reg);
    this.appendLog(root, { at: now, skill: name, v, event: "proposed", by: who, note: ver.note || undefined });
    return { ...s, installed: this.isInstalled(root, name, s.current) };
  }

  /** A person approves a version; the writer cannot approve their own, an AI cannot approve at all. Approving installs it. */
  approve(root: string, rawName: string, v: number, by: string, byKind: "person" | "ai", now = Date.now()): SharedSkill {
    if (byKind === "ai") throw new RunnerError("bad_request", "AI는 스킬을 승인할 수 없습니다. 사람이 확인해야 합니다");
    const reg = this.reg(root);
    const s = reg.skills.find((x) => x.name === cleanName(rawName));
    const ver = s?.versions.find((x) => x.v === v);
    if (!s || !ver) throw new RunnerError("not_found", "그 스킬 버전이 없습니다");
    if (ver.state !== "proposed") throw new RunnerError("bad_request", "이미 정한 버전입니다");
    if (same(ver.by, by)) throw new RunnerError("bad_request", "올린 사람은 자기 버전을 승인할 수 없습니다. 다른 사람이 읽고 승인해야 합니다");
    ver.state = "approved";
    ver.decidedBy = one(by, 60);
    ver.decidedAt = now;
    // An older open proposal is overtaken by the approved one.
    for (const o of s.versions) if (o.v < v && o.state === "proposed") Object.assign(o, { state: "rejected", decidedBy: ver.decidedBy, decidedAt: now });
    if (s.current === null || v > s.current) s.current = v;
    s.description = frontmatter(fs.readFileSync(this.versionFile(root, s.name, v), "utf8")).description ?? s.description;
    this.saveReg(root, reg);
    this.appendLog(root, { at: now, skill: s.name, v, event: "approved", by: ver.decidedBy });
    this.install(root, s.name, ver.decidedBy);
    return { ...s, installed: this.isInstalled(root, s.name, s.current) };
  }

  reject(root: string, rawName: string, v: number, by: string, note: string, now = Date.now()): SharedSkill {
    const reg = this.reg(root);
    const s = reg.skills.find((x) => x.name === cleanName(rawName));
    const ver = s?.versions.find((x) => x.v === v);
    if (!s || !ver) throw new RunnerError("not_found", "그 스킬 버전이 없습니다");
    if (ver.state !== "proposed") throw new RunnerError("bad_request", "이미 정한 버전입니다");
    Object.assign(ver, { state: "rejected", decidedBy: one(by, 60), decidedAt: now });
    this.saveReg(root, reg);
    this.appendLog(root, { at: now, skill: s.name, v, event: "rejected", by: one(by, 60), note: one(note, 300) || undefined });
    return { ...s, installed: this.isInstalled(root, s.name, s.current) };
  }

  /** Write the approved version where Claude Code reads project skills. */
  install(root: string, rawName: string, by: string): void {
    const s = this.get(root, rawName);
    if (s.current === null) throw new RunnerError("bad_request", "승인된 버전이 없습니다");
    const file = this.installFile(root, s.name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(this.versionFile(root, s.name, s.current), file);
    this.appendLog(root, { at: Date.now(), skill: s.name, v: s.current, event: "installed", by: one(by, 60) });
  }

  /** Personal skills of this PC's user (name + description) that can be shared with the team. */
  personal(): Array<{ name: string; description: string }> {
    const dir = personalSkillsDir();
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return [];
    }
    const out: Array<{ name: string; description: string }> = [];
    for (const n of names) {
      try {
        const fm = frontmatter(fs.readFileSync(path.join(dir, n, "SKILL.md"), "utf8"));
        if (NAME.test(n)) out.push({ name: n, description: one(fm.description, 200) });
      } catch {
        /* not a skill folder */
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Share a personal skill with the team as a proposal (someone else approves it). Only SKILL.md travels. */
  importPersonal(root: string, rawName: string, by: string): SharedSkill {
    const name = cleanName(rawName);
    let content: string;
    try {
      content = fs.readFileSync(path.join(personalSkillsDir(), name, "SKILL.md"), "utf8");
    } catch {
      throw new RunnerError("not_found", `내 스킬 ${name}이 없습니다`);
    }
    const s = this.propose(root, { name, content, note: "내 스킬에서 가져옴" }, by, "person");
    this.appendLog(root, { at: Date.now(), skill: name, v: s.versions[s.versions.length - 1].v, event: "imported", by: one(by, 60) });
    return s;
  }

  /** Copy the approved team version to this PC's personal skills (an existing different file is kept as .bak). */
  exportPersonal(root: string, rawName: string, by: string): string {
    const s = this.get(root, rawName);
    if (s.current === null) throw new RunnerError("bad_request", "승인된 버전이 없습니다");
    const file = path.join(personalSkillsDir(), s.name, "SKILL.md");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const next = fs.readFileSync(this.versionFile(root, s.name, s.current), "utf8");
    if (fs.existsSync(file) && hash(fs.readFileSync(file, "utf8")) !== hash(next)) fs.copyFileSync(file, `${file}.bak`);
    fs.writeFileSync(file, next, "utf8");
    this.appendLog(root, { at: Date.now(), skill: s.name, v: s.current, event: "exported", by: one(by, 60) });
    return file;
  }

  /** Line diff between two versions (or a version and the previous one). */
  diff(root: string, rawName: string, to: number, from?: number | null): DiffRow[] {
    const s = this.get(root, rawName);
    const prev = from ?? [...s.versions].reverse().find((x) => x.v < to)?.v ?? null;
    const a = prev ? this.content(root, s.name, prev) : "";
    return lineDiff(a, this.content(root, s.name, to));
  }

  /** Skills already in .claude/skills that the registry does not know: offered for adoption. */
  unregistered(root: string): string[] {
    const known = new Set(this.reg(root).skills.map((s) => s.name));
    try {
      return fs.readdirSync(path.join(root, INSTALL_DIR)).filter((n) => NAME.test(n) && !known.has(n) && fs.existsSync(path.join(root, INSTALL_DIR, n, "SKILL.md")));
    } catch {
      return [];
    }
  }

  adopt(root: string, rawName: string, by: string): SharedSkill {
    const name = cleanName(rawName);
    const content = fs.readFileSync(path.join(root, INSTALL_DIR, name, "SKILL.md"), "utf8");
    return this.propose(root, { name, content, note: "프로젝트에 이미 있던 스킬을 공유 목록에 올림" }, by, "person");
  }

  text(root: string): string {
    const list = this.list(root);
    if (!list.length) return "공유 스킬 없음";
    return list
      .map((s) => {
        const wait = s.versions.filter((v) => v.state === "proposed").map((v) => `v${v.v}(${v.by})`);
        return `- ${s.name}${s.current ? ` v${s.current}${s.installed ? "" : " (설치 안 됨)"}` : " (승인 전)"}: ${s.description.slice(0, 120)}${wait.length ? ` · 승인 기다림 ${wait.join(", ")}` : ""}`;
      })
      .join("\n");
  }
}

export interface DiffRow {
  t: " " | "+" | "-";
  text: string;
}

/** Plain LCS line diff (skills are short). */
export function lineDiff(a: string, b: string): DiffRow[] {
  const x = a ? a.replace(/\r\n/g, "\n").split("\n") : [];
  const y = b.replace(/\r\n/g, "\n").split("\n");
  if (x.length * y.length > 4_000_000) return [...x.map((t) => ({ t: "-" as const, text: t })), ...y.map((t) => ({ t: "+" as const, text: t }))];
  const dp: number[][] = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      out.push({ t: " ", text: x[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ t: "-", text: x[i++] });
    else out.push({ t: "+", text: y[j++] });
  }
  while (i < x.length) out.push({ t: "-", text: x[i++] });
  while (j < y.length) out.push({ t: "+", text: y[j++] });
  return out;
}
