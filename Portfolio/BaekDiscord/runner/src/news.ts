import fs from "node:fs";
import path from "node:path";

/**
 * 오늘 볼 소식: tech news picked for this user's actual projects.
 *
 * Privacy: the profile (dependencies, frameworks, keywords) is built and used only on this PC.
 * What leaves it: requests to generic public feeds (Hacker News, GeekNews) and lookups by public
 * package name (npm registry, GitHub release feeds of those packages, OSV advisories). Never a project
 * name, path, file content, git name or e-mail.
 */

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export type Ecosystem = "npm" | "PyPI" | "Pub" | "crates.io" | "Go";

export interface Dep {
  name: string;
  ecosystem: Ecosystem;
  /** The version the projects ask for, as written (^1.2.3); null when none is given. */
  version: string | null;
  /** How many of the user's projects use it. */
  projects: number;
}

export interface NewsProfile {
  deps: Dep[];
  /** Display names of well-known frameworks found among the deps (React, Next.js, FastAPI…). */
  frameworks: string[];
  languages: string[];
  keywords: string[];
  mute: string[];
}

export type NewsSource = "hn" | "geeknews" | "release";

export interface NewsItem {
  id: string;
  source: NewsSource;
  title: string;
  url: string;
  at: number;
  points?: number;
  comments?: number;
  /** For a release: the package, its version and whether it is a new major for the user's projects. */
  dep?: string;
  version?: string;
  major?: boolean;
}

export interface NewsAdvisory {
  id: string;
  dep: string;
  ecosystem: Ecosystem;
  version: string;
  summary: string;
  url: string;
  severity: string | null;
  projects: number;
}

export interface PickedNews extends NewsItem {
  score: number;
  /** Why it was picked, in Korean: "쓰는 라이브러리 react의 새 판", "관심어 'rust'". */
  why: string;
  /** Picked because many people read it, not because it matches the user. */
  general: boolean;
}

export interface NewsSourceState {
  name: string;
  ok: boolean;
  count: number;
  error: string | null;
}

export interface NewsDigest {
  at: number;
  items: PickedNews[];
  advisories: NewsAdvisory[];
  sources: NewsSourceState[];
}

export interface NewsSettings {
  keywords: string[];
  mute: string[];
  sources: { hn: boolean; geeknews: boolean; releases: boolean; advisories: boolean };
}

export const DEFAULT_SETTINGS: NewsSettings = { keywords: [], mute: [], sources: { hn: true, geeknews: true, releases: true, advisories: true } };

const TIMEOUT = 10_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const UA = "DevHub-news/1.0";
export const HN_URL = "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=50";
export const GEEKNEWS_URL = "https://news.hada.io/rss/news";
const MAX_RELEASE_DEPS = 12;
const MAX_VULN_DETAILS = 6;
const PERSONAL = 15;
const GENERAL = 5;

// ---------------------------------------------------------------- profile (local only)

const SKIP = new Set(["node_modules", "dist", "build", "out", "coverage", "target", "vendor", "venv", ".venv", "__pycache__", "bin", "obj"]);

