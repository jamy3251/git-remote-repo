import fs from "node:fs";
import path from "node:path";
import { RunnerError } from "./errors.js";
import { git as gitRun } from "./snapshot.js";

/**
 * When everyone works with their own AI, the same kind of file ends up in different places. This module reads where
 * each branch keeps things (git only, nothing is checked out), compares two branches, checks them against the agreed
 * folders, plans the move and drafts the question for a vote. It never moves a file. The one write is the managed
 * block in AGENTS.md / CLAUDE.md (docs/designs/devhub-same-picture.md section 3).
 */

const Q = ["-c", "core.quotepath=false"];
const MAX_FILES = 20_000;

function git(root: string, args: string[]): string {
  const r = gitRun(root, args);
  if (!r.ok) throw new RunnerError("bad_request", `git ${args.find((a) => !a.startsWith("-") && !a.includes("="))} 실패: ${r.err.slice(0, 300)}`);
  return r.out;
}

export const ROLES = ["screen", "component", "api", "data", "test", "util", "type", "style", "doc"] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABEL: Record<Role, string> = { screen: "화면", component: "컴포넌트", api: "API", data: "데이터", test: "시험", util: "유틸", type: "타입", style: "스타일", doc: "문서" };

const SEGMENT: Record<Role, RegExp> = {
  test: /^(__tests__|tests?|e2e|specs?|integration_test)$/i,
  doc: /^(docs?|documentation)$/i,
  style: /^(styles?|css|themes?)$/i,
  type: /^(types?|typings|interfaces)$/i,
  api: /^(apis?|routes?|routers?|controllers?|endpoints?|handlers?)$/i,
  data: /^(db|database|models?|entities|entity|repositor(y|ies)|prisma|migrations?|schemas?|stores?)$/i,
  component: /^(components?|widgets?|ui)$/i,
  util: /^(utils?|helpers?|libs?|common|shared)$/i,
  screen: /^(pages?|screens?|views?|app)$/i,
};
const CODE_ROLES: Role[] = ["type", "api", "data", "component", "util", "screen"];
const TEST_FILE = /(\.(test|spec)\.[a-z]+$)|(_test\.(dart|go|py)$)|(^test_.*\.py$)/i;
const CODE = /\.(tsx?|jsx?|mjs|cjs|vue|svelte|dart|py|go|rs|java|kt|cs|cpp|c|h|rb|php|swift|sql|prisma)$/i;
const STYLE = /\.(css|scss|sass|less)$/i;
const FEATURE_PARENT = /^(features?|modules?|domains?)$/i;
/** File names that mean something only with their folder: never "the same file elsewhere". */
const GENERIC = /^(index|main|mod|__init__|page|layout|route|loading|error|not-found|readme|types?|utils?|styles?|constants?|config|package|tsconfig|)\./i;

/** What a file is for and the folder that says so; "." is the project root. Null when the path does not tell. */
export function roleOf(file: string): { role: Role; folder: string } | null {
  const parts = file.split("/");
  const name = parts.pop()!;
  if (parts.some((p) => /^(node_modules|\.git|\.devhub|dist|build|\.next|vendor)$/.test(p))) return null;
  const here = parts.join("/") || ".";
  const upTo = (i: number) => parts.slice(0, i + 1).join("/");
  const find = (role: Role) => parts.findIndex((p) => SEGMENT[role].test(p));
  if (/\.(md|mdx|rst)$/i.test(name)) {
    const d = find("doc");
    return d >= 0 ? { role: "doc", folder: upTo(d) } : null;
  }
  if (STYLE.test(name)) {
    const s = find("style");
    return { role: "style", folder: s >= 0 ? upTo(s) : here };
  }
  if (!CODE.test(name)) return null;
  const t = find("test");
  if (t >= 0) return { role: "test", folder: upTo(t) };
  if (TEST_FILE.test(name)) return { role: "test", folder: here };
  if (/\.d\.ts$/i.test(name)) return { role: "type", folder: here };
  // The innermost folder with a meaning wins: app/api is the API, features/cart/components is components.
  for (let i = parts.length - 1; i >= 0; i--) {
    const role = CODE_ROLES.find((r) => SEGMENT[r].test(parts[i]));
    if (role) return { role, folder: upTo(i) };
  }
  return null;
}

// ---------- reading a ref ----------

