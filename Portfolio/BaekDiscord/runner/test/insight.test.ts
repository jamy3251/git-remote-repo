import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TokenLedger, parseClaudeLine, tipsFor, weekStart } from "../src/tokens.js";
import { chunkMarkdown, extraMarkdown, gather, heuristicWiki, KnowledgeStore, search, terms } from "../src/knowledge.js";
import { heuristicMinutes, MinutesStore, parseMinutes, renderMinutesMd } from "../src/minutes.js";
import { detectCommand, freePort, staticServer } from "../src/preview.js";
import { proposeMemory, confirmMemory, readMemory } from "../src/memory.js";
import { createRunnerServer } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";
import type { Brain } from "../src/supervisor/brain.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-insight-"));
const claudeHome = path.join(scratch, "claude");
const codexHome = path.join(scratch, "codex");
const proj = path.join(scratch, "shop");
fs.mkdirSync(proj, { recursive: true });
const sh = (...args: string[]) => execFileSync("git", args, { cwd: proj, encoding: "utf8", windowsHide: true }).trim();
sh("init", "-q", "-b", "main");
sh("config", "user.name", "Alice");
sh("config", "user.email", "a@example.com");
fs.writeFileSync(path.join(proj, "README.md"), "# 가게\n\n장바구니와 결제를 다루는 작은 상점입니다.\n\n## 결제\n\n결제는 카드만 받습니다. 쿠폰 할인율은 0과 1 사이 값입니다.\n");
fs.mkdirSync(path.join(proj, "docs"), { recursive: true });
fs.writeFileSync(path.join(proj, "docs", "deploy.md"), "# 배포\n\n배포는 금요일에 하지 않습니다. 배포 전 npm test를 돌립니다.\n");
sh("add", "-A");
sh("commit", "-q", "-m", "init: 상점 뼈대");

const line = (o: { id: string; at: string; cwd: string; model?: string; input?: number; output?: number; read?: number; write?: number; skill?: string }) =>
  JSON.stringify({
    type: "assistant",
    timestamp: o.at,
    cwd: o.cwd,
    message: {
      id: o.id,
      model: o.model ?? "claude-sonnet-5-5",
      content: o.skill ? [{ type: "tool_use", name: "Skill", input: { skill: o.skill } }] : [],
      usage: { input_tokens: o.input ?? 1000, output_tokens: o.output ?? 500, cache_read_input_tokens: o.read ?? 0, cache_creation_input_tokens: o.write ?? 0 },
    },
  });