/** Well-known frameworks: package name → display name and the words a headline uses for it. */
const FRAMEWORKS: Record<string, { label: string; words: string[] }> = {
  react: { label: "React", words: ["react"] },
  next: { label: "Next.js", words: ["next.js", "nextjs"] },
  vue: { label: "Vue", words: ["vue", "vue.js", "vuejs"] },
  nuxt: { label: "Nuxt", words: ["nuxt"] },
  svelte: { label: "Svelte", words: ["svelte", "sveltekit"] },
  "@angular/core": { label: "Angular", words: ["angular"] },
  express: { label: "Express", words: ["express.js", "expressjs"] },
  fastify: { label: "Fastify", words: ["fastify"] },
  "@nestjs/core": { label: "NestJS", words: ["nestjs"] },
  electron: { label: "Electron", words: ["electron"] },
  three: { label: "Three.js", words: ["three.js", "threejs"] },
  vite: { label: "Vite", words: ["vite"] },
  vitest: { label: "Vitest", words: ["vitest"] },
  tailwindcss: { label: "Tailwind CSS", words: ["tailwind", "tailwindcss"] },
  prisma: { label: "Prisma", words: ["prisma"] },
  typescript: { label: "TypeScript", words: ["typescript"] },
  "@anthropic-ai/sdk": { label: "Claude API", words: ["anthropic", "claude"] },
  openai: { label: "OpenAI API", words: ["openai"] },
  django: { label: "Django", words: ["django"] },
  flask: { label: "Flask", words: ["flask"] },
  fastapi: { label: "FastAPI", words: ["fastapi"] },
  torch: { label: "PyTorch", words: ["pytorch"] },
  tensorflow: { label: "TensorFlow", words: ["tensorflow"] },
  langchain: { label: "LangChain", words: ["langchain"] },
  anthropic: { label: "Claude API", words: ["anthropic", "claude"] },
  flutter: { label: "Flutter", words: ["flutter"] },
  tokio: { label: "Tokio", words: ["tokio"] },
  axum: { label: "Axum", words: ["axum"] },
  "actix-web": { label: "Actix", words: ["actix"] },
  "github.com/gin-gonic/gin": { label: "Gin", words: ["gin-gonic"] },
};

/** Package names that are ordinary words: a headline using them is not about the package. */
const COMMON = new Set(["next", "express", "three", "sharp", "chalk", "commander", "glob", "debug", "ms", "ws", "cors", "dotenv", "yaml", "http", "request", "test", "core", "cli", "app", "ui", "utils", "types", "tsx", "sdk", "api", "open", "path", "url", "fs", "net", "string", "time", "date", "color", "colors", "log", "uuid", "zod", "react-dom", "eslint", "prettier", "jest", "mocha", "lodash", "axios", "click", "requests", "pytest", "numpy", "pandas", "rich", "typer", "httpx", "attrs", "six", "serde", "rand", "log", "clap", "anyhow", "regex", "bytes", "image", "csv", "json", "go", "meta", "flutter_test", "cupertino_icons", "sdk", "web", "server", "client", "router", "query", "state", "store", "form", "forms", "table", "chart", "charts", "icons", "motion", "fetch", "redis", "pg", "mysql", "sqlite3", "mongodb", "stripe"]);

/** Concrete version from a range as written: "^1.2.3" → "1.2.3", ">=2.0,<3" → "2.0", "*" → null. */
export function concreteVersion(v: string | null | undefined): string | null {
  if (!v) return null;
  const m = /(\d+(?:\.\d+){0,3}(?:[-+][0-9A-Za-z.-]+)?)/.exec(v.replace(/^v/i, ""));
  return m ? m[1] : null;
}

export function majorOf(v: string | null | undefined): number | null {
  const c = concreteVersion(v);
  if (!c) return null;
  const n = Number(c.split(".")[0]);
  return Number.isFinite(n) ? n : null;
}