/** A branch, tag or commit as a person types it, as a full commit id. Anything git could read as an option or a range is refused. */
export function resolveRef(root: string, ref: string): string {
  const r = ref.trim();
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_./@+#-]{0,199}$/u.test(r) || r.includes("..")) throw new RunnerError("bad_request", `브랜치 이름이 올바르지 않습니다: ${r.slice(0, 60)}`);
  let sha = "";
  try {
    sha = git(root, ["rev-parse", "--verify", "--quiet", `${r}^{commit}`]).trim();
  } catch {
    /* unknown ref */
  }
  if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new RunnerError("bad_request", `그런 브랜치나 커밋이 없습니다: ${r.slice(0, 60)}`);
  return sha;
}

interface Entry {
  path: string;
  blob: string;
}

/** Files under `root` at a commit, relative to it (root may sit inside a bigger repository). */
function filesAt(root: string, sha: string): Entry[] {
  const out: Entry[] = [];
  for (const line of git(root, [...Q, "ls-tree", "-r", "-z", sha]).split("\0")) {
    const m = /^\d+ blob ([0-9a-f]+)\t([\s\S]+)$/.exec(line);
    if (m) out.push({ blob: m[1], path: m[2] });
    if (out.length >= MAX_FILES) break;
  }
  return out;
}

export function listRefs(root: string): { current: string | null; refs: string[] } {
  let current: string | null = null;
  let refs: string[] = [];
  try {
    current = git(root, [...Q, "rev-parse", "--abbrev-ref", "HEAD"]).trim() || null;
    refs = git(root, [...Q, "for-each-ref", "--sort=-committerdate", "--count=60", "--format=%(refname:short)%09%(symref)", "refs/heads", "refs/remotes"])
      .split(/\r?\n/)
      .filter((l) => l && !l.split("\t")[1])
      .map((l) => l.split("\t")[0]);
  } catch {
    /* not a repository, or no commit yet */
  }
  return { current, refs };
}

// ---------- the map of one ref ----------

export interface RoleFolder {
  folder: string;
  files: number;
}
export interface StructureMap {
  ref: string;
  sha: string;
  files: number;
  roles: Array<{ role: Role; label: string; files: number; folders: RoleFolder[] }>;
  /** Grouped by feature (features/cart/components) or by kind (components/cart). */
  style: "feature" | "layer";
  libs: Record<string, string[]>;
  truncated: boolean;
}

/** Libraries doing the same job: two of them in one project is usually two AIs choosing on their own. */
export const LIB_JOBS: Record<string, string[]> = {
  "상태 관리": ["redux", "@reduxjs/toolkit", "zustand", "jotai", "recoil", "mobx", "valtio", "pinia", "vuex", "riverpod", "flutter_riverpod", "provider", "flutter_bloc"],
  "서버 데이터": ["@tanstack/react-query", "react-query", "swr", "@apollo/client", "urql"],
  "HTTP 요청": ["axios", "ky", "got", "superagent", "dio", "http", "requests", "httpx", "aiohttp"],
  "스타일": ["styled-components", "@emotion/react", "tailwindcss", "sass", "@vanilla-extract/css", "@stitches/react"],
  "화면 부품": ["@mui/material", "antd", "@chakra-ui/react", "@mantine/core", "react-bootstrap"],
  "폼": ["react-hook-form", "formik", "@tanstack/react-form"],
  "입력 검증": ["zod", "yup", "joi", "valibot", "class-validator", "ajv"],
  "날짜": ["moment", "dayjs", "date-fns", "luxon"],
  "데이터베이스": ["prisma", "@prisma/client", "drizzle-orm", "typeorm", "sequelize", "knex", "mongoose", "sqlalchemy", "peewee"],
  "서버 틀": ["express", "fastify", "koa", "hono", "@nestjs/core", "flask", "fastapi", "django"],
  "단위 시험": ["jest", "vitest", "mocha", "ava"],
  "화면 시험": ["playwright", "@playwright/test", "cypress", "puppeteer"],
  "로그인": ["next-auth", "@auth/core", "better-auth", "@clerk/nextjs", "passport", "lucia"],
};
/** Two names of one library. */
const SAME_LIB: Record<string, string> = { "@prisma/client": "prisma", "@playwright/test": "playwright", redux: "@reduxjs/toolkit", flutter_riverpod: "riverpod", "react-query": "@tanstack/react-query" };

