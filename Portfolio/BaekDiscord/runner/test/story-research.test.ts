import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StoryStore, contributorOf, fieldOf, moduleOf, parseCommits } from "../src/story.js";
import { ResearchStore, abstractOf, checkClaims, cleanQuery, keyTerms, normalizePlan, planHeuristic, researchMarkdown, type Fetch } from "../src/research.js";
import type { Brain } from "../src/supervisor/brain.js";
import type { ResearchRun, ResearchSource } from "../src/protocol.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-story-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

function repo(): string {
  const dir = path.join(scratch, "mono");
  fs.mkdirSync(dir, { recursive: true });
  const sh = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8", windowsHide: true });
  sh("init", "-q", "-b", "main");
  sh("config", "user.name", "Alice");
  sh("config", "user.email", "alice@example.com");
  sh("config", "core.autocrlf", "false");
  const commit = (who: string, msg: string, files: Record<string, string>, when: string) => {
    for (const [f, t] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), t);
    }
    sh("add", "-A");
    execFileSync("git", ["-c", `user.name=${who}`, "-c", "user.email=x@example.com", "commit", "-q", "-m", msg], { cwd: dir, windowsHide: true, env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } });
  };
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join("\n") + "\n";
  commit("Alice", "feat: 결제 화면\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>", { "shop/web/components/pay.tsx": lines(40), "shop/README.md": "# 가게\n" }, "2026-11-02T10:00:00Z");
  commit("Bob", "feat: 결제 서버", { "shop/server/pay.ts": lines(30), "shop/test/pay.test.ts": lines(10) }, "2026-11-10T10:00:00Z");
  commit("Alice", "fix: 할인율 범위 검사", { "shop/server/pay.ts": lines(32) }, "2026-11-20T10:00:00Z");
  commit("Alice", "chore: 다른 프로젝트", { "other/x.ts": lines(5) }, "2026-11-21T10:00:00Z");
  return dir;
}

describe("project story and contribution tree", () => {
  const mono = repo();
  const shop = path.join(mono, "shop");

  it("classifies files into fields and folders, and AI co-authors by name only", () => {
    expect(fieldOf("web/components/pay.tsx")).toBe("화면·프런트엔드");
    expect(fieldOf("runner/test/a.test.ts")).toBe("시험·품질");
    expect(fieldOf("runner/src/server.ts")).toBe("서버·백엔드");
    expect(fieldOf("docs/plan.md")).toBe("문서·기획");
    expect(moduleOf("web/components/control/a.tsx")).toBe("web/components");
    expect(moduleOf("README.md")).toBe("(최상위)");
    expect(contributorOf("Claude Opus 5.5 <noreply@anthropic.com>")).toEqual({ who: "AI · Claude", kind: "ai" });
    expect(contributorOf("Bob <bob@example.com>")).toEqual({ who: "Bob", kind: "person" });
    const c = parseCommits("\x1eabc\x1f1700000000\x1fAlice\x1fs\x1fClaude <n@a.com>\x1f\n3\t1\tweb/{old => new}/a.tsx\n-\t-\timg.png\n5\t0\tpackage-lock.json\n", "/r");
    expect(c[0].files.map((f) => f.path)).toEqual(["web/new/a.tsx", "img.png"]);
    expect(JSON.stringify(c)).not.toContain("@");
  });

  it("a folder inside a bigger repository is its own story; the person's share and AI help are counted", () => {
    const store = new StoryStore({ brain: null, authorOf: () => "Alice" });
    const { report } = store.build([shop]);
    expect(report.summary.commits).toBe(3);
    expect(report.summary.mineCommits).toBe(2);
    expect(report.summary.withAi).toBe(1);
    const labels = report.tree.children.map((c) => c.label);
    expect(labels).toEqual(expect.arrayContaining(["화면·프런트엔드", "서버·백엔드", "시험·품질"]));
    const server = report.tree.children.find((c) => c.label === "서버·백엔드")!;
    expect(server.shares.map((s) => s.who).sort()).toEqual(["Alice", "Bob"]);
    expect(server.children[0].label).toBe("server");
    expect(server.children[0].children[0].label).toBe("pay.ts");
    const ui = report.tree.children.find((c) => c.label === "화면·프런트엔드")!;
    expect(ui.mine.withAi).toBe(1);
    expect(report.collabs).toEqual(expect.arrayContaining([expect.objectContaining({ how: "coauthored", count: 1 }), expect.objectContaining({ how: "same-module" })]));
    expect(report.chapters.length).toBeGreaterThanOrEqual(1);
    expect(report.chapters.map((c) => c.text).join(" ")).toContain("Alice");
    // Another person's view of the same history.
    expect(store.build([shop], { person: "Bob" }).report.summary.mineCommits).toBe(1);
  });

  it("writes the story with the model and drops commits it made up", async () => {
    const brain: Brain = {
      kind: "claude-cli",
      model: null,
      complete: async () => JSON.stringify({ opening: "결제를 만든 이야기.", chapters: [{ title: "결제의 시작", text: "Alice가 Claude와 결제 화면을 만들었다 (deadbee). 이어서 서버를 다졌다.", refs: ["deadbee"] }], closing: "다음은 환불." }),
      judge: async () => null,
    } as unknown as Brain;
    const store = new StoryStore({ brain, authorOf: () => "Alice" });
    const out = await store.write([shop], { saveTo: path.join(shop, ".devhub", "story.md") });
    expect(out.report.storyBy).toBe("brain");
    expect(out.report.chapters[0].title).toBe("결제의 시작");
    expect(out.report.chapters[0].text).not.toContain("deadbee");
    expect(out.report.chapters[0].refs).toEqual([]);
    expect(fs.readFileSync(path.join(shop, ".devhub", "story.md"), "utf8")).toContain("## 기여 나무");
  });
});