/** "name[extra]>=1.0; python_version<'3.8'" → { name, version }. */
function pyRequirement(line: string): { name: string; version: string | null } | null {
  const l = line.replace(/#.*/, "").split(";")[0].trim();
  if (!l || l.startsWith("-") || l.includes("://")) return null;
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(.*)$/.exec(l);
  if (!m) return null;
  return { name: m[1].toLowerCase().replace(/_/g, "-"), version: m[2].trim() || null };
}

type Found = Array<{ name: string; ecosystem: Ecosystem; version: string | null }>;

/** Versions that point at a folder, a workspace or a repository: the package is not from the public registry, so its name stays here. */
const LOCAL_SPEC = /^(file|link|workspace|portal|patch|git|git\+\w+|github|gitlab|bitbucket|https?|ssh):|^[\w.-]+\/[\w.-]+(#.*)?$/;

/** The package's own name in a package.json (a project of this PC: never looked up outside). */
export function ownPackageName(text: string): string | null {
  try {
    const n = (JSON.parse(text) as { name?: unknown }).name;
    return typeof n === "string" && n ? n : null;
  } catch {
    return null;
  }
}

export function parsePackageJson(text: string): Found {
  try {
    const j = JSON.parse(text) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    return Object.entries({ ...(j.devDependencies ?? {}), ...(j.dependencies ?? {}) }).filter(([, version]) => typeof version !== "string" || !LOCAL_SPEC.test(version)).map(([name, version]) => ({ name, ecosystem: "npm" as const, version: typeof version === "string" ? version : null }));
  } catch {
    return [];
  }
}

export function parseRequirements(text: string): Found {
  const out: Found = [];
  for (const line of text.split(/\r?\n/)) {
    const r = pyRequirement(line);
    if (r) out.push({ ...r, ecosystem: "PyPI" });
  }
  return out;
}

/** Lines of one TOML table ([name]) up to the next table. */
function tomlTable(text: string, name: string): string[] {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === `[${name}]`);
  if (start < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\s*\[/.test(l)) break;
    out.push(l);
  }
  return out;
}

export function parsePyproject(text: string): Found {
  const out: Found = [];
  const project = tomlTable(text, "project").join("\n");
  // The array may hold "pkg[extra]": find its end outside quotes.
  const start = /dependencies\s*=\s*\[/.exec(project);
  let body = "";
  if (start) {
    let q: string | null = null;
    for (let i = start.index + start[0].length; i < project.length; i++) {
      const ch = project[i];
      if (q) q = ch === q ? null : q;
      else if (ch === '"' || ch === "'") q = ch;
      else if (ch === "]") break;
      body += ch;
    }
  }
  if (body) for (const m of body.matchAll(/["']([^"']+)["']/g)) {
    const r = pyRequirement(m[1]);
    if (r) out.push({ ...r, ecosystem: "PyPI" });
  }
  for (const l of tomlTable(text, "tool.poetry.dependencies")) {
    const m = /^\s*([A-Za-z0-9._-]+)\s*=\s*(?:"([^"]*)"|\{[^}]*version\s*=\s*"([^"]*)")/.exec(l);
    if (m && m[1].toLowerCase() !== "python") out.push({ name: m[1].toLowerCase(), ecosystem: "PyPI", version: m[2] ?? m[3] ?? null });
  }
  return out;
}

export function parsePubspec(text: string): Found {
  const out: Found = [];
  let inDeps = false;
  for (const l of text.split(/\r?\n/)) {
    if (/^(dependencies|dev_dependencies):\s*$/.test(l)) {
      inDeps = true;
      continue;
    }
    if (/^\S/.test(l)) inDeps = false;
    if (!inDeps) continue;
    const m = /^ {2}([A-Za-z0-9_]+):\s*(.*)$/.exec(l);
    if (m) out.push({ name: m[1], ecosystem: "Pub", version: m[2].trim().replace(/^["']|["']$/g, "") || null });
  }
  return out;
}

export function parseCargo(text: string): Found {
  const out: Found = [];
  for (const table of ["dependencies", "dev-dependencies"]) for (const l of tomlTable(text, table)) {
    const m = /^\s*([A-Za-z0-9_-]+)\s*=\s*(?:"([^"]*)"|\{[^}]*?version\s*=\s*"([^"]*)"[^}]*\}|\{[^}]*\})/.exec(l);
    if (m) out.push({ name: m[1], ecosystem: "crates.io", version: m[2] ?? m[3] ?? null });
  }
  return out;
}

export function parseGoMod(text: string): Found {
  const out: Found = [];
  let block = false;
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim();
    if (/^require\s*\($/.test(l)) {
      block = true;
      continue;
    }
    if (block && l === ")") {
      block = false;
      continue;
    }
    const m = block ? /^(\S+)\s+(v\S+)(.*)$/.exec(l) : /^require\s+(\S+)\s+(v\S+)(.*)$/.exec(l);
    if (m && !/indirect/.test(m[3])) out.push({ name: m[1], ecosystem: "Go", version: m[2] });
  }
  return out;
}

const MANIFESTS: Record<string, (t: string) => Found> = {
  "package.json": parsePackageJson,
  "requirements.txt": parseRequirements,
  "pyproject.toml": parsePyproject,
  "pubspec.yaml": parsePubspec,
  "Cargo.toml": parseCargo,
  "go.mod": parseGoMod,
};

/** Manifests in a project folder and two levels below (web/package.json in a monorepo). */
function manifestsIn(root: string, depth = 2): string[] {
  const out: string[] = [];
  const walk = (d: string, n: number) => {
    let ents: fs.Dirent[] = [];
    try {
      ents = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (e.isFile() && MANIFESTS[e.name]) out.push(path.join(d, e.name));
      else if (e.isDirectory() && n < depth && !e.name.startsWith(".") && !SKIP.has(e.name)) walk(path.join(d, e.name), n + 1);
    }
  };
  walk(root, 0);
  return out;
}

export function profileOf(roots: string[], settings: Pick<NewsSettings, "keywords" | "mute"> = DEFAULT_SETTINGS): NewsProfile {
  const deps = new Map<string, Dep>();
  const langs = new Set<string>();
  // Names of this PC's own packages, and their scopes: internal, so never sent to a registry or an advisory service.
  const ownNames = new Set<string>();
  const ownScopes = new Set<string>();
  for (const root of [...new Set(roots.map((r) => path.resolve(r).toLowerCase()))].map((k) => roots.find((r) => path.resolve(r).toLowerCase() === k)!)) {
    const seen = new Set<string>();
    for (const f of manifestsIn(root)) {
      let text = "";
      try {
        if (fs.statSync(f).size > 1_000_000) continue;
        text = fs.readFileSync(f, "utf8");
      } catch {
        continue;
      }
      const found = MANIFESTS[path.basename(f)](text);
      const base = path.basename(f);
      const own = base === "package.json" ? ownPackageName(text) : null;
      if (own) {
        ownNames.add(own);
        if (own.startsWith("@") && own.includes("/")) ownScopes.add(own.split("/")[0]);
      }
      if (base === "package.json") langs.add(found.some((d) => d.name === "typescript") ? "TypeScript" : "JavaScript");
      else if (base === "requirements.txt" || base === "pyproject.toml") langs.add("Python");
      else if (base === "pubspec.yaml") langs.add("Dart");
      else if (base === "Cargo.toml") langs.add("Rust");
      else if (base === "go.mod") langs.add("Go");
      for (const d of found) {
        const key = `${d.ecosystem}:${d.name}`;
        const cur = deps.get(key);
        if (!cur) deps.set(key, { ...d, projects: 0 });
        else if (!cur.version && d.version) cur.version = d.version;
        if (!seen.has(key)) {
          seen.add(key);
          deps.get(key)!.projects++;
        }
      }
    }
  }
  for (const [key, d] of deps) {
    // Go module paths are repository addresses: a private one cannot be told from a public one, so none go out.
    if (d.ecosystem === "Go" || (d.ecosystem === "npm" && (ownNames.has(d.name) || (d.name.startsWith("@") && ownScopes.has(d.name.split("/")[0]))))) deps.delete(key);
  }
  const list = [...deps.values()].sort((a, b) => b.projects - a.projects || a.name.localeCompare(b.name));
  const frameworks = [...new Set(list.filter((d) => FRAMEWORKS[d.name]).map((d) => FRAMEWORKS[d.name].label))];
  if (langs.has("TypeScript")) langs.delete("JavaScript");
  return { deps: list, frameworks, languages: [...langs], keywords: clean(settings.keywords), mute: clean(settings.mute) };
}

function clean(words: unknown): string[] {
  if (!Array.isArray(words)) return [];
  return [...new Set(words.filter((w): w is string => typeof w === "string").map((w) => w.trim().slice(0, 40)).filter(Boolean))].slice(0, 20);
}

// ---------------------------------------------------------------- sources

async function get(f: Fetch, url: string, accept: string, init: RequestInit = {}): Promise<Response> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), TIMEOUT);
  try {
    const r = await f(url, { ...init, headers: { "user-agent": UA, accept, ...(init.headers as Record<string, string> | undefined) }, signal: ac.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r;
  } finally {
    clearTimeout(t);
  }
}

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCharCode(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

const tag = (block: string, name: string): string | null => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i").exec(block);
  return m ? decode(m[1]) : null;
};

/** RSS <item> or Atom <entry>: title, link, date. */
export function parseFeed(xml: string): Array<{ title: string; url: string; at: number }> {
  const out: Array<{ title: string; url: string; at: number }> = [];
  for (const m of xml.matchAll(/<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)) {
    const b = m[2];
    const title = tag(b, "title");
    const href = /<link[^>]*href="([^"]+)"/i.exec(b)?.[1] ?? tag(b, "link") ?? tag(b, "id");
    const date = tag(b, "pubDate") ?? tag(b, "updated") ?? tag(b, "published") ?? tag(b, "dc:date");
    if (!title || !href) continue;
    const at = date ? Date.parse(date) : NaN;
    out.push({ title, url: decode(href), at: Number.isFinite(at) ? at : 0 });
  }
  return out;
}