function writeTranscript(name: string, lines: string[]) {
  const dir = path.join(claudeHome, "projects", "D--shop");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.jsonl`), lines.join("\n") + "\n");
  return path.join(dir, `${name}.jsonl`);
}

afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

describe("token ledger", () => {
  it("parses one assistant line at list price and finds Skill calls", () => {
    const r = parseClaudeLine(line({ id: "m1", at: "2026-12-12T01:00:00Z", cwd: proj, input: 1_000_000, output: 1_000_000, skill: "review" }));
    expect(r?.bucket.costUsd).toBeCloseTo(2 + 10, 5);
    expect(r?.skills).toEqual(["review"]);
    expect(parseClaudeLine('{"type":"user","message":{"content":"usage"}}')).toBeNull();
  });

  it("reads transcripts once, counts each message id once, and only reads what was appended", async () => {
    const now = Date.parse("2026-12-12T03:00:00Z");
    const iso = (min: number) => new Date(now - min * 60_000).toISOString();
    const f = writeTranscript("s1", [line({ id: "a", at: iso(30), cwd: proj }), line({ id: "a", at: iso(30), cwd: proj }), line({ id: "b", at: iso(20), cwd: proj, skill: "ship" })]);
    const ledger = new TokenLedger({ file: path.join(scratch, "ledger.json"), claudeHome, codexHome });
    await ledger.scan(true, now);
    let r = ledger.report(now);
    expect(r.window.messages).toBe(2);
    expect(r.window.inputTokens).toBe(2000);
    expect(r.skills.find((s) => s.name === "ship")?.uses).toBe(1);
    fs.appendFileSync(f, line({ id: "c", at: iso(5), cwd: proj, model: "claude-opus-5-5" }) + "\n");
    await ledger.scan(true, now);
    r = ledger.report(now);
    expect(r.window.messages).toBe(3);
    expect(r.byModel.map((m) => m.model)).toContain("claude-opus-5-5");
    // A second ledger reading the same file from its saved offsets gets the same totals.
    const again = new TokenLedger({ file: path.join(scratch, "ledger.json"), claudeHome, codexHome });
    await again.scan(true, now);
    expect(again.report(now).window.messages).toBe(3);
  });

  it("a forced scan started during another one waits for it and returns full totals", async () => {
    const ledger = new TokenLedger({ file: path.join(scratch, "ledger-race.json"), claudeHome, codexHome });
    const first = ledger.scan(true);
    await ledger.scan(true);
    expect(ledger.report().scannedFiles).toBeGreaterThan(0);
    await first;
  });

  it("calibrates limits from the plan's percentage and projects the week", async () => {
    const now = Date.parse("2026-12-12T03:00:00Z");
    const ledger = new TokenLedger({ file: path.join(scratch, "ledger.json"), claudeHome, codexHome });
    await ledger.scan(true, now);
    ledger.setLimits({ weekResetDay: new Date(now - 86_400_000).getDay(), weekResetHour: 0 });
    const used = ledger.report(now).week.costUsd;
    const l = ledger.calibrate({ weekPercent: 50 }, now);
    expect(l.weekUsd).toBeCloseTo(used * 2, 1);
    const r = ledger.report(now);
    expect(r.week.percent).toBeCloseTo(50, 0);
    expect(r.week.projectedPercent).toBeGreaterThan(100);
    expect(r.tips[0].level).toBe("high");
  });

  it("starts the week at the reset weekday and hour", () => {
    const now = new Date(2026, 11, 12, 10).getTime(); // Saturday
    const w = weekStart(now, 1, 9); // Monday 09:00
    expect(new Date(w.since).getDay()).toBe(1);
    expect(new Date(w.since).getHours()).toBe(9);
    expect(w.resetsAt! - w.since).toBe(7 * 86_400_000);
    expect(weekStart(now, null, 0).resetsAt).toBeNull();
  });

  it("gives advice that says what to do", () => {
    const base = new TokenLedger({ file: path.join(scratch, "tips.json"), claudeHome: path.join(scratch, "none"), codexHome }).report();
    const tips = tipsFor({ ...base, week: { ...base.week, costUsd: 10, inputTokens: 100, cacheReadTokens: 10, cacheWriteTokens: 0 }, cacheRatio: 0.1 }, "claude-cli");
    expect(tips.some((t) => t.text.includes("캐시"))).toBe(true);
    expect(tips.some((t) => t.text.includes("claude -p"))).toBe(true);
  });
});

describe("markdown outside docs", () => {
  it("indexes sub-folder guides by git, skips ignored and generated folders, and never repeats docs", () => {
    const root = path.join(scratch, "mono");
    const w = (rel: string, t: string) => (fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }), fs.writeFileSync(path.join(root, rel), t));
    const g = (...a: string[]) => execFileSync("git", a, { cwd: root, encoding: "utf8", windowsHide: true });
    fs.mkdirSync(root, { recursive: true });
    g("init", "-q", "-b", "main");
    w("README.md", "# 모노\n\n여러 앱을 담은 저장소입니다. 웹과 서버가 있습니다.\n");
    w("docs/a.md", "# 문서\n\n이미 docs에서 읽는 문서입니다. 두 번 들어가면 안 됩니다.\n");
    w("web/AGENTS.md", "# 웹 규칙\n\n이 폴더의 Next.js는 16판이라 예전 방식과 다릅니다. 문서를 먼저 읽습니다.\n");
    w("server/notes/deep/x.md", "# 메모\n\n깊은 곳의 메모도 지식이 됩니다. 서버 큐는 하나만 씁니다.\n");
    w("node_modules/pkg/README.md", "# 남의 패키지\n\n이것은 색인하면 안 되는 남의 설명서입니다.\n");
    w("art-src/README.md", "# 무시된 폴더\n\n.gitignore로 뺀 폴더의 설명서입니다. 들어가면 안 됩니다.\n");
    w(".gitignore", "art-src/\nnode_modules/\n");
    const rels = extraMarkdown(root).map((f) => path.relative(root, f).split(path.sep).join("/"));
    expect(rels).toEqual(["web/AGENTS.md", "server/notes/deep/x.md"]);
    const chunks = gather(root);
    expect(chunks.filter((c) => c.ref === "docs/a.md")).toHaveLength(1);
    expect(search(chunks, "Next.js 16판", 3)[0]?.ref).toBe("web/AGENTS.md");
    expect(chunks.some((c) => /남의|무시된/.test(c.text))).toBe(false);
    // Outside git the walk still finds them, and still skips node_modules.
    const plain = path.join(scratch, "plain");
    fs.mkdirSync(path.join(plain, "app"), { recursive: true });
    fs.mkdirSync(path.join(plain, "node_modules", "z"), { recursive: true });
    fs.writeFileSync(path.join(plain, "app", "README.md"), "# 앱\n");
    fs.writeFileSync(path.join(plain, "node_modules", "z", "README.md"), "# z\n");
    expect(extraMarkdown(plain).map((f) => path.relative(plain, f).split(path.sep).join("/"))).toEqual(["app/README.md"]);
  });
});

describe("project knowledge", () => {
  it("cuts markdown by heading and searches Korean by two-letter pieces", () => {
    expect(terms("결제 할인율 coupon")).toEqual(expect.arrayContaining(["coupon", "결제", "할인", "인율"]));
    const chunks = chunkMarkdown(fs.readFileSync(path.join(proj, "README.md"), "utf8"), { kind: "readme", ref: "README.md", at: 1 });
    expect(chunks.map((c) => c.title)).toEqual(["가게", "결제"]);
    const hits = search(chunks, "쿠폰 할인율은 얼마", 3);
    expect(hits[0].title).toBe("결제");
  });

  it("gathers docs, confirmed team memory and commits; proposals do not count yet", () => {
    const m = proposeMemory(proj, { kind: "decision", topic: "배포", text: "배포는 화요일과 목요일에만 한다" }, "Alice");
    proposeMemory(proj, { kind: "fact", topic: "추측", text: "아직 확인 안 된 이야기" }, "Alice");
    confirmMemory(proj, m.id, "Bob");
    const chunks = gather(proj);
    expect(chunks.some((c) => c.kind === "decision" && c.text.includes("화요일"))).toBe(true);
    expect(chunks.some((c) => c.text.includes("확인 안 된"))).toBe(false);
    expect(chunks.some((c) => c.kind === "commit" && c.text.includes("상점 뼈대"))).toBe(true);
    expect(heuristicWiki("shop", chunks)).toContain("## 정해진 결정과 규칙");
  });

  it("answers with sources through the engine, and writes the wiki with a header", async () => {
    const seen: string[] = [];
    const brain = { kind: "api", complete: async (_s: string, m: Array<{ content: string }>) => (seen.push(m[0].content), "카드만 받습니다 [1]") } as unknown as Brain;
    const k = new KnowledgeStore({ dir: path.join(scratch, "kn"), brain });
    const a = await k.ask(proj, "결제 수단은?");
    expect(a.by).toBe("brain");
    expect(seen[0]).toContain("[1]");
    const w = await k.writeWiki(proj);
    expect(w.markdown).toMatch(/^<!-- devhub-wiki at=\d+ by=heuristic head=[0-9a-f]+ -->/);
    expect(k.status(proj).wikiBy).toBe("heuristic");
    expect(k.context(proj, "배포 요일")).toContain("화요일");
  });
});

describe("meeting minutes", () => {
  it("reads the engine's JSON and drops what is not there", () => {
    const m = parseMinutes('설명 {"title":"배포","decisions":["금요일 배포 금지"],"actions":[{"text":"시험 추가","owner":"Bob"}],"discussion":[{"point":"","who":[]}]}');
    expect(m?.decisions).toEqual(["금요일 배포 금지"]);
    expect(m?.actions[0]).toEqual({ text: "시험 추가", owner: "Bob", due: null, done: false });
    expect(m?.discussion).toEqual([]);
    expect(parseMinutes("JSON 없음")).toBeNull();
  });

  it("without an engine finds decisions, todos and questions by their wording", () => {
    const h = heuristicMinutes("배포", [
      { who: "Alice", kind: "person", text: "금요일에는 배포하지 않기로 했습니다. 시험은 누가 볼까요?", at: 1 },
      { who: "Codex", kind: "ai", text: "제가 시험을 추가하겠습니다.", at: 2 },
    ]);
    expect(h.decisions[0]).toContain("않기로");
    expect(h.actions[0]).toMatchObject({ owner: "Codex" });
    expect(h.questions[0]).toContain("누가");
  });

  it("saves md and json and turns decisions into team-memory proposals", async () => {
    const store = new MinutesStore({ brain: null });
    const m = await store.write({ root: proj, title: "결제 회의", talk: [{ who: "Alice", kind: "person", text: "쿠폰은 한 번에 하나만 쓰기로 결정했습니다.", at: 1 }, { who: "Bob", kind: "person", text: "제가 검사를 넣을게요.", at: 2 }], source: { kind: "text", ref: null } });
    expect(fs.existsSync(path.join(proj, ".devhub", "minutes", `${m.id}.md`))).toBe(true);
    expect(m.memoryProposals).toHaveLength(1);
    expect(readMemory(proj).find((e) => e.id === m.memoryProposals[0])?.state).toBe("proposed");
    expect(store.openActions(proj)).toHaveLength(1);
    store.setAction(proj, m.id, 0, true);
    expect(store.openActions(proj)).toHaveLength(0);
    expect(renderMinutesMd(store.get(proj, m.id)!)).toContain("- [x]");
  });
});

describe("preview helpers", () => {
  it("finds how to run a folder and serves it with the phone frame", async () => {
    const site = path.join(scratch, "site");
    fs.mkdirSync(site, { recursive: true });
    fs.writeFileSync(path.join(site, "index.html"), "<h1>hi</h1>");
    expect(detectCommand(site)).toEqual({ kind: "static", dir: path.join(site, "") });
    fs.writeFileSync(path.join(scratch, "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));
    expect(detectCommand(scratch)).toEqual({ kind: "npm", script: "dev" });
    const port = await freePort();
    const srv = await staticServer(site, port);
    try {
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("<h1>hi</h1>");
      expect((await fetch(`http://127.0.0.1:${port}/..%2f..%2fpackage.json`)).status).not.toBe(200);
      const frame = await (await fetch(`http://127.0.0.1:${port}/__devhub_frame?u=${encodeURIComponent(`http://127.0.0.1:${port}/`)}&w=390&h=844`)).text();
      expect(frame).toContain("width:390px");
      expect((await fetch(`http://127.0.0.1:${port}/__devhub_frame?u=${encodeURIComponent("https://example.com/")}`)).status).toBe(400);
    } finally {
      srv.close();
    }
  });
});