const src = (n: number, title: string, snippet: string): ResearchSource => ({ n, url: `https://x/${n}`, title, origin: "github", snippet, at: null, weight: null, score: 1, questions: ["q1"] });

describe("purpose research", () => {
  it("plans from templates without a model and keeps personal data out of queries", () => {
    expect(keyTerms("AI 코딩 에이전트 여러 개를 사람이 검토하고 승인하는 관제 도구")).toEqual(expect.arrayContaining(["에이전트", "관제"]));
    const p = planHeuristic("Claude Code 에이전트 관제와 변경 승인");
    expect(p.questions.map((q) => q.kind)).toEqual(["local", "similar", "tech", "paper", "risk", "users"]);
    expect(cleanQuery("메일 a.b@example.com 경로 C:\\Users\\me\\x 토큰")).toBe("메일 경로 토큰");
    expect(abstractOf({ agents: [1], Coding: [0] })).toBe("Coding agents");
    expect(normalizePlan({ questions: [{ text: "비슷한 도구?", kind: "similar", queries: ["agent dashboard"] }] }, "x")!.questions[0].kind).toBe("local");
  });

  it("marks claims whose citation is missing or unrelated", () => {
    const sources = [src(1, "vibe-kanban", "kanban board for coding agents with git worktrees")];
    const c = checkClaims(
      [
        { text: "vibe-kanban runs coding agents in git worktrees", cites: [1] },
        { text: "가격은 월 50달러다", cites: [1] },
        { text: "출처가 없는 주장", cites: [] },
        { text: "vibe-kanban runs coding agents", cites: [1, 9] },
      ],
      sources,
    );
    expect(c.map((x) => x.check)).toEqual(["ok", "weak", "none", "weak"]);
    expect(c[3].cites).toEqual([1]);
  });

  it("gathers by question kind, records failing sources, writes checked answers and marks new sources on a re-run", async () => {
    const calls: string[] = [];
    let gh = 0;
    const f: Fetch = async (url) => {
      calls.push(url);
      const body = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
      if (url.includes("api.github.com")) {
        gh++;
        return body({ items: [{ html_url: "https://github.com/a/agent-board", full_name: "a/agent-board", description: "dashboard to review coding agent changes", stargazers_count: 900 }, ...(gh >= 2 ? [{ html_url: "https://github.com/b/new-board", full_name: "b/new-board", description: "new coding agent review dashboard", stargazers_count: 5 }] : [])] });
      }
      if (url.includes("openalex")) return body({ results: [{ id: "https://openalex.org/W1", title: "Human review of AI generated code changes", publication_year: 2025, cited_by_count: 40, abstract_inverted_index: { Human: [0], review: [1], improves: [2], agent: [3], code: [4] } }] });
      if (url.includes("arxiv")) return new Response("<feed><entry><id>http://arxiv.org/abs/1</id><title>Agent code review study</title><summary>Coding agents review changes.</summary><published>2026-01-01T00:00:00Z</published></entry></feed>", { status: 200 });
      if (url.includes("hn.algolia")) return new Response("busy", { status: 503 });
      if (url.includes("wikipedia")) return body({ query: { search: [{ title: "Code review", snippet: "<b>Code review</b> is a software quality assurance activity", timestamp: "2026-01-01T00:00:00Z" }] } });
      if (url.includes("npmjs")) return body({ objects: [] });
      throw new Error("unexpected " + url);
    };
    const prompts: string[] = [];
    const brain = {
      kind: "api",
      model: "m",
      judge: async () => null,
      complete: async (system: string, msgs: Array<{ content: string }>) => {
        prompts.push(msgs[0].content);
        if (system.includes("리서치 설계자"))
          return JSON.stringify({ questions: [{ text: "우리 코드에 승인 흐름이 있나?", kind: "local", why: "", queries: ["승인 흐름"] }, { text: "비슷한 도구는?", kind: "similar", why: "", queries: ["coding agent review dashboard"] }, { text: "근거 연구는?", kind: "paper", why: "", queries: ["human review AI code"] }], assumptions: [] });
        return JSON.stringify({ summary: "요약", answers: [{ question: "q2", claims: [{ text: "agent-board is a dashboard to review coding agent changes", cites: [1] }, { text: "아무 근거 없는 말", cites: [] }], confidence: "high", gaps: [] }], contradictions: [], nextActions: ["승인 화면 비교"] });
      },
    } as unknown as Brain;
    const rs = new ResearchStore({
      dir: path.join(scratch, "research"),
      brain,
      fetch: f,
      local: () => ({ own: [{ id: "c1", kind: "doc", ref: "docs/review.md", title: "변경 보고서", text: "사람이 승인해야 커밋된다", at: 1, score: 2 }], others: [] }),
      context: () => "프로젝트: shop",
      webSearch: async () => [{ url: "https://web/1", title: "web", origin: "web", snippet: "coding agent review", at: null, weight: null }],
    });
    const wait = async (id: string) => {
      for (let i = 0; i < 200 && rs.get(id)!.state === "running"; i++) await new Promise((r) => setTimeout(r, 10));
      return rs.get(id)!;
    };
    const run = await wait(rs.start({ purpose: "AI 코딩 에이전트 변경을 사람이 승인하는 관제 도구", root: null, depth: "quick" }).id);
    expect(run.state).toBe("done");
    expect(run.by).toBe("brain");
    expect(prompts[0]).toContain("프로젝트: shop");
    expect(run.sources.some((s) => s.origin === "project")).toBe(true);
    expect(run.sources.some((s) => s.origin === "openalex")).toBe(true);
    // quick never calls the web search; the failing source is recorded, not hidden.
    expect(run.sources.some((s) => s.origin === "web")).toBe(false);
    expect(run.failures.some((x) => x.origin === "hn")).toBe(true);
    const a2 = run.answers.find((a) => a.question === "q2")!;
    expect(a2.claims.map((c) => c.check)).toEqual(["ok", "none"]);
    // Claimed "high" with one unsupported claim of two and few sources: lowered.
    expect(a2.confidence).not.toBe("high");
    expect(researchMarkdown(run)).toContain("(근거 없음)");
    const again = await wait(rs.start({ purpose: run.purpose, root: null, depth: "deep", previous: run.id }).id);
    expect(again.sources.find((s) => s.url.includes("new-board"))?.isNew).toBe(true);
    expect(again.sources.find((s) => s.url.includes("agent-board"))?.isNew).toBe(false);
    expect(again.sources.some((s) => s.origin === "web")).toBe(true);
    // Saved: a new store sees both runs.
    expect(new ResearchStore({ dir: path.join(scratch, "research"), brain: null, local: () => ({ own: [], others: [] }), context: () => "" }).list()).toHaveLength(2);
    const r: ResearchRun = again;
    expect(r.questions.length).toBe(3);
  });
});