export async function hackerNews(f: Fetch): Promise<NewsItem[]> {
  const j = (await (await get(f, HN_URL, "application/json")).json()) as { hits?: Array<{ objectID: string; title?: string; url?: string | null; points?: number; num_comments?: number; created_at?: string }> };
  return (j.hits ?? [])
    .filter((h) => h.title)
    .map((h) => ({ id: `hn:${h.objectID}`, source: "hn" as const, title: h.title!, url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`, at: h.created_at ? Date.parse(h.created_at) : 0, points: h.points ?? 0, comments: h.num_comments ?? 0 }));
}

export async function geekNews(f: Fetch): Promise<NewsItem[]> {
  const xml = await (await get(f, GEEKNEWS_URL, "application/rss+xml, application/xml, text/xml")).text();
  return parseFeed(xml).map((e, i) => ({ id: `gn:${e.url || i}`, source: "geeknews" as const, title: e.title, url: e.url, at: e.at }));
}

/** owner/repo from an npm "repository" field: "github:a/b", "git+https://github.com/a/b.git", { url }. */
export function githubRepo(repo: unknown): string | null {
  const raw = typeof repo === "string" ? repo : repo && typeof repo === "object" ? String((repo as { url?: unknown }).url ?? "") : "";
  // Shorthand: "owner/repo" or "github:owner/repo" (npm means GitHub for both).
  const short = /^(?:github:)?([\w.-]+)\/([\w.-]+)$/.exec(raw);
  if (short) return `${short[1]}/${short[2].replace(/\.git$/, "")}`;
  const m = /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[#/].*)?$/.exec(raw);
  return m ? `${m[1]}/${m[2]}` : null;
}

/** New releases (last 14 days) of the user's most used npm packages. */
export async function releases(f: Fetch, profile: NewsProfile, now: number): Promise<NewsItem[]> {
  const top = profile.deps.filter((d) => d.ecosystem === "npm" && !d.name.startsWith("@types/")).slice(0, MAX_RELEASE_DEPS);
  const out: NewsItem[] = [];
  const errors: string[] = [];
  await Promise.all(
    top.map(async (d) => {
      try {
        const meta = (await (await get(f, `https://registry.npmjs.org/${d.name.replace("/", "%2F")}/latest`, "application/json")).json()) as { version?: string; repository?: unknown };
        const usedMajor = majorOf(d.version);
        const repo = githubRepo(meta.repository);
        let entries: Array<{ title: string; url: string; at: number }> = [];
        if (repo) {
          try {
            entries = parseFeed(await (await get(f, `https://github.com/${repo}/releases.atom`, "application/atom+xml")).text());
          } catch {
            entries = [];
          }
        }
        const fresh = entries.filter((e) => e.at && now - e.at < 14 * DAY).slice(0, 2);
        for (const e of fresh) {
          const v = concreteVersion(/(\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?)/.exec(e.title)?.[1] ?? null);
          const vm = majorOf(v);
          out.push({ id: `rel:${d.name}:${e.url}`, source: "release", title: `${d.name} ${e.title.includes(d.name) ? e.title.replace(d.name, "").trim() : e.title}`.trim(), url: e.url, at: e.at, dep: d.name, version: v ?? undefined, major: usedMajor !== null && vm !== null && vm > usedMajor });
        }
        // No release feed: still say so when the latest is a new major for the user.
        if (!fresh.length && meta.version && usedMajor !== null && (majorOf(meta.version) ?? 0) > usedMajor) {
          out.push({ id: `rel:${d.name}:${meta.version}`, source: "release", title: `${d.name} ${meta.version}`, url: `https://www.npmjs.com/package/${d.name}`, at: now, dep: d.name, version: meta.version, major: true });
        }
      } catch (e) {
        errors.push(`${d.name}: ${(e as Error).message}`);
      }
    }),
  );
  if (!out.length && errors.length && errors.length === top.length) throw new Error(errors[0]);
  return out;
}

