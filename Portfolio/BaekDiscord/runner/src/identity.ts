import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { TeamMember } from "./protocol.js";
import { RunnerError } from "./errors.js";
import { blobsAt, git } from "./snapshot.js";

/**
 * 신원 확인: who asked (the account or the PC's owner) and what a piece of work really is.
 *
 * Every PC that runs DevHub has its own ed25519 signing key. The private half never leaves the PC
 * (runner/.data/identity.json); the public half is published in the repository (.devhub/keys/<id>.json)
 * so every teammate's PC can check a signature without a server.
 *
 * A change report committed through DevHub carries a stamp in the commit message
 * (`DevHub-Stamp: <payload>.<signature>`): who committed, who wrote it (a person or which AI), the
 * report, and a fingerprint of the content. Checking a commit answers four things:
 *   - was the stamp signed by a key this repository knows, and whose is it
 *   - is the content still what was signed (nobody amended it afterwards)
 *   - does git's own signature (if any) hold
 *   - are the people named on the team list
 *
 * Limit: a key file is trusted because it is in the repository. Adding a key is itself a commit the
 * team can see; the first-seen commit and its author are shown so a planted key stands out.
 */

export const KEYS_DIR = path.join(".devhub", "keys");
export const STAMP_TRAILER = "DevHub-Stamp";

export interface PublishedKey {
  keyId: string;
  /** Who runs the PC that holds the private half (git user name at the time). */
  owner: string;
  /** Free label for the PC ("집 PC"); never the host name. */
  label: string;
  publicKey: string;
  addedAt: number;
}

export interface StampPayload {
  v: 1;
  key: string;
  /** Who pressed commit: the account's person or the PC's owner. */
  by: string;
  /** Who wrote the change: a person, or an AI label. */
  author: string;
  /** "human" | "session" | "ai". */
  kind: string;
  agent: string | null;
  report: string | null;
  /** sha256 over the sorted "path<TAB>blob" lines of the changed files (records under .devhub/ left out). */
  fp: string;
  n: number;
  at: number;
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const isRecord = (p: string) => p.replace(/\\/g, "/").startsWith(".devhub/");

export function fingerprint(pairs: Array<[string, string | null]>): { fp: string; n: number } {
  const lines = pairs.filter(([p]) => !isRecord(p)).map(([p, blob]) => `${p.replace(/\\/g, "/")}\t${blob ?? "-"}`).sort();
  return { fp: crypto.createHash("sha256").update(lines.join("\n"), "utf8").digest("hex"), n: lines.length };
}

/** Fingerprint of what a snapshot holds for these paths (what will be committed). */
export function fingerprintOfSnapshot(root: string, snapshotCommit: string, paths: string[]): { fp: string; n: number } {
  const blobs = blobsAt(root, snapshotCommit, paths);
  return fingerprint(paths.map((p) => [p, blobs.get(p.replace(/\\/g, "/")) ?? null]));
}

/** Fingerprint of what a commit changed in this project folder. */
export function fingerprintOfCommit(root: string, sha: string): { fp: string; n: number } {
  const r = git(root, ["-c", "core.quotepath=false", "diff-tree", "--root", "--no-commit-id", "-r", "-z", "--relative", sha]);
  if (!r.ok) throw new RunnerError("bad_request", `커밋을 읽지 못했습니다: ${r.err.slice(0, 200)}`);
  const parts = r.out.split("\0").filter(Boolean);
  const pairs: Array<[string, string | null]> = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i].split(" ");
    const blob = meta[3];
    pairs.push([parts[i + 1], /^0+$/.test(blob) ? null : blob]);
  }
  return fingerprint(pairs);
}

export function parseStamp(message: string): { payload: StampPayload; raw: string; sig: Buffer } | null {
  const m = new RegExp(`^${STAMP_TRAILER}: ([A-Za-z0-9_-]{20,4000})\\.([A-Za-z0-9_-]{40,200})\\s*$`, "m").exec(message);
  if (!m) return null;
  try {
    const raw = Buffer.from(m[1], "base64url").toString("utf8");
    const payload = JSON.parse(raw) as StampPayload;
    if (payload?.v !== 1 || typeof payload.key !== "string" || typeof payload.fp !== "string") return null;
    return { payload, raw, sig: Buffer.from(m[2], "base64url") };
  } catch {
    return null;
  }
}

export function readKeys(root: string): PublishedKey[] {
  const out: PublishedKey[] = [];
  let names: string[] = [];
  try {
    names = fs.readdirSync(path.join(root, KEYS_DIR));
  } catch {
    return out;
  }
  for (const n of names) {
    if (!/^[0-9a-f]{16}\.json$/.test(n)) continue;
    try {
      const k = JSON.parse(fs.readFileSync(path.join(root, KEYS_DIR, n), "utf8")) as PublishedKey;
      // The file name must be the key's own id: a key cannot pose as another.
      if (k.keyId === n.slice(0, 16) && keyIdOf(k.publicKey) === k.keyId) out.push(k);
    } catch {
      /* broken key file */
    }
  }
  return out;
}