function depsAt(root: string, files: Entry[]): string[] {
  const names = new Set<string>();
  for (const f of files.filter((x) => /(^|\/)(package\.json|pubspec\.yaml|requirements\.txt)$/.test(x.path) && !x.path.includes("node_modules/")).slice(0, 12)) {
    let text = "";
    try {
      text = git(root, ["cat-file", "blob", f.blob]);
    } catch {
      continue;
    }
    if (f.path.endsWith("package.json")) {
      try {
        const j = JSON.parse(text.replace(/^﻿/, "")) as Record<string, Record<string, string> | undefined>;
        for (const k of ["dependencies", "devDependencies"]) for (const n of Object.keys(j[k] ?? {})) names.add(n);
      } catch {
        /* a broken manifest has no libraries to compare */
      }
    } else if (f.path.endsWith("pubspec.yaml")) {
      for (const m of text.matchAll(/^ {2}([a-z0-9_]+):/gm)) names.add(m[1]);
    } else {
      for (const m of text.matchAll(/^([A-Za-z0-9_.-]+)/gm)) names.add(m[1].toLowerCase());
    }
  }
  return [...names];
}

function libJobs(deps: string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [job, libs] of Object.entries(LIB_JOBS)) {
    const used = [...new Set(deps.filter((d) => libs.includes(d)).map((d) => SAME_LIB[d] ?? d))].sort();
    if (used.length) out[job] = used;
  }
  return out;
}

interface Read {
  map: StructureMap;
  entries: Entry[];
  roleByPath: Map<string, { role: Role; folder: string }>;
}

function read(root: string, ref: string): Read {
  const sha = resolveRef(root, ref);
  const entries = filesAt(root, sha);
  const roleByPath = new Map<string, { role: Role; folder: string }>();
  const count = new Map<Role, Map<string, number>>();
  let feature = 0;
  let layer = 0;
  for (const e of entries) {
    const r = roleOf(e.path);
    if (!r) continue;
    roleByPath.set(e.path, r);
    const m = count.get(r.role) ?? new Map<string, number>();
    m.set(r.folder, (m.get(r.folder) ?? 0) + 1);
    count.set(r.role, m);
    if (r.role === "component" || r.role === "api" || r.role === "util") {
      if (r.folder.split("/").slice(0, -1).some((p) => FEATURE_PARENT.test(p))) feature += 1;
      else layer += 1;
    }
  }
  const roles = ROLES.filter((r) => count.has(r)).map((role) => {
    const folders = [...count.get(role)!].map(([folder, files]) => ({ folder, files })).sort((a, b) => b.files - a.files || a.folder.localeCompare(b.folder));
    return { role, label: ROLE_LABEL[role], files: folders.reduce((n, f) => n + f.files, 0), folders };
  });
  return { map: { ref, sha, files: entries.length, roles, style: feature > layer ? "feature" : "layer", libs: libJobs(depsAt(root, entries)), truncated: entries.length >= MAX_FILES }, entries, roleByPath };
}

export const structureOf = (root: string, ref = "HEAD"): StructureMap => read(root, ref).map;

// ---------- the agreed folders ----------

export interface Violation {
  role: Role;
  label: string;
  promised: string;
  folder: string;
  files: number;
}

const cleanFolder = (f: string) => f.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "") || ".";

/** The agreement's keys as a person writes them ("컴포넌트", "component") → role. Unknown keys are not judged. */
export function promisesOf(promise: Record<string, string>): Array<{ role: Role; folder: string }> {
  const out: Array<{ role: Role; folder: string }> = [];
  for (const [k, v] of Object.entries(promise)) {
    const key = k.trim().toLowerCase();
    const role = ROLES.find((r) => r === key || ROLE_LABEL[r].toLowerCase() === key || `${r}s` === key);
    if (role && typeof v === "string" && v.trim()) out.push({ role, folder: cleanFolder(v) });
  }
  return out;
}

/** Inside the agreed folder; `*` in the agreement stands for one folder name. */
export function inFolder(folder: string, promised: string): boolean {
  if (promised === ".") return true;
  const p = promised.split("/");
  const f = folder.split("/");
  return f.length >= p.length && p.every((seg, i) => seg === "*" || seg === f[i]);
}