/** Known vulnerabilities of the versions the projects ask for (OSV). */
export async function advisories(f: Fetch, profile: NewsProfile): Promise<NewsAdvisory[]> {
  const asked = profile.deps.map((d) => ({ d, v: concreteVersion(d.version) })).filter((x): x is { d: Dep; v: string } => !!x.v).slice(0, 500);
  if (!asked.length) return [];
  const body = JSON.stringify({ queries: asked.map(({ d, v }) => ({ package: { name: d.name, ecosystem: d.ecosystem }, version: v })) });
  const j = (await (await get(f, "https://api.osv.dev/v1/querybatch", "application/json", { method: "POST", body, headers: { "content-type": "application/json" } })).json()) as { results?: Array<{ vulns?: Array<{ id: string }> }> };
  const hits: Array<{ d: Dep; v: string; id: string }> = [];
  (j.results ?? []).forEach((r, i) => {
    for (const x of r.vulns ?? []) if (asked[i]) hits.push({ d: asked[i].d, v: asked[i].v, id: x.id });
  });
  // Most used packages first; details only for the first few.
  hits.sort((a, b) => b.d.projects - a.d.projects);
  const out: NewsAdvisory[] = [];
  for (const [i, h] of hits.entries()) {
    let summary = "";
    let severity: string | null = null;
    let url = `https://osv.dev/vulnerability/${h.id}`;
    if (i < MAX_VULN_DETAILS) {
      try {
        const v = (await (await get(f, `https://api.osv.dev/v1/vulns/${encodeURIComponent(h.id)}`, "application/json")).json()) as { summary?: string; details?: string; database_specific?: { severity?: string }; references?: Array<{ type?: string; url?: string }> };
        summary = (v.summary ?? v.details ?? "").replace(/\s+/g, " ").slice(0, 200);
        severity = v.database_specific?.severity ?? null;
        url = v.references?.find((r) => r.type === "ADVISORY")?.url ?? url;
      } catch {
        /* the id alone still tells the user to look */
      }
    }
    out.push({ id: h.id, dep: h.d.name, ecosystem: h.d.ecosystem, version: h.v, summary, url, severity, projects: h.d.projects });
  }
  return out;
}

