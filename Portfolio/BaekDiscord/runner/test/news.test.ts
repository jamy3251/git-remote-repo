import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  NewsDesk,
  concreteVersion,
  githubRepo,
  majorOf,
  parseCargo,
  parseFeed,
  parseGoMod,
  parsePackageJson,
  parsePubspec,
  parsePyproject,
  parseRequirements,
  profileOf,
  rank,
  type Fetch,
  type NewsItem,
  type NewsProfile,
} from "../src/news.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-news-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const NOW = Date.parse("2026-12-14T09:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

// A project whose name, folder and git user must never leave the PC.
const SECRET_NAME = "secretshop-kimjm";
const proj = path.join(scratch, SECRET_NAME);
const write = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(proj, rel)), { recursive: true });
  fs.writeFileSync(path.join(proj, rel), text);
};
write("package.json", JSON.stringify({ name: SECRET_NAME, author: "jm-private <jm@example.invalid>", dependencies: { next: "^15.1.0", react: "^19.0.0", "left-pad-pro": "1.2.3", local: "file:../x" }, devDependencies: { typescript: "^5.6.0", "@types/node": "^22.0.0" } }));
write("web/package.json", JSON.stringify({ dependencies: { react: "^19.0.0" } }));
write("node_modules/evil/package.json", JSON.stringify({ dependencies: { shouldnotcount: "1.0.0" } }));
const other = path.join(scratch, "tools");
fs.mkdirSync(other, { recursive: true });
fs.writeFileSync(path.join(other, "package.json"), JSON.stringify({ dependencies: { next: "^14.2.0" } }));
fs.writeFileSync(path.join(other, "requirements.txt"), "fastapi==0.110.0\n# comment\nuvicorn[standard]>=0.29 ; python_version>'3.8'\n-r base.txt\n");

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
const text = (t: string, status = 200) => new Response(t, { status });

const HN = {
  hits: [
    { objectID: "1", title: "Next.js 16 ships a new cache model", url: "https://nextjs.org/blog/next-16?utm_source=hn", points: 480, num_comments: 200, created_at: hoursAgo(5) },
    { objectID: "2", title: "What comes next for European rail", url: "https://rail.example/next", points: 900, num_comments: 400, created_at: hoursAgo(3) },
    { objectID: "3", title: "Show HN: A tiny Rust database", url: "https://db.example/", points: 120, num_comments: 30, created_at: hoursAgo(2) },
    { objectID: "4", title: "Crypto token mania returns", url: "https://coin.example/", points: 700, num_comments: 500, created_at: hoursAgo(1) },
    { objectID: "5", title: "Next.js 16 ships a new cache model", url: "https://www.nextjs.org/blog/next-16/", points: 10, num_comments: 1, created_at: hoursAgo(5) },
  ],
};
const GN = `<?xml version="1.0"?><rss><channel>
<item><title><![CDATA[FastAPI 1.0 정식 출시]]></title><link>https://news.hada.io/topic?id=1</link><pubDate>${new Date(NOW - 7_200_000).toUTCString()}</pubDate></item>
<item><title>오늘의 개발 &amp; 디자인 소식</title><link>https://news.hada.io/topic?id=2</link><pubDate>${new Date(NOW - 3_600_000).toUTCString()}</pubDate></item>
</channel></rss>`;
const atom = (entries: Array<{ title: string; at: string; url: string }>) => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">${entries.map((e) => `<entry><id>tag:${e.url}</id><updated>${e.at}</updated><link rel="alternate" type="text/html" href="${e.url}"/><title>${e.title}</title></entry>`).join("")}</feed>`;

