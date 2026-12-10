import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PmDecision, WorkLogEntry } from "../src/protocol.js";
import { BRIEF_TEMPLATE, consultPrompt, extractConsult, findPmRoot, initBrief, listDecisionLines, mergePlan, parsePlan, parseReview, parseSynth, readPlan, renderPlan, reviewPrompt, writeDecision, writePlan } from "../src/pm.js";
import { PmManager, pmScope, type PmDeps } from "../src/pmmanager.js";
import type { Brain } from "../src/supervisor/brain.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-pm-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const NOW = Date.parse("2026-11-28T03:00:00Z");

function project(name: string): string {
  const root = path.join(scratch, name);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  initBrief(root, "# 방향\n\n## 목표\n- 결제 오류 줄이기\n\n## 하지 않기\n- 결제 업체 바꾸기\n");
  return root;
}

const entry = (over: Partial<WorkLogEntry> = {}): WorkLogEntry => ({
  id: "e1",
  name: "환불 계산 수정",
  preset: "claude-print",
  cwd: "/p",
  goal: "환불 금액이 맞는다",
  prompt: null,
  startedAt: NOW - 60_000,
  endedAt: NOW,
  status: "exited",
  exitCode: 0,
  bytes: 0,
  tail: ["고쳤습니다", "테스트 통과"],
  git: { branch: "main", insertions: 4, deletions: 1, files: ["src/refund.ts"] },
  summary: "환불 계산을 고침",
  summarySource: "heuristic",
  ...over,
});

describe("PM files", () => {
  it("finds the project by its brief, and starts one from a template without overwriting", () => {
    const root = project("p1");
    expect(findPmRoot(path.join(root, "src"), scratch)).toBe(root);
    expect(findPmRoot(scratch, scratch)).toBeNull();
    const fresh = path.join(scratch, "fresh");
    fs.mkdirSync(fresh);
    initBrief(fresh);
    expect(fs.readFileSync(path.join(fresh, ".devhub", "brief.md"), "utf8")).toBe(BRIEF_TEMPLATE);
    fs.writeFileSync(path.join(fresh, ".devhub", "brief.md"), "mine");
    initBrief(fresh);
    expect(fs.readFileSync(path.join(fresh, ".devhub", "brief.md"), "utf8")).toBe("mine");
  });

  it("reads and writes the plan as a checklist a person can edit", () => {
    const tasks = parsePlan("# 계획\n\n- [x] 로그인 고치기\n- [~] 환불 계산 (세션 abc123)\n- [ ] 영수증 메일\n- [-] 다크 모드\n그냥 메모\n* [X] 별표도 됨\n");
    expect(tasks).toEqual([
      { title: "로그인 고치기", status: "done", sessionId: null },
      { title: "환불 계산", status: "doing", sessionId: "abc123" },
      { title: "영수증 메일", status: "todo", sessionId: null },
      { title: "다크 모드", status: "dropped", sessionId: null },
      { title: "별표도 됨", status: "done", sessionId: null },
    ]);
    expect(parsePlan(renderPlan(tasks, "결제 쪽 마무리 중", NOW))).toEqual(tasks);
    expect(renderPlan(tasks, "결제 쪽 마무리 중", NOW)).toContain("> 결제 쪽 마무리 중");
  });

  it("keeps a task's session when the PM rewrites the plan", () => {
    const prev = [{ title: "환불 계산", status: "doing" as const, sessionId: "s1" }];
    expect(mergePlan(prev, [{ title: "환불 계산", status: "done" }, { title: "새 일", status: "todo" }])).toEqual([
      { title: "환불 계산", status: "done", sessionId: "s1" },
      { title: "새 일", status: "todo" },
    ]);
  });

  it("writes a decision record and lists it for later reviews", () => {
    const root = project("p2");
    const d: PmDecision = { id: "d1", createdAt: NOW, question: "환불은 동기로? 비동기로?", why: "결제 응답이 느림", opinions: [{ reviewer: "codex", sessionId: "x", status: "done", answer: "추천: 비동기" }], status: "ready", options: ["동기", "비동기 큐"], recommended: 1, summary: "둘 다 비동기 쪽", chosen: null };
    const rel = writeDecision(root, d, "비동기 큐", "kim", NOW);
    expect(rel).toMatch(/^\.devhub\/decisions\/2026-11-28-.+\.md$/);
    const text = fs.readFileSync(path.join(root, rel), "utf8");
    expect(text).toContain("## 결정\n\n비동기 큐");
    expect(text).toContain("2. 비동기 큐 (PM 추천)");
    expect(text).toContain("## Codex 의견");
    expect(writeDecision(root, d, "동기", "kim", NOW)).not.toBe(rel);
    expect(listDecisionLines(root)[0]).toMatch(/^2026-11-28 환불은 동기로\? 비동기로\? → /);
  });
});