// ---------------------------------------------------------------- ranking

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordRe = (w: string) => new RegExp(`(?<![A-Za-z0-9_])${esc(w)}(?![A-Za-z0-9_-])`, "i");

/** The words a headline would use for each dep: framework aliases, else the name itself if distinctive. */
function matchers(profile: NewsProfile): Array<{ dep: Dep; label: string; re: RegExp; framework: boolean }> {
  const out: Array<{ dep: Dep; label: string; re: RegExp; framework: boolean }> = [];
  for (const d of profile.deps) {
    const fw = FRAMEWORKS[d.name];
    if (fw) for (const w of fw.words) out.push({ dep: d, label: d.name, re: wordRe(w), framework: true });
    else if (!COMMON.has(d.name.toLowerCase()) && !d.name.startsWith("@types/") && d.name.length >= 4 && d.ecosystem !== "Go") out.push({ dep: d, label: d.name, re: wordRe(d.name), framework: false });
  }
  return out;
}

export const normUrl = (u: string) =>
  u
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, "")
    .replace(/[?&](utm_[^=]+|ref)=[^&]*/g, "")
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");

const normTitle = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function rank(items: NewsItem[], profile: NewsProfile, now: number): PickedNews[] {
  const ms = matchers(profile);
  const mute = profile.mute.map((w) => w.toLowerCase());
  const seen = new Set<string>();
  const scored: PickedNews[] = [];
  for (const it of [...items].sort((a, b) => (a.source === "release" ? -1 : 0) - (b.source === "release" ? -1 : 0) || (b.points ?? 0) - (a.points ?? 0))) {
    const t = it.title.toLowerCase();
    if (mute.some((w) => t.includes(w) || it.url.toLowerCase().includes(w))) continue;
    const keys = [normUrl(it.url), normTitle(it.title)];
    if (keys.some((k) => k && seen.has(k))) continue;
    keys.forEach((k) => k && seen.add(k));
    const ageH = Math.max(0, (now - (it.at || now)) / HOUR);
    const decay = Math.exp(-ageH / 48);
    const pop = it.points ? 4 * Math.log10(it.points + 1) : 0;
    let base = 0;
    let why = "";
    if (it.source === "release" && it.dep) {
      const d = profile.deps.find((x) => x.name === it.dep);
      base = 60 + 10 * Math.log2((d?.projects ?? 1) + 1) + (it.major ? 20 : 0);
      why = it.major ? `쓰는 라이브러리 ${it.dep}의 메이저 업데이트 (프로젝트 ${d?.projects ?? 1}곳)` : `쓰는 라이브러리 ${it.dep}의 새 판`;
    } else {
      const hit = ms.find((m) => m.re.test(it.title));
      const kw = profile.keywords.find((k) => wordRe(k).test(it.title) || it.title.toLowerCase().includes(k.toLowerCase()));
      if (hit) {
        base = (hit.framework ? 40 : 30) + 5 * hit.dep.projects;
        why = hit.dep.projects > 1 ? `프로젝트 ${hit.dep.projects}곳이 쓰는 ${hit.label} 이야기` : `쓰는 ${hit.label} 이야기`;
      }
      if (kw) {
        base += 25;
        why = why ? `${why}, 관심어 '${kw}'` : `관심어 '${kw}'`;
      }
    }
    const personal = base > 0;
    const score = personal ? (base + pop) * (0.35 + 0.65 * decay) : pop * decay;
    if (!personal) why = it.source === "hn" ? `HN 인기 ${it.points ?? 0}점` : "긱뉴스 오늘의 글";
    scored.push({ ...it, score: Math.round(score * 10) / 10, why, general: !personal });
  }
  const mine = scored.filter((s) => !s.general).sort((a, b) => b.score - a.score).slice(0, PERSONAL);
  const general = scored.filter((s) => s.general && now - (s.at || now) < 2 * DAY).sort((a, b) => b.score - a.score).slice(0, GENERAL);
  return [...mine, ...general];
}