export function violations(map: StructureMap, promise: Record<string, string>): Violation[] {
  const out: Violation[] = [];
  const all = promisesOf(promise);
  for (const r of map.roles) {
    const mine = all.filter((p) => p.role === r.role);
    if (!mine.length) continue;
    for (const f of r.folders) if (!mine.some((p) => inFolder(f.folder, p.folder))) out.push({ role: r.role, label: r.label, promised: mine.map((p) => p.folder).join(", "), folder: f.folder, files: f.files });
  }
  return out;
}

// ---------- comparing two refs ----------

export type NameStyle = "kebab" | "camel" | "Pascal" | "snake";
export const NAME_LABEL: Record<NameStyle, string> = { kebab: "kebab-case", camel: "camelCase", Pascal: "PascalCase", snake: "snake_case" };

/** Null for one lowercase word: it fits every style except Pascal. */
export function nameStyle(file: string): NameStyle | null {
  const base = file.split("/").pop()!.replace(/\..*$/, "");
  if (/^[a-z0-9]+(-[a-z0-9]+)+$/.test(base)) return "kebab";
  if (/^[a-z0-9]+(_[a-z0-9]+)+$/.test(base)) return "snake";
  if (/^[A-Z][A-Za-z0-9]*$/.test(base) && /[a-z]/.test(base)) return "Pascal";
  if (/^[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*$/.test(base)) return "camel";
  return null;
}

export interface AgendaDraft {
  title: string;
  why: string;
  options: Array<{ label: string; pros: string[]; cons: string[] }>;
  /** Index into options; null when the facts do not favour one. */
  recommended: number | null;
}

export interface Comparison {
  a: StructureMap;
  b: StructureMap;
  /** Same role kept in different folders. */
  folders: Array<{ role: Role; label: string; onlyA: RoleFolder[]; onlyB: RoleFolder[]; mainA: string; mainB: string }>;
  /** One file name at two places. */
  moved: Array<{ name: string; a: string; b: string; same: boolean }>;
  names: Array<{ role: Role; label: string; a: NameStyle; b: NameStyle }>;
  libs: Array<{ job: string; a: string[]; b: string[] }>;
  groupingDiffers: boolean;
  drafts: AgendaDraft[];
  text: string;
}

function majority(files: string[]): NameStyle | null {
  const n = new Map<NameStyle, number>();
  for (const f of files) {
    const s = nameStyle(f);
    if (s) n.set(s, (n.get(s) ?? 0) + 1);
  }
  const top = [...n].sort((x, y) => y[1] - x[1]);
  const total = top.reduce((t, [, c]) => t + c, 0);
  // One file or an even mix is not a habit.
  return top.length && top[0][1] >= 2 && top[0][1] / total > 0.6 ? top[0][0] : null;
}

/** Files whose name can be matched with the other branch, whatever the writing style. */
function byName(list: Entry[]): Map<string, Entry[]> {
  const m = new Map<string, Entry[]>();
  for (const e of list) {
    const n = e.path.split("/").pop()!;
    if (GENERIC.test(n) || (!CODE.test(n) && !STYLE.test(n))) continue;
    const key = n.toLowerCase().replace(/[-_]/g, "");
    m.set(key, [...(m.get(key) ?? []), e]);
  }
  return m;
}

export function compareRefs(root: string, refA: string, refB: string): Comparison {
  const A = read(root, refA);
  const B = read(root, refB);
  const inA = new Set(A.entries.map((e) => e.path));
  const inB = new Set(B.entries.map((e) => e.path));
  const ownA = A.entries.filter((e) => !inB.has(e.path));
  const ownB = B.entries.filter((e) => !inA.has(e.path));

  const folders: Comparison["folders"] = [];
  const names: Comparison["names"] = [];
  const habit = (own: Entry[], r: Read, role: Role) => majority(own.filter((e) => r.roleByPath.get(e.path)?.role === role).map((e) => e.path));
  for (const role of ROLES) {
    const a = A.map.roles.find((r) => r.role === role);
    const b = B.map.roles.find((r) => r.role === role);
    if (!a || !b) continue;
    const onlyA = a.folders.filter((f) => !b.folders.some((g) => g.folder === f.folder));
    const onlyB = b.folders.filter((f) => !a.folders.some((g) => g.folder === f.folder));
    const mainA = a.folders[0].folder;
    const mainB = b.folders[0].folder;
    // One side adding a folder is growth; both going their own way, or a different main folder, is a split.
    if ((onlyA.length && onlyB.length) || (mainA !== mainB && (onlyA.length || onlyB.length))) folders.push({ role, label: ROLE_LABEL[role], onlyA, onlyB, mainA, mainB });
    const sa = habit(ownA, A, role);
    const sb = habit(ownB, B, role);
    if (sa && sb && sa !== sb) names.push({ role, label: ROLE_LABEL[role], a: sa, b: sb });
  }

  const nb = byName(ownB);
  const moved: Comparison["moved"] = [];
  for (const [key, ea] of byName(ownA)) {
    const eb = nb.get(key);
    // Several files of one name cannot be paired with certainty.
    if (ea.length === 1 && eb?.length === 1) moved.push({ name: ea[0].path.split("/").pop()!, a: ea[0].path, b: eb[0].path, same: ea[0].blob === eb[0].blob });
  }

  const libs: Comparison["libs"] = [];
  for (const job of Object.keys(LIB_JOBS)) {
    const a = A.map.libs[job] ?? [];
    const b = B.map.libs[job] ?? [];
    if (a.length && b.length && a.join() !== b.join()) libs.push({ job, a, b });
  }

  const c: Comparison = { a: A.map, b: B.map, folders, moved: moved.slice(0, 100), names, libs, groupingDiffers: A.map.style !== B.map.style, drafts: [], text: "" };
  c.drafts = draftsOf(c);
  c.text = comparisonText(c);
  return c;
}

/** Each split as a question with options: facts only, the choice is the team's. */
export function draftsOf(c: Comparison): AgendaDraft[] {
  const out: AgendaDraft[] = [];
  const total = (l: RoleFolder[]) => l.reduce((n, x) => n + x.files, 0);
  for (const f of c.folders) {
    const fa = f.onlyA[0]?.folder ?? f.mainA;
    const fb = f.onlyB[0]?.folder ?? f.mainB;
    const na = total(f.onlyA);
    const nb = total(f.onlyB);
    out.push({
      title: `${f.label} 폴더를 어디로 맞출까`,
      why: `${f.label} 파일의 자리가 다릅니다. ${c.a.ref}: ${fa}, ${c.b.ref}: ${fb}. 이대로 합치면 같은 역할의 폴더가 둘이 됩니다.`,
      options: [
        { label: `${fa} 폴더로 맞추기`, pros: [`${c.a.ref} 쪽은 그대로 둡니다`], cons: [`${c.b.ref} 쪽 파일 ${nb}개를 옮깁니다`] },
        { label: `${fb} 폴더로 맞추기`, pros: [`${c.b.ref} 쪽은 그대로 둡니다`], cons: [`${c.a.ref} 쪽 파일 ${na}개를 옮깁니다`] },
        { label: "둘 다 두고 쓰임을 나누기", pros: ["옮기는 일이 없습니다"], cons: ["어떤 파일을 어디에 둘지 폴더 약속에 따로 적어야 합니다"] },
      ],
      // Fewer files to move.
      recommended: na === nb ? null : nb < na ? 0 : 1,
    });
  }
  for (const l of c.libs) {
    const all = [...new Set([...l.a, ...l.b])];
    const both = all.filter((x) => l.a.includes(x) && l.b.includes(x));
    out.push({
      title: `${l.job} 라이브러리를 무엇으로 통일할까`,
      why: `같은 일을 하는 라이브러리가 다릅니다. ${c.a.ref}: ${l.a.join(", ")}, ${c.b.ref}: ${l.b.join(", ")}.`,
      options: all.map((x) => {
        const shared = both.includes(x);
        const [has, not] = l.a.includes(x) ? [c.a.ref, c.b.ref] : [c.b.ref, c.a.ref];
        return { label: x, pros: [shared ? "두 브랜치가 이미 씁니다" : `${has} 쪽이 이미 씁니다`], cons: shared ? [] : [`${not} 쪽 코드를 바꿔야 합니다`] };
      }),
      recommended: both.length === 1 ? all.indexOf(both[0]) : null,
    });
  }
  for (const n of c.names) {
    out.push({
      title: `${n.label} 파일 이름을 어떻게 쓸까`,
      why: `새로 만든 ${n.label} 파일의 이름 방식이 다릅니다. ${c.a.ref}: ${NAME_LABEL[n.a]}, ${c.b.ref}: ${NAME_LABEL[n.b]}.`,
      options: [
        { label: NAME_LABEL[n.a], pros: [`${c.a.ref} 쪽과 같습니다`], cons: [`${c.b.ref} 쪽 새 파일의 이름을 바꿉니다`] },
        { label: NAME_LABEL[n.b], pros: [`${c.b.ref} 쪽과 같습니다`], cons: [`${c.a.ref} 쪽 새 파일의 이름을 바꿉니다`] },
      ],
      recommended: null,
    });
  }
  if (c.groupingDiffers) {
    const label = (s: StructureMap["style"]) => (s === "feature" ? "기능별" : "종류별");
    out.push({
      title: "폴더를 기능별로 묶을까 종류별로 묶을까",
      why: `폴더를 묶는 방식이 다릅니다. ${c.a.ref}: ${label(c.a.style)}, ${c.b.ref}: ${label(c.b.style)}.`,
      options: [
        { label: "기능별로 묶기", pros: ["사람마다 기능 하나를 맡으면 고치는 폴더가 덜 겹칩니다"], cons: ["여러 기능이 같이 쓰는 파일의 자리를 따로 정해야 합니다"] },
        { label: "종류별로 묶기", pros: ["작은 프로젝트에서 찾기 쉽습니다"], cons: ["여럿이 같은 폴더를 동시에 고치게 됩니다"] },
      ],
      recommended: null,
    });
  }
  return out;
}

export function comparisonText(c: Comparison): string {
  const L: string[] = [];
  const list = (l: RoleFolder[], main: string) => l.map((x) => `${x.folder}(${x.files})`).join(", ") || main;
  for (const f of c.folders) L.push(`- ${f.label}: ${list(f.onlyA, f.mainA)} / ${list(f.onlyB, f.mainB)}`);
  for (const m of c.moved.slice(0, 20)) L.push(`- 같은 이름 다른 자리: ${m.a} / ${m.b}${m.same ? " (내용 같음)" : ""}`);
  for (const n of c.names) L.push(`- ${n.label} 파일 이름: ${NAME_LABEL[n.a]} / ${NAME_LABEL[n.b]}`);
  for (const l of c.libs) L.push(`- ${l.job}: ${l.a.join(", ")} / ${l.b.join(", ")}`);
  if (c.groupingDiffers) L.push("- 폴더 묶는 방식이 다릅니다(기능별 / 종류별)");
  return [`구조 비교: ${c.a.ref} / ${c.b.ref}`, ...(L.length ? L : ["갈린 곳이 없습니다."])].join("\n");
}

// ---------- planning the move ----------

export interface MovePlan {
  ref: string;
  moves: Array<{ from: string; to: string }>;
  commands: string[];
  /** Two files would land on one path: a person decides. */
  collisions: Array<{ from: string; to: string }>;
  /** Files that keep an old folder alive, so git will not see it as renamed. */
  leftovers: Array<{ folder: string; ref: string; files: string[] }>;
  warnings: string[];
}

const safeArg = (p: string) => !/["$`\\\r\n\0]/.test(p) && !p.startsWith("-");
const q = (p: string) => `"${p}"`;

/**
 * Moves every file of a role into its agreed folder, as commands for a person to run. `others` are branches that still
 * work in the old layout: their new files in an old folder would be left behind by the merge.
 */
export function planMoves(root: string, o: { ref?: string; target: Record<string, string>; others?: string[] }): MovePlan {
  const ref = o.ref?.trim() || "HEAD";
  const R = read(root, ref);
  const have = new Set(R.entries.map((e) => e.path));
  const plan: MovePlan = { ref, moves: [], commands: [], collisions: [], leftovers: [], warnings: [] };
  const promises = promisesOf(o.target);
  if (!promises.length) throw new RunnerError("bad_request", "옮길 역할과 폴더가 없습니다. 예: 컴포넌트 → web/components");
  const old = new Set<string>();
  const taken = new Set(have);
  for (const role of new Set(promises.map((p) => p.role))) {
    const mine = promises.filter((p) => p.role === role).map((p) => p.folder);
    const to = mine[0];
    if (to.startsWith("/") || /^[A-Za-z]:/.test(to) || to.split("/").includes("..")) throw new RunnerError("bad_request", `프로젝트 안의 폴더여야 합니다: ${to}`);
    const entries = [...R.roleByPath].filter(([, r]) => r.role === role && !mine.some((m) => inFolder(r.folder, m)));
    if (!entries.length) continue;
    if (to.includes("*")) {
      plan.warnings.push(`${ROLE_LABEL[role]}: 약속에 *가 있어 어느 폴더로 옮길지 정할 수 없습니다. 파일 ${entries.length}개는 직접 정하세요`);
      continue;
    }
    for (const [from, r] of entries) {
      const rest = r.folder === "." ? from : from.slice(r.folder.length + 1);
      const dest = to === "." ? rest : `${to}/${rest}`;
      if (taken.has(dest)) {
        plan.collisions.push({ from, to: dest });
        old.add(r.folder);
        continue;
      }
      if (!safeArg(from) || !safeArg(dest)) {
        plan.warnings.push(`이름에 특수 문자가 있어 명령으로 적지 않았습니다: ${from}`);
        continue;
      }
      taken.add(dest);
      plan.moves.push({ from, to: dest });
      old.add(r.folder);
    }
  }
  old.delete(".");
  const gone = new Set(plan.moves.map((m) => m.from));
  const otherFiles = (o.others ?? []).map((other) => ({ other, files: filesAt(root, resolveRef(root, other)).map((e) => e.path) }));
  for (const folder of old) {
    const stay = R.entries.filter((e) => e.path.startsWith(`${folder}/`) && !gone.has(e.path)).map((e) => e.path);
    if (stay.length) plan.leftovers.push({ folder, ref, files: stay.slice(0, 50) });
    for (const { other, files } of otherFiles) {
      const extra = files.filter((p) => p.startsWith(`${folder}/`) && !have.has(p));
      if (extra.length) plan.leftovers.push({ folder, ref: other, files: extra.slice(0, 50) });
    }
  }
  const dirs = [...new Set(plan.moves.map((m) => path.posix.dirname(m.to)))].filter((d) => d !== ".").sort();
  plan.commands = [...dirs.map((d) => `mkdir -p ${q(d)}`), ...plan.moves.map((m) => `git mv ${q(m.from)} ${q(m.to)}`)];
  if (plan.moves.length) {
    plan.commands.push('git commit -m "refactor: 폴더 약속에 맞춰 옮기기 (내용 변경 없음)"');
    plan.warnings.push("import 경로는 이 계획이 고치지 않습니다. 옮긴 커밋 다음에 따로 고치고 시험을 돌리세요");
  }
  if (plan.leftovers.length) plan.warnings.push("옛 폴더에 파일이 남으면 git이 폴더 이름 바꿈으로 보지 않아, 다른 브랜치의 새 파일이 옛 자리에 들어옵니다. 합친 뒤 그 파일을 따로 옮기세요");
  try {
    if (git(root, [...Q, "status", "--porcelain", "--untracked-files=no", "--", "."]).trim()) plan.warnings.push("커밋하지 않은 변경이 있습니다. 옮기기 전에 먼저 커밋하세요");
  } catch {
    /* status unavailable: the plan itself still holds */
  }
  return plan;
}

// ---------- one guide for every AI ----------

export const GUIDE_START = "<!-- devhub:charter:start -->";
export const GUIDE_END = "<!-- devhub:charter:end -->";
export const GUIDE_FILES = ["AGENTS.md", "CLAUDE.md", "GEMINI.md", ".github/copilot-instructions.md"];

export interface GuideResult {
  file: string;
  /** "included": the file already imports AGENTS.md, so a second copy would only drift. */
  action: "create" | "update" | "same" | "included" | "blocked";
  note: string | null;
  text: string | null;
}

/** Writes the managed block; everything outside the two markers stays as it is. */
export function syncGuideFiles(root: string, block: string, files: string[] = ["AGENTS.md", "CLAUDE.md"], o: { preview?: boolean } = {}): GuideResult[] {
  const body = block.replace(/\r\n/g, "\n").split(GUIDE_START).join("").split(GUIDE_END).join("").trim();
  if (!body) throw new RunnerError("bad_request", "넣을 내용이 없습니다. 기획 기준을 먼저 적으세요");
  const real = fs.realpathSync(root);
  const wanted = [...new Set(files)];
  const bad = wanted.find((f) => !GUIDE_FILES.includes(f));
  if (bad !== undefined) throw new RunnerError("bad_request", `안내 파일이 아닙니다: ${bad.slice(0, 60)}`);
  return wanted.map((file): GuideResult => {
    const full = path.join(real, file);
    let prev: string | null = null;
    try {
      // A link (also a linked .github folder) could lead out of the project.
      if (fs.realpathSync(full).toLowerCase() !== full.toLowerCase()) return { file, action: "blocked", note: "다른 파일로 이어진 링크라 건드리지 않았습니다", text: null };
      prev = fs.readFileSync(full, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return { file, action: "blocked", note: "읽을 수 없습니다", text: null };
    }
    if (prev !== null && file !== "AGENTS.md" && wanted.includes("AGENTS.md") && !prev.includes(GUIDE_START) && /^\s*@(\.\/)?AGENTS\.md\s*$/m.test(prev)) return { file, action: "included", note: "이미 AGENTS.md를 불러옵니다", text: null };
    const eol = prev?.includes("\r\n") ? "\r\n" : "\n";
    const managed = [GUIDE_START, ...body.split("\n"), GUIDE_END].join(eol);
    let next: string;
    if (prev === null) next = `${managed}\n`;
    else {
      const starts = prev.split(GUIDE_START).length - 1;
      const ends = prev.split(GUIDE_END).length - 1;
      const s = prev.indexOf(GUIDE_START);
      const e = prev.indexOf(GUIDE_END);
      if (starts !== ends || starts > 1 || (starts === 1 && e < s)) return { file, action: "blocked", note: "관리 구역 표시가 깨져 있습니다. 시작·끝 표시를 한 쌍으로 고친 뒤 다시 하세요", text: null };
      if (starts === 1) next = prev.slice(0, s) + managed + prev.slice(e + GUIDE_END.length);
      else next = `${prev}${prev === "" || prev.endsWith("\n") ? "" : eol}${prev.trim() ? eol : ""}${managed}${eol}`;
    }
    const action = prev === null ? "create" : next === prev ? "same" : "update";
    if (!o.preview && action !== "same") {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      const tmp = `${full}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, next);
      fs.renameSync(tmp, full);
    }
    return { file, action, note: null, text: next };
  });
}

// ---------- routes ----------

export interface StructureDeps {
  /** A folder from the request → an allowed project root (throws when it is outside). */
  root(cwd: string | null | undefined): string;
  /** 폴더 약속 of the charter: role → folder. Empty when none is agreed. */
  promise(root: string): Record<string, string>;
  /** The charter as the text every AI should read. Empty when there is none. */
  guideBlock(root: string): string;
  log?(text: string): void;
}

export async function structureRoutes(d: StructureDeps, method: string, route: string, url: URL, readJson: () => Promise<unknown>, by: string): Promise<{ status: number; body: unknown } | null> {
  if (route !== "/structure" && !route.startsWith("/structure/")) return null;
  const p = url.searchParams;
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined);
  if (route === "/structure" && method === "GET") {
    const root = d.root(p.get("cwd"));
    const map = structureOf(root, p.get("ref") || "HEAD");
    const promise = d.promise(root);
    return { status: 200, body: { ...listRefs(root), map, promise, violations: violations(map, promise) } };
  }
  if (route === "/structure/compare" && method === "GET") {
    const a = p.get("a");
    const b = p.get("b");
    if (!a || !b) throw new RunnerError("bad_request", "비교할 브랜치 둘을 고르세요");
    return { status: 200, body: { compare: compareRefs(d.root(p.get("cwd")), a, b) } };
  }
  if (route === "/structure/plan" && method === "POST") {
    const body = (await readJson()) as { root?: string; ref?: unknown; target?: unknown; others?: unknown };
    const root = d.root(body.root);
    const target = body.target && typeof body.target === "object" && !Array.isArray(body.target) ? (body.target as Record<string, string>) : d.promise(root);
    return { status: 200, body: { plan: planMoves(root, { ref: typeof body.ref === "string" ? body.ref : undefined, target, others: strings(body.others)?.slice(0, 10) }) } };
  }
  if (route === "/structure/guide" && method === "GET") {
    const root = d.root(p.get("cwd"));
    return { status: 200, body: { files: syncGuideFiles(root, d.guideBlock(root), p.get("files")?.split(",").filter(Boolean), { preview: true }) } };
  }
  if (route === "/structure/guide" && method === "POST") {
    const body = (await readJson()) as { root?: string; files?: unknown };
    const root = d.root(body.root);
    const files = syncGuideFiles(root, d.guideBlock(root), strings(body.files));
    d.log?.(`공통 안내 파일 맞춤(${path.basename(root)}, ${by}): ${files.map((f) => `${f.file} ${f.action}`).join(", ")}`);
    return { status: 200, body: { files } };
  }
  return null;
}