describe("PM prompts and answers", () => {
  it("puts the brief, the plan and the finished session into the review prompt", () => {
    const p = reviewPrompt({ brief: "## 목표\n- 결제", tasks: [{ title: "환불", status: "doing" }], decisions: ["2026-11-01 큐 → 비동기"], handoffContext: "", entry: entry({ tail: ["token=sk-abcdefghijklmnop1234"] }), running: [], openProposals: [], pendingDecisions: [] });
    expect(p).toContain("## 프로젝트 방향");
    expect(p).toContain("- [doing] 환불");
    expect(p).toContain("이름: 환불 계산 수정 · 결과: exited (코드 0)");
    expect(p).not.toContain("sk-abcdefghijklmnop1234");
    expect(reviewPrompt({ brief: "b", tasks: [], decisions: [], handoffContext: "", entry: null, running: [], openProposals: [], pendingDecisions: [] })).toContain("사람이 검토를 요청함");
  });

  it("reads the PM's JSON and drops what is malformed", () => {
    const r = parseReview('설명 {"note":"환불 끝","plan":[{"title":"환불","status":"done"},{"title":"","status":"todo"},{"title":"메일","status":"weird"}],"next":{"reason":"다음 순서","name":"영수증 메일","goal":"메일이 간다","prompt":"목표: ...","preset":"rm -rf"},"decision":{"question":"메일 업체?","why":"비용"},"ask_user":""} 끝');
    expect(r).toEqual({
      note: "환불 끝",
      plan: [
        { title: "환불", status: "done" },
        { title: "메일", status: "todo" },
      ],
      next: { reason: "다음 순서", name: "영수증 메일", goal: "메일이 간다", prompt: "목표: ...", preset: "claude-print", allow: [] },
      decision: { question: "메일 업체?", why: "비용" },
      askUser: null,
      memory: [],
    });
    // Commands the task needs: kept when exact and harmless, at most three, never for Codex.
    const withAllow = parseReview(JSON.stringify({ next: { name: "테스트", prompt: "p", preset: "claude-print", allow: ["node --test api/x.test.js", "npm test && npm publish", "rm -rf dist", "npm run a", "npm run b"] } }));
    expect(withAllow?.next?.allow).toEqual(["node --test api/x.test.js", "npm run a", "npm run b"]);
    expect(parseReview(JSON.stringify({ next: { name: "검토", prompt: "p", preset: "codex-exec", allow: ["npm test"] } }))?.next?.allow).toEqual([]);
    expect(parseReview("no json")).toBeNull();
    expect(parseReview('{"next":{"name":"x"}}')?.next).toBeNull();
  });

  it("asks the consulted AIs for a fixed answer block and reads it back", () => {
    const p = consultPrompt("큐를 쓸까?", "느림", "## 목표", [], []);
    expect(p).toContain("CONSULT_BEGIN\n추천:");
    expect(extractConsult("생각...\nCONSULT_BEGIN\n추천: 큐\n이유: 느림\nCONSULT_END\n[runner] process exited")).toBe("추천: 큐\n이유: 느림");
    // The prompt itself (echoed) has the block too; the answer is the last one.
    expect(extractConsult(`${p}\n...\nCONSULT_BEGIN\n추천: 아니오\nCONSULT_END`)).toBe("추천: 아니오");
    expect(extractConsult("[runner] > 질문\n그냥 답만 함")).toBe("그냥 답만 함");
    expect(parseSynth('{"options":["a","b"],"recommended":1,"summary":"s"}')).toEqual({ options: ["a", "b"], recommended: 1, summary: "s" });
    expect(parseSynth('{"options":["a"],"recommended":5,"summary":"s"}')?.recommended).toBeNull();
  });
});