describe("insight routes on a running runner", () => {
  const config: RunnerConfig = {
    host: "127.0.0.1",
    port: 0,
    tunnelPort: 0,
    tunnelIdleMs: 60 * 60_000,
    tunnelMaxMs: 0,
    token: "test-token",
    cwdRoot: scratch,
    maxSessions: 4,
    historyBytes: 64 * 1024,
    compileTimeoutMs: 20_000,
    runTimeoutMaxMs: 30_000,
    outputCapBytes: 64 * 1024,
    allowedOrigins: [],
    webProxy: null,
    dashboardPath: "/control",
    hooks: false,
    dataDir: path.join(scratch, ".data"),
    notify: { webhook: null, telegramToken: null, telegramChatId: null, kakaoRestKey: null, kakaoClientSecret: null, kakaoTokenFile: path.join(scratch, "kakao.json"), digestMin: 0, events: [], linkUrl: null },
    supervisor: { enabled: false, defaultPolicy: "assist", intervalMs: 100_000, brain: "heuristic", brainModel: null, apiKey: null, cliTimeoutMs: 1000, notifyWebhook: null },
  };
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  const prev = { c: process.env.CLAUDE_CONFIG_DIR, x: process.env.CODEX_HOME };
  const auth = { authorization: "Bearer test-token", "content-type": "application/json" };
  const send = async (method: string, route: string, body?: unknown, extra: Record<string, string> = {}) => {
    const r = await fetch(`${base}${route}`, { method, headers: { ...auth, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };

  beforeAll(async () => {
    process.env.CLAUDE_CONFIG_DIR = claudeHome;
    process.env.CODEX_HOME = codexHome;
    runner = createRunnerServer(config);
    base = `http://127.0.0.1:${await runner.listen()}/runner`;
  });
  afterAll(async () => {
    await runner.close();
    process.env.CLAUDE_CONFIG_DIR = prev.c;
    process.env.CODEX_HOME = prev.x;
  });

  it("counts usage from this PC's transcripts and lets only a person set limits", async () => {
    writeTranscript("live", [line({ id: "z1", at: new Date().toISOString(), cwd: proj })]);
    const r = await send("POST", "/usage/scan");
    expect(r.status).toBe(200);
    expect(r.body.usage.today.messages).toBeGreaterThanOrEqual(1);
    expect(r.body.usage.byProject.some((p: { name: string }) => p.name === "shop")).toBe(true);
    expect((await send("POST", "/usage/limits", { weekUsd: 5 }, { "x-devhub-via": "mcp" })).status).toBe(400);
    const set = await send("POST", "/usage/limits", { weekUsd: 100, saver: true });
    expect(set.body.usage.limits).toMatchObject({ weekUsd: 100, saver: true });
    await send("POST", "/usage/limits", { saver: false });
  });

  it("searches and asks project knowledge", async () => {
    const s = await send("GET", `/knowledge/search?cwd=${encodeURIComponent(proj)}&q=${encodeURIComponent("배포 요일")}`);
    expect(s.body.hits.length).toBeGreaterThan(0);
    const a = await send("POST", "/knowledge/ask", { cwd: proj, question: "배포는 언제 하나요?" });
    expect(a.body.by).toBe("heuristic");
    expect(a.body.answer).toMatch(/배포/);
  });

  it("writes minutes from pasted text and the patrol sees their open action later", async () => {
    const m = await send("POST", "/minutes", { cwd: proj, from: "text", title: "주간 회의", text: "Alice: 다음 주부터 리뷰는 둘이 보기로 했습니다.\nClaude: 제가 규칙 파일을 고치겠습니다.\n이어서 시험도 보겠습니다." });
    expect(m.status).toBe(200);
    expect(m.body.minutes.participants).toEqual([{ name: "Alice", kind: "person" }, { name: "Claude", kind: "ai" }]);
    expect(m.body.minutes.actions[0].owner).toBe("Claude");
    const list = await send("GET", `/minutes?cwd=${encodeURIComponent(proj)}`);
    expect(list.body.open.length).toBeGreaterThan(0);
    const p = await send("POST", "/patrol/run");
    expect(Array.isArray(p.body.notes)).toBe(true);
    expect(p.body.notes.some((n: { text: string }) => n.text.includes("한도"))).toBe(false);
  });

  it("shares an approved skill to another project as a proposal", async () => {
    const other = path.join(scratch, "other");
    fs.mkdirSync(other, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: other, windowsHide: true });
    const prop = await send("POST", "/skills", { cwd: proj, name: "deploy-check", description: "배포 전에", content: "# 배포 전\n1. npm test\n", note: "처음" }, { "x-devhub-via": "mcp" });
    expect(prop.status).toBe(200);
    const ok = await send("POST", `/skills/deploy-check/v/1/approve`, { cwd: proj });
    expect(ok.status).toBe(200);
    const sh2 = await send("POST", "/skills/share", { from: proj, to: other, name: "deploy-check" });
    expect(sh2.status).toBe(200);
    expect(sh2.body.skill.versions[0].state).toBe("proposed");
    const usage = await send("GET", "/skills/usage");
    expect(usage.body.shared.some((s: { project: string; name: string }) => s.project === "other" && s.name === "deploy-check")).toBe(true);
  });
it("morning inbox: an AI report lands in the batch lane, only a person agrees, and a freeze leaves an alert to confirm", async () => {
    fs.writeFileSync(path.join(proj, "docs", "deploy.md"), "# 배포\n\n배포는 금요일에 하지 않습니다. 배포 전 npm test와 lint를 돌립니다.\n");
    const made = await send("POST", "/reports", { cwd: proj, paths: ["docs/deploy.md"], title: "docs: 배포 전 lint", who: "Claude" }, { "x-devhub-via": "mcp" });
    expect(made.status).toBe(200);
    expect(made.body.report.owner).toBe("Alice");
    const inbox = await send("GET", "/inbox");
    const item = inbox.body.items.find((i: { report: { id: string } }) => i.report.id === made.body.report.id);
    expect(item.lane).toBe("quick");
    const pick = { items: [{ root: item.root, id: item.report.id }] };
    expect((await send("POST", "/inbox/approve", pick, { "x-devhub-via": "mcp" })).status).toBe(400);
    const ok = await send("POST", "/inbox/approve", pick);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.done).toEqual([item.report.id]);
    // Already agreed: asking again is skipped, not counted twice.
    expect((await send("POST", "/inbox/approve", pick)).body.skipped[0].why).toMatch(/검토 중이 아님|이미 동의함/);
    const score = await send("GET", "/scorecard");
    expect(score.body.rows.find((r: { author: string }) => r.author === "AI · Claude")).toMatchObject({ kind: "ai", reports: 1, approvedFirstTime: 1 });

    await send("POST", "/control/freeze", { reason: "점검" });
    await new Promise((r) => setTimeout(r, 50));
    const alerts = (await send("GET", "/inbox")).body.alerts;
    expect(alerts[0]).toMatchObject({ level: "high", sends: [] });
    expect(alerts[0].text).toMatch(/전체 멈춤: 점검/);
    expect((await send("POST", "/alerts/ack", { id: "all" }, { "x-devhub-via": "mcp" })).status).toBe(400);
    expect((await send("POST", "/alerts/ack", { id: "all" })).body.acked).toBe(1);
    await send("POST", "/control/resume", {});
  });
});