function fakeFetch(overrides: Record<string, () => Response> = {}) {
  const calls: Array<{ url: string; body: string }> = [];
  const f: Fetch = async (url, init) => {
    calls.push({ url, body: typeof init?.body === "string" ? init.body : "" });
    for (const [k, v] of Object.entries(overrides)) if (url.includes(k)) return v();
    if (url.startsWith("https://hn.algolia.com/")) return json(HN);
    if (url.startsWith("https://news.hada.io/")) return text(GN);
    if (url === "https://registry.npmjs.org/next/latest") return json({ version: "16.0.1", repository: { type: "git", url: "git+https://github.com/vercel/next.js.git" } });
    if (url === "https://registry.npmjs.org/react/latest") return json({ version: "19.2.0", repository: { url: "https://github.com/facebook/react.git", directory: "packages/react" } });
    if (url.startsWith("https://registry.npmjs.org/")) return json({ version: "1.2.3", repository: "github:someone/thing" });
    if (url === "https://github.com/vercel/next.js/releases.atom") return text(atom([{ title: "v16.0.1", at: hoursAgo(20), url: "https://github.com/vercel/next.js/releases/tag/v16.0.1" }, { title: "v15.0.0", at: hoursAgo(24 * 60), url: "https://github.com/vercel/next.js/releases/tag/v15.0.0" }]));
    if (url === "https://github.com/facebook/react/releases.atom") return text(atom([{ title: "19.2.0 (December 10, 2026)", at: hoursAgo(90), url: "https://github.com/facebook/react/releases/tag/v19.2.0" }]));
    if (url.endsWith("releases.atom")) return text(atom([]));
    if (url === "https://api.osv.dev/v1/querybatch") {
      const q = JSON.parse(String(init?.body)) as { queries: Array<{ package: { name: string } }> };
      return json({ results: q.queries.map((x) => (x.package.name === "next" ? { vulns: [{ id: "GHSA-aaaa-bbbb-cccc" }] } : {})) });
    }
    if (url.startsWith("https://api.osv.dev/v1/vulns/")) return json({ id: "GHSA-aaaa-bbbb-cccc", summary: "Cache poisoning in Next.js middleware", database_specific: { severity: "HIGH" }, references: [{ type: "ADVISORY", url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc" }] });
    return text("not found", 404);
  };
  return { f, calls };
}

describe("manifests and profile (local only)", () => {
  it("reads each ecosystem's manifest", () => {
    expect(parsePackageJson(JSON.stringify({ dependencies: { a: "^1.0.0", b: "workspace:*" }, devDependencies: { c: "~2.1.0" } }))).toEqual([
      { name: "c", ecosystem: "npm", version: "~2.1.0" },
      { name: "a", ecosystem: "npm", version: "^1.0.0" },
    ]);
    // Packages from a folder, a workspace or a repository are not public: their names never leave this PC.
    expect(parsePackageJson(JSON.stringify({ dependencies: { inner: "file:../inner", gh: "acme/private-lib#main", g: "git+ssh://git@x/y.git", ok: "1.2.3" } })).map((d) => d.name)).toEqual(["ok"]);
    expect(parseRequirements("Django>=4.2,<5\nnumpy\n-e .\nhttps://x/y.whl\n")).toEqual([
      { name: "django", ecosystem: "PyPI", version: ">=4.2,<5" },
      { name: "numpy", ecosystem: "PyPI", version: null },
    ]);
    expect(parsePyproject(`[project]\nname = "x"\ndependencies = [\n  "fastapi>=0.110",\n  'pydantic[email]==2.7.0',\n]\n\n[tool.poetry.dependencies]\npython = "^3.11"\nhttpx = "^0.27"\nrich = { version = "13.7.1", optional = true }\n`)).toEqual([
      { name: "fastapi", ecosystem: "PyPI", version: ">=0.110" },
      { name: "pydantic", ecosystem: "PyPI", version: "==2.7.0" },
      { name: "httpx", ecosystem: "PyPI", version: "^0.27" },
      { name: "rich", ecosystem: "PyPI", version: "13.7.1" },
    ]);
    expect(parsePubspec(`name: app\ndependencies:\n  flutter:\n    sdk: flutter\n  http: ^1.2.0\n  provider: "6.1.2"\n\ndev_dependencies:\n  flutter_lints: ^4.0.0\nflutter:\n  uses-material-design: true\n`)).toEqual([
      { name: "flutter", ecosystem: "Pub", version: null },
      { name: "http", ecosystem: "Pub", version: "^1.2.0" },
      { name: "provider", ecosystem: "Pub", version: "6.1.2" },
      { name: "flutter_lints", ecosystem: "Pub", version: "^4.0.0" },
    ]);
    expect(parseCargo(`[package]\nname = "x"\n\n[dependencies]\nserde = "1.0"\ntokio = { version = "1.38", features = ["full"] }\nlocal = { path = "../local" }\n\n[dev-dependencies]\ncriterion = "0.5"\n`)).toEqual([
      { name: "serde", ecosystem: "crates.io", version: "1.0" },
      { name: "tokio", ecosystem: "crates.io", version: "1.38" },
      { name: "local", ecosystem: "crates.io", version: null },
      { name: "criterion", ecosystem: "crates.io", version: "0.5" },
    ]);
    expect(parseGoMod(`module example.com/x\n\ngo 1.22\n\nrequire github.com/gin-gonic/gin v1.10.0\n\nrequire (\n\tgolang.org/x/net v0.25.0\n\tgithub.com/x/y v1.0.0 // indirect\n)\n`)).toEqual([
      { name: "github.com/gin-gonic/gin", ecosystem: "Go", version: "v1.10.0" },
      { name: "golang.org/x/net", ecosystem: "Go", version: "v0.25.0" },
    ]);
  });

  it("counts projects once per dependency, skips node_modules, names languages and frameworks", () => {
    const p = profileOf([proj, other, proj], { keywords: [" rust ", "rust", ""], mute: ["crypto"] });
    const dep = (n: string) => p.deps.find((d) => d.name === n);
    expect(dep("next")).toMatchObject({ projects: 2, ecosystem: "npm" });
    expect(dep("react")).toMatchObject({ projects: 1, version: "^19.0.0" }); // two manifests, one project
    expect(dep("fastapi")).toMatchObject({ ecosystem: "PyPI", version: "==0.110.0" });
    expect(dep("shouldnotcount")).toBeUndefined();
    expect(p.deps[0].name).toBe("next");
    expect(p.frameworks).toEqual(expect.arrayContaining(["Next.js", "React", "TypeScript", "FastAPI"]));
    expect(p.languages.sort()).toEqual(["Python", "TypeScript"]);
    expect(p.keywords).toEqual(["rust"]);
    expect(p.mute).toEqual(["crypto"]);
  });

  it("versions and repositories", () => {
    expect(concreteVersion("^1.2.3")).toBe("1.2.3");
    expect(concreteVersion(">=2.0,<3")).toBe("2.0");
    expect(concreteVersion("v0.25.0")).toBe("0.25.0");
    expect(concreteVersion("*")).toBeNull();
    expect(majorOf("~14.2.0")).toBe(14);
    expect(githubRepo("github:a/b")).toBe("a/b");
    expect(githubRepo("a/b")).toBe("a/b");
    expect(githubRepo({ url: "git+https://github.com/vercel/next.js.git" })).toBe("vercel/next.js");
    expect(githubRepo({ url: "git@github.com:x/y.git" })).toBe("x/y");
    expect(githubRepo("https://gitlab.com/a/b")).toBeNull();
  });

  it("parses RSS and Atom", () => {
    expect(parseFeed(GN)).toEqual([
      { title: "FastAPI 1.0 정식 출시", url: "https://news.hada.io/topic?id=1", at: expect.any(Number) },
      { title: "오늘의 개발 & 디자인 소식", url: "https://news.hada.io/topic?id=2", at: expect.any(Number) },
    ]);
    expect(parseFeed(atom([{ title: "v1.0.0", at: hoursAgo(1), url: "https://github.com/a/b/releases/tag/v1.0.0" }]))[0]).toEqual({ title: "v1.0.0", url: "https://github.com/a/b/releases/tag/v1.0.0", at: NOW - 3_600_000 });
  });
});

describe("ranking", () => {
  const profile: NewsProfile = { deps: [{ name: "next", ecosystem: "npm", version: "^15.0.0", projects: 3 }, { name: "left-pad-pro", ecosystem: "npm", version: "1.0.0", projects: 1 }], frameworks: ["Next.js"], languages: ["TypeScript"], keywords: ["rust"], mute: ["crypto"] };
  const items: NewsItem[] = HN.hits.map((h) => ({ id: `hn:${h.objectID}`, source: "hn", title: h.title, url: h.url, at: Date.parse(h.created_at), points: h.points }));

  it("picks what matches the user's stack and keywords, says why, mutes, dedupes and keeps a few popular ones", () => {
    const r = rank(items, profile, NOW);
    const mine = r.filter((x) => !x.general);
    expect(mine.map((x) => x.id)).toEqual(["hn:1", "hn:3"]);
    expect(mine[0].why).toBe("프로젝트 3곳이 쓰는 next 이야기");
    expect(mine[1].why).toBe("관심어 'rust'");
    // "next" as an English word is not Next.js; it can still be a popular pick.
    const rail = r.find((x) => x.id === "hn:2")!;
    expect(rail.general).toBe(true);
    expect(rail.why).toBe("HN 인기 900점");
    expect(r.some((x) => x.id === "hn:4")).toBe(false); // muted
    expect(r.some((x) => x.id === "hn:5")).toBe(false); // same url as hn:1
  });

  it("a release of a used library ranks above stories, and a new major says so", () => {
    const rel: NewsItem = { id: "rel", source: "release", title: "next v16.0.0", url: "https://github.com/vercel/next.js/releases/tag/v16.0.0", at: NOW - 3_600_000, dep: "next", version: "16.0.0", major: true };
    const r = rank([...items, rel], profile, NOW);
    expect(r[0].id).toBe("rel");
    expect(r[0].why).toBe("쓰는 라이브러리 next의 메이저 업데이트 (프로젝트 3곳)");
  });

  it("old news decays: a week-old match loses to a fresh one", () => {
    const old: NewsItem = { id: "old", source: "hn", title: "Next.js tips", url: "https://a.example/1", at: NOW - 7 * 86_400_000, points: 100 };
    const fresh: NewsItem = { id: "fresh", source: "hn", title: "Next.js tricks", url: "https://a.example/2", at: NOW - 3_600_000, points: 100 };
    expect(rank([old, fresh], profile, NOW).map((x) => x.id)).toEqual(["fresh", "old"]);
  });
});

describe("news desk", () => {
  it("fetches public feeds, finds releases, majors and advisories, and never sends project names, paths or people", async () => {
    const { f, calls } = fakeFetch();
    const desk = new NewsDesk({ file: path.join(scratch, "a", "news.json"), fetch: f, roots: () => [proj, other], now: () => NOW });
    const d = await desk.digest();
    expect(d.sources.every((s) => s.ok)).toBe(true);
    const rel = d.items.find((x) => x.source === "release" && x.dep === "next")!;
    expect(rel).toMatchObject({ version: "16.0.1", major: true, url: "https://github.com/vercel/next.js/releases/tag/v16.0.1" });
    expect(d.items.find((x) => x.dep === "react")).toMatchObject({ major: false, why: "쓰는 라이브러리 react의 새 판" });
    expect(d.items.some((x) => x.url.includes("v15.0.0"))).toBe(false); // older than two weeks
    expect(d.items.some((x) => x.title === "FastAPI 1.0 정식 출시")).toBe(true);
    expect(d.advisories).toEqual([{ id: "GHSA-aaaa-bbbb-cccc", dep: "next", ecosystem: "npm", version: "15.1.0", summary: "Cache poisoning in Next.js middleware", url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc", severity: "HIGH", projects: 2 }]);
    // Privacy: nothing about the user leaves the PC.
    const sent = calls.map((c) => c.url + " " + c.body).join("\n").toLowerCase();
    for (const s of [SECRET_NAME, "kimjm", scratch.toLowerCase(), scratch.toLowerCase().replace(/\\/g, "/"), "jm-private", "jm@example.invalid", "tools"]) expect(sent).not.toContain(s);
    expect(calls.every((c) => /^https:\/\/(hn\.algolia\.com|news\.hada\.io|registry\.npmjs\.org|github\.com|api\.osv\.dev)\//.test(c.url))).toBe(true);
    const lines = await desk.briefingLines(5);
    expect(lines[0]).toBe("- 보안: next 15.1.0 (프로젝트 2곳) GHSA-aaaa-bbbb-cccc [HIGH] Cache poisoning in Next.js middleware https://github.com/advisories/GHSA-aaaa-bbbb-cccc");
    expect(lines.length).toBeLessThanOrEqual(5);
    expect(lines.some((l) => l.includes("메이저 업데이트"))).toBe(true);
  });

  it("keeps one source's failure to itself, and caches for an hour", async () => {
    let now = NOW;
    const { f, calls } = fakeFetch({ "hn.algolia.com": () => text("down", 503), "api.osv.dev": () => { throw new Error("network down"); } });
    const desk = new NewsDesk({ file: path.join(scratch, "b", "news.json"), fetch: f, roots: () => [other], now: () => now });
    const d = await desk.digest();
    expect(d.sources.find((s) => s.name === "Hacker News")).toMatchObject({ ok: false, error: "HTTP 503" });
    expect(d.sources.find((s) => s.name === "보안 공지(OSV)")).toMatchObject({ ok: false, error: "network down" });
    expect(d.sources.find((s) => s.name === "GeekNews")).toMatchObject({ ok: true, count: 2 });
    expect(d.items.some((x) => x.title.includes("FastAPI"))).toBe(true);
    const n = calls.length;
    now += 30 * 60_000;
    await desk.digest();
    expect(calls.length).toBe(n); // from the cache
    now += 31 * 60_000;
    await desk.digest();
    expect(calls.length).toBeGreaterThan(n);
    const m = calls.length;
    await desk.digest({ fresh: true });
    expect(calls.length).toBeGreaterThan(m);
  });

  it("settings: keywords and mute change the ranking without refetching, sources can be turned off", async () => {
    const { f, calls } = fakeFetch();
    const desk = new NewsDesk({ file: path.join(scratch, "c", "news.json"), fetch: f, roots: () => [other], now: () => NOW });
    await desk.digest();
    const n = calls.length;
    desk.setSettings({ keywords: ["rust", 3, "x".repeat(80)], mute: ["fastapi"] });
    expect(desk.settings().keywords).toEqual(["rust", "x".repeat(40)]);
    const d = await desk.digest();
    expect(calls.length).toBe(n);
    expect(d.items.some((x) => x.title.includes("FastAPI"))).toBe(false);
    expect(d.items.find((x) => x.id === "hn:3")?.why).toBe("관심어 'rust'");
    desk.setSettings({ sources: { hn: false, geeknews: false, releases: false, advisories: false } });
    const off = await desk.digest({ fresh: true });
    expect(off.items).toEqual([]);
    expect(off.sources.every((s) => s.error === "꺼 둠")).toBe(true);
    expect(calls.length).toBe(n);
  });

  it("one fetch at a time even when asked twice at once", async () => {
    const { f, calls } = fakeFetch();
    const desk = new NewsDesk({ file: path.join(scratch, "d", "news.json"), fetch: f, roots: () => [], now: () => NOW });
    await Promise.all([desk.digest(), desk.digest()]);
    expect(calls.filter((c) => c.url.includes("hn.algolia")).length).toBe(1);
  });
});

describe("internal packages stay on this PC", () => {
  it("drops this PC's own packages, their scope, and every Go module path from the profile", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-news-own-"));
    try {
      fs.mkdirSync(path.join(dir, "app"));
      fs.mkdirSync(path.join(dir, "lib"));
      fs.writeFileSync(path.join(dir, "lib", "package.json"), JSON.stringify({ name: "@acme/lib", dependencies: { zod: "^3.0.0" } }));
      fs.writeFileSync(path.join(dir, "app", "package.json"), JSON.stringify({ name: "shop-app", dependencies: { "@acme/lib": "^1.0.0", "@acme/other": "^2.0.0", "shop-app": "1.0.0", "@types/node": "^22.0.0", react: "^19.0.0" } }));
      fs.writeFileSync(path.join(dir, "app", "go.mod"), "module x\n\nrequire github.com/acme/secret v1.2.3\n");
      const p = profileOf([path.join(dir, "app"), path.join(dir, "lib")]);
      expect(p.deps.map((d) => d.name).sort()).toEqual(["@types/node", "react", "zod"]);
      expect(p.languages).toContain("Go");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