class FakeBrain implements Brain {
  kind = "api" as const;
  model = "fake";
  calls: string[] = [];
  constructor(private answers: string[]) {}
  async complete(_system: string, messages: { content: string }[]): Promise<string | null> {
    this.calls.push(messages[0].content);
    return this.answers.shift() ?? null;
  }
  async judge(): Promise<null> {
    return null;
  }
}

function deps(brain: Brain, over: Partial<PmDeps> = {}) {
  const notes: string[] = [];
  const consults: Array<{ reviewer: string; decisionId: string }> = [];
  const d: PmDeps = {
    brain,
    file: null,
    handoffContext: () => "",
    running: () => [],
    consult: (_root, reviewer, _prompt, decisionId) => {
      consults.push({ reviewer, decisionId });
      return `c-${reviewer}`;
    },
    notify: (_root, text) => notes.push(text),
    changed: () => {},
    log: () => {},
    now: () => NOW,
    ...over,
  };
  return { d, notes, consults };
}

describe("PM manager", () => {
  it("after a session ends: updates the plan, proposes the next task, raises a decision", async () => {
    const root = project("m1");
    const brain = new FakeBrain([
      JSON.stringify({ note: "환불 끝, 메일 차례", plan: [{ title: "환불 계산 수정", status: "done" }, { title: "영수증 메일", status: "todo" }], next: { reason: "계획 순서", name: "영수증 메일", goal: "메일 발송", prompt: "목표: 메일", preset: "claude-print" }, decision: { question: "메일 업체는?", why: "비용 차이" }, ask_user: null }),
    ]);
    const { d, notes } = deps(brain);
    const pm = new PmManager(d);
    await pm.review(root, entry());
    const p = pm.project(root);
    expect(p.note).toBe("환불 끝, 메일 차례");
    expect(readPlan(root).map((t) => [t.title, t.status])).toEqual([
      ["환불 계산 수정", "done"],
      ["영수증 메일", "todo"],
    ]);
    expect(p.proposals).toMatchObject([{ name: "영수증 메일", status: "open", preset: "claude-print" }]);
    expect(p.decisions).toMatchObject([{ question: "메일 업체는?", status: "ready" }]);
    expect(notes[0]).toContain("다음 작업 제안: 영수증 메일");
    expect(brain.calls[0]).toContain("결제 오류 줄이기");

    // The open proposal is in plan.md for the team, and never reads back as a task.
    const planText = fs.readFileSync(path.join(root, ".devhub", "plan.md"), "utf8");
    expect(planText).toContain("## 제안됨");
    expect(planText).toContain("- 제안: 영수증 메일 — 계획 순서");
    expect(readPlan(root)).toHaveLength(2);
    // Starting it marks the task as being worked on.
    pm.started(root, p.proposals[0].id, "sess1");
    expect(fs.readFileSync(path.join(root, ".devhub", "plan.md"), "utf8")).not.toContain("## 제안됨");
    expect(readPlan(root).find((t) => t.title === "영수증 메일")).toEqual({ title: "영수증 메일", status: "doing", sessionId: "sess1" });
    expect(() => pm.started(root, p.proposals[0].id, "again")).toThrow(/이미/);
  });

  it("charges its own judgment calls to the project", async () => {
    const root = project("m-cost");
    const seen: string[] = [];
    let pm: PmManager;
    const brain: Brain = {
      kind: "claude-cli",
      model: null,
      judge: async () => null,
      complete: async () => {
        // what the runner's usage counter does: charge the call to whichever project it was for
        const scope = pmScope.getStore();
        if (scope) {
          seen.push(scope.root);
          pm.addUsage(scope.root, 1000, 200);
        }
        return JSON.stringify({ note: "괜찮음", plan: [], next: null, decision: null, ask_user: null });
      },
    };
    pm = new PmManager(deps(brain).d);
    await pm.review(root, entry());
    pm.addUsage(root, 500, 100, 0.12);
    expect(seen).toEqual([root]);
    expect(pm.project(root).usage).toMatchObject({ calls: 2, inputTokens: 1500, outputTokens: 300, costUsd: 0.12 });
    expect(pmScope.getStore()).toBeUndefined();
  });

  it("without a judgment engine it says so instead of guessing", async () => {
    const root = project("m2");
    const { d } = deps({ kind: "heuristic", model: null, complete: async () => null, judge: async () => null });
    const pm = new PmManager(d);
    await pm.review(root, null);
    expect(pm.project(root).error).toMatch(/판단 엔진/);
  });

  it("asks two AIs, sums up their opinions, and records what the person chose", async () => {
    const root = project("m3");
    const brain = new FakeBrain([
      JSON.stringify({ options: ["동기 처리", "비동기 큐"], recommended: 1, summary: "둘 다 큐를 권함" }),
      JSON.stringify({ note: "결정 반영", plan: [], next: null, decision: null }),
    ]);
    const { d, consults, notes } = deps(brain);
    const pm = new PmManager(d);
    const dec = pm.ask(root, { question: "환불을 큐로 돌릴까?", why: "응답 지연" });
    expect(consults.map((c) => c.reviewer)).toEqual(["claude", "codex"]);
    expect(pm.project(root).decisions[0].status).toBe("consulting");
    expect(() => pm.decide(root, dec.id, "x", "kim")).toThrow(/모으는 중/);

    await pm.consulted(dec.id, "c-claude", "CONSULT_BEGIN\n추천: 큐\nCONSULT_END", true);
    expect(pm.project(root).decisions[0].status).toBe("consulting");
    await pm.consulted(dec.id, "c-codex", "CONSULT_BEGIN\n추천: 큐, 재시도 포함\nCONSULT_END", true);
    const ready = pm.project(root).decisions[0];
    expect(ready).toMatchObject({ status: "ready", options: ["동기 처리", "비동기 큐"], recommended: 1, summary: "둘 다 큐를 권함" });
    expect(ready.opinions.map((o) => o.answer)).toEqual(["추천: 큐", "추천: 큐, 재시도 포함"]);
    expect(notes.at(-1)).toContain("PM 추천: 비동기 큐");

    const done = pm.decide(root, dec.id, "비동기 큐", "kim");
    expect(done.status).toBe("decided");
    expect(fs.readFileSync(path.join(root, done.file!), "utf8")).toContain("## 결정\n\n비동기 큐");
    await new Promise((r) => setTimeout(r, 20));
    // The PM plans again with the decision in mind.
    expect(brain.calls.at(-1)).toContain("환불을 큐로 돌릴까? → 비동기 큐");
  });

  it("needs at least one AI CLI to ask", () => {
    const root = project("m4");
    const { d } = deps(new FakeBrain([]), { consult: () => null });
    expect(() => new PmManager(d).ask(root, { question: "q" })).toThrow(/CLI/);
  });

  it("keeps proposals and decisions across a restart; a consultation in flight comes back as ready", async () => {
    const root = project("m5");
    const file = path.join(scratch, "pm.json");
    const { d } = deps(new FakeBrain([JSON.stringify({ note: "n", plan: [], next: { name: "다음", goal: "g", prompt: "p", preset: "claude" }, decision: null })]), { file });
    const pm = new PmManager(d);
    await pm.review(root, null);
    pm.ask(root, { question: "q?" });
    const again = new PmManager({ ...d, file });
    const p = again.project(root);
    expect(p.proposals[0]).toMatchObject({ name: "다음", status: "open", preset: "claude" });
    expect(p.decisions[0]).toMatchObject({ question: "q?", status: "ready" });
    expect(p.decisions[0].opinions.every((o) => o.status === "failed")).toBe(true);
  });

  it("runs one review at a time and catches up on one asked for meanwhile", async () => {
    const root = project("m6");
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    const brain: Brain = {
      kind: "api",
      model: "x",
      judge: async () => null,
      complete: async () => {
        calls++;
        if (calls === 1) await gate;
        return JSON.stringify({ note: `n${calls}`, plan: [], next: null, decision: null });
      },
    };
    const pm = new PmManager(deps(brain).d);
    const first = pm.review(root, null);
    expect(pm.project(root).reviewing).toBe(true);
    void pm.review(root, entry());
    void pm.review(root, entry());
    release();
    await first;
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toBe(2);
    expect(pm.project(root).note).toBe("n2");
  });
});

describe("plan file", () => {
  it("is written next to the brief", () => {
    const root = project("pf");
    writePlan(root, [{ title: "a", status: "todo" }], null, NOW);
    expect(fs.existsSync(path.join(root, ".devhub", "plan.md"))).toBe(true);
  });
});