export const keyIdOf = (publicKeyB64: string) => crypto.createHash("sha256").update(Buffer.from(publicKeyB64, "base64")).digest("hex").slice(0, 16);

/** Was this text signed by a key this repository knows ("ok"), by one it does not ("unknown"), or not really signed ("bad"). */
export function checkText(root: string, text: string, keyId: string, sig: string): "ok" | "unknown" | "bad" {
  const k = readKeys(root).find((x) => x.keyId === keyId);
  if (!k) return "unknown";
  try {
    const pub = crypto.createPublicKey({ key: Buffer.from(k.publicKey, "base64"), type: "spki", format: "der" });
    return crypto.verify(null, Buffer.from(text, "utf8"), pub, Buffer.from(sig, "base64url")) ? "ok" : "bad";
  } catch {
    return "bad";
  }
}

export class IdentityStore {
  private cache: { keyId: string; publicKey: string; privateKey: crypto.KeyObject } | null = null;
  constructor(private file: string) {}

  /** This PC's key, made on first use. The private half is written owner-only and never returned. */
  private key() {
    if (this.cache) return this.cache;
    let j: { publicKey: string; privateKey: string } | null = null;
    try {
      j = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      j = null;
    }
    if (!j?.publicKey || !j.privateKey) {
      const pair = crypto.generateKeyPairSync("ed25519");
      j = { publicKey: pair.publicKey.export({ type: "spki", format: "der" }).toString("base64"), privateKey: pair.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64") };
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(j), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    }
    this.cache = { keyId: keyIdOf(j.publicKey), publicKey: j.publicKey, privateKey: crypto.createPrivateKey({ key: Buffer.from(j.privateKey, "base64"), type: "pkcs8", format: "der" }) };
    return this.cache;
  }

  keyId(): string {
    return this.key().keyId;
  }

  /** This PC's key as the repository knows it, or null when not published there yet. */
  published(root: string): PublishedKey | null {
    return readKeys(root).find((k) => k.keyId === this.keyId()) ?? null;
  }

  /** Put the public half in the repository (commit it so teammates can check this PC's stamps). */
  publish(root: string, owner: string, label = ""): PublishedKey {
    const k = this.key();
    const had = this.published(root);
    const rec: PublishedKey = { keyId: k.keyId, owner: owner.slice(0, 60), label: String(label).replace(/[\r\n]/g, " ").trim().slice(0, 40), publicKey: k.publicKey, addedAt: had?.addedAt ?? Date.now() };
    fs.mkdirSync(path.join(root, KEYS_DIR), { recursive: true });
    fs.writeFileSync(path.join(root, KEYS_DIR, `${k.keyId}.json`), `${JSON.stringify(rec, null, 2)}\n`);
    return rec;
  }

  signText(text: string): { key: string; sig: string } {
    const k = this.key();
    return { key: k.keyId, sig: b64(crypto.sign(null, Buffer.from(text, "utf8"), k.privateKey)) };
  }

  /** The trailer line for a commit of this content. */
  stamp(input: Omit<StampPayload, "v" | "key" | "at"> & { at?: number }): string {
    const k = this.key();
    const payload: StampPayload = { v: 1, key: k.keyId, by: input.by, author: input.author, kind: input.kind, agent: input.agent, report: input.report, fp: input.fp, n: input.n, at: input.at ?? Date.now() };
    const raw = JSON.stringify(payload);
    return `${STAMP_TRAILER}: ${b64(raw)}.${b64(crypto.sign(null, Buffer.from(raw, "utf8"), k.privateKey))}`;
  }
}

export type Verdict = "verified" | "altered" | "bad" | "none";
export const VERDICT_LABEL: Record<Verdict, string> = { verified: "확인됨", altered: "서명 뒤 내용이 바뀜", bad: "서명을 믿을 수 없음", none: "도장 없음" };

export interface CommitIdentity {
  sha: string;
  subject: string;
  at: number;
  gitAuthor: string;
  verdict: Verdict;
  /** From the stamp, when it could be read. */
  by: string | null;
  author: string | null;
  kind: string | null;
  report: string | null;
  key: { keyId: string; owner: string; label: string; firstSeen: { sha: string; author: string } | null } | null;
  checks: Array<{ ok: boolean | null; text: string }>;
}

const GPG: Record<string, [boolean | null, string]> = {
  G: [true, "git 서명 확인됨"],
  U: [true, "git 서명 확인됨(신뢰 단계 미정)"],
  B: [false, "git 서명이 틀림"],
  X: [null, "git 서명은 맞으나 만료된 서명"],
  Y: [null, "git 서명은 맞으나 만료된 키"],
  R: [false, "git 서명 키가 폐기됨"],
  E: [null, "git 서명을 확인할 키가 없음"],
  N: [null, "git 서명 없음"],
};

/** Which commit first added a key file, and who made it. */
function firstSeen(root: string, keyId: string): { sha: string; author: string } | null {
  const r = git(root, ["log", "--diff-filter=A", "--format=%h%x1f%an", "--", path.posix.join(".devhub", "keys", `${keyId}.json`)]);
  const last = r.ok ? r.out.trim().split("\n").filter(Boolean).pop() : null;
  if (!last) return null;
  const [sha, author] = last.split("\x1f");
  return { sha, author };
}

export function verifyCommit(root: string, rev: string, team: TeamMember[] = []): CommitIdentity {
  if (!/^[\w./~^-]{1,100}$/.test(rev) || rev.startsWith("-")) throw new RunnerError("bad_request", "커밋 이름이 올바르지 않습니다");
  const r = git(root, ["log", "-1", "--format=%H%x1f%ct%x1f%an%x1f%G?%x1f%s%x1f%B", rev, "--"]);
  if (!r.ok || !r.out.trim()) throw new RunnerError("not_found", "그 커밋이 없습니다");
  const [sha, ct, an, g, subject, ...rest] = r.out.split("\x1f");
  const message = rest.join("\x1f");
  const onTeam = (who: string) => team.some((m) => m.name.toLowerCase() === who.toLowerCase() || m.aliases.some((a) => a.toLowerCase() === who.toLowerCase()));
  const checks: CommitIdentity["checks"] = [];
  const out: CommitIdentity = { sha, subject, at: Number(ct) * 1000, gitAuthor: an, verdict: "none", by: null, author: null, kind: null, report: null, key: null, checks };
  const st = parseStamp(message);
  if (!st) {
    checks.push({ ok: null, text: "DevHub 도장이 없습니다(DevHub 밖에서 한 커밋이거나 도장 전의 커밋)" });
  } else {
    const p = st.payload;
    Object.assign(out, { by: p.by, author: p.author, kind: p.kind, report: p.report });
    const key = readKeys(root).find((k) => k.keyId === p.key);
    if (!key) {
      out.verdict = "bad";
      checks.push({ ok: false, text: `서명한 키(${p.key})가 저장소의 .devhub/keys에 없습니다` });
    } else {
      out.key = { keyId: key.keyId, owner: key.owner, label: key.label, firstSeen: firstSeen(root, key.keyId) };
      let sigOk = false;
      try {
        sigOk = crypto.verify(null, Buffer.from(st.raw, "utf8"), crypto.createPublicKey({ key: Buffer.from(key.publicKey, "base64"), type: "spki", format: "der" }), st.sig);
      } catch {
        sigOk = false;
      }
      checks.push({ ok: sigOk, text: sigOk ? `${key.owner}의 PC${key.label ? `(${key.label})` : ""} 키로 서명됨` : "서명이 키와 맞지 않습니다(도장이 고쳐졌거나 다른 키)" });
      if (!sigOk) out.verdict = "bad";
      else {
        const now = fingerprintOfCommit(root, sha);
        const same = now.fp === p.fp;
        out.verdict = same ? "verified" : "altered";
        checks.push({ ok: same, text: same ? `내용이 서명한 그대로입니다(파일 ${now.n}개)` : `서명한 내용과 다릅니다(서명 때 파일 ${p.n}개, 지금 ${now.n}개). 도장을 받은 뒤 커밋이 고쳐졌습니다` });
        if (team.length) checks.push({ ok: onTeam(key.owner), text: onTeam(key.owner) ? `키 주인 ${key.owner}은 팀 명단에 있습니다` : `키 주인 ${key.owner}이 팀 명단에 없습니다` });
        if (team.length && p.by !== key.owner) checks.push({ ok: onTeam(p.by), text: onTeam(p.by) ? `커밋한 사람 ${p.by}은 팀 명단에 있습니다(${key.owner}의 PC에 계정으로 접속)` : `커밋한 사람 ${p.by}이 팀 명단에 없습니다` });
        checks.push({ ok: null, text: p.kind === "human" ? `사람이 쓴 변경: ${p.author}` : `AI가 쓴 변경: ${p.author}${p.agent ? ` (${p.agent})` : ""}` });
      }
    }
  }
  const [gok, gtext] = GPG[g?.trim() || "N"] ?? [null, "git 서명 상태를 모름"];
  checks.push({ ok: gok, text: gtext });
  if (team.length) checks.push({ ok: onTeam(an) ? true : null, text: onTeam(an) ? `git 작성자 ${an}은 팀 명단에 있습니다` : `git 작성자 ${an}은 팀 명단에 없습니다(git 이름은 누구나 적을 수 있습니다)` });
  return out;
}

/** The last commits of this project with their verdicts (cheap checks only: no team list lines). */
export function verifyRecent(root: string, n = 30, team: TeamMember[] = []): CommitIdentity[] {
  const r = git(root, ["log", "-n", String(Math.max(1, Math.min(100, n))), "--format=%H", "--", "."]);
  if (!r.ok) return [];
  return r.out.split("\n").filter(Boolean).map((sha) => verifyCommit(root, sha, team));
}

export function identityText(c: CommitIdentity): string {
  const mark = (ok: boolean | null) => (ok === true ? "[맞음]" : ok === false ? "[문제]" : "[참고]");
  return [`${c.sha.slice(0, 10)} ${c.subject}`, `판정: ${VERDICT_LABEL[c.verdict]}`, ...c.checks.map((k) => `${mark(k.ok)} ${k.text}`)].join("\n");
}