// ---------------------------------------------------------------- desk

interface Cache {
  settings: NewsSettings;
  fetched: { at: number; items: NewsItem[]; advisories: NewsAdvisory[]; sources: NewsSourceState[] } | null;
}

export interface NewsDeskDeps {
  /** JSON file for settings and the last fetch (in the runner's data folder). */
  file: string;
  fetch: Fetch;
  /** The user's project folders (read locally for the profile; never sent). */
  roots: () => string[];
  now?: () => number;
}

export class NewsDesk {
  private inflight: Promise<NewsDigest> | null = null;
  constructor(private readonly deps: NewsDeskDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private read(): Cache {
    try {
      const j = JSON.parse(fs.readFileSync(this.deps.file, "utf8")) as Partial<Cache>;
      const s = j.settings ?? DEFAULT_SETTINGS;
      return { settings: { keywords: clean(s.keywords), mute: clean(s.mute), sources: { ...DEFAULT_SETTINGS.sources, ...(s.sources ?? {}) } }, fetched: j.fetched ?? null };
    } catch {
      return { settings: { ...DEFAULT_SETTINGS, sources: { ...DEFAULT_SETTINGS.sources } }, fetched: null };
    }
  }

  private write(c: Cache): void {
    fs.mkdirSync(path.dirname(this.deps.file), { recursive: true });
    const tmp = `${this.deps.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(c));
    fs.renameSync(tmp, this.deps.file);
  }

  settings(): NewsSettings {
    return this.read().settings;
  }

  setSettings(patch: Partial<{ keywords: unknown; mute: unknown; sources: Partial<NewsSettings["sources"]> }>): NewsSettings {
    const c = this.read();
    if (patch.keywords !== undefined) c.settings.keywords = clean(patch.keywords);
    if (patch.mute !== undefined) c.settings.mute = clean(patch.mute);
    if (patch.sources && typeof patch.sources === "object") for (const k of Object.keys(DEFAULT_SETTINGS.sources) as Array<keyof NewsSettings["sources"]>) {
      if (typeof patch.sources[k] === "boolean") c.settings.sources[k] = patch.sources[k]!;
    }
    this.write(c);
    return c.settings;
  }

  profile(): NewsProfile {
    return profileOf(this.deps.roots(), this.settings());
  }

  /** The digest: fetched at most once an hour (fresh forces it); ranking always uses today's settings. */
  async digest(o: { fresh?: boolean } = {}): Promise<NewsDigest> {
    const c = this.read();
    const now = this.now();
    const profile = profileOf(this.deps.roots(), c.settings);
    if (c.fetched && !o.fresh && now - c.fetched.at < HOUR) return { at: c.fetched.at, items: rank(c.fetched.items, profile, now), advisories: c.fetched.advisories, sources: c.fetched.sources };
    if (!this.inflight) this.inflight = this.fetchAll(c, profile, now).finally(() => (this.inflight = null));
    return this.inflight;
  }

  private async fetchAll(c: Cache, profile: NewsProfile, now: number): Promise<NewsDigest> {
    const f = this.deps.fetch;
    const on = c.settings.sources;
    const jobs: Array<[string, boolean, () => Promise<NewsItem[] | NewsAdvisory[]>]> = [
      ["Hacker News", on.hn, () => hackerNews(f)],
      ["GeekNews", on.geeknews, () => geekNews(f)],
      ["쓰는 라이브러리 새 판", on.releases, () => releases(f, profile, now)],
      ["보안 공지(OSV)", on.advisories, () => advisories(f, profile)],
    ];
    const results = await Promise.all(
      jobs.map(async ([name, enabled, run]) => {
        if (!enabled) return { state: { name, ok: true, count: 0, error: "꺼 둠" }, data: [] as Array<NewsItem | NewsAdvisory> };
        try {
          const data = await run();
          return { state: { name, ok: true, count: data.length, error: null }, data: data as Array<NewsItem | NewsAdvisory> };
        } catch (e) {
          return { state: { name, ok: false, count: 0, error: (e as Error).message.slice(0, 200) }, data: [] as Array<NewsItem | NewsAdvisory> };
        }
      }),
    );
    const items = results.slice(0, 3).flatMap((r) => r.data as NewsItem[]);
    const advs = results[3].data as NewsAdvisory[];
    const sources = results.map((r) => r.state);
    this.write({ settings: c.settings, fetched: { at: now, items, advisories: advs, sources } });
    return { at: now, items: rank(items, profile, now), advisories: advs, sources };
  }

  /** Body of "## 오늘 볼 소식" for the morning briefing: security notices first, then personal picks. */
  async briefingLines(max = 5): Promise<string[]> {
    let d: NewsDigest;
    try {
      d = await this.digest();
    } catch {
      return [];
    }
    const lines: string[] = [];
    for (const a of d.advisories.slice(0, 3)) lines.push(`- 보안: ${a.dep} ${a.version}${a.projects > 1 ? ` (프로젝트 ${a.projects}곳)` : ""} ${a.id}${a.severity ? ` [${a.severity}]` : ""}${a.summary ? ` ${a.summary.slice(0, 120)}` : ""} ${a.url}`);
    for (const it of d.items.filter((i) => !i.general)) {
      if (lines.length >= max) break;
      lines.push(`- ${it.title} (${it.why}) ${it.url}`);
    }
    return lines.slice(0, Math.max(max, Math.min(3, d.advisories.length)));
  }
}
