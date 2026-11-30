import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addRecord, buildRoster, route, topEstimate, type RecordBook } from "../src/crew.js";
import { assign, extractResult, newTask, parsePlan, readBoard, reviewTask, taskPrompt, withReviews } from "../src/board.js";
import { CrewManager } from "../src/crewmanager.js";
import { normalizeBase, probeLocal, runLocal } from "../src/localmodel.js";
import type { Brain } from "../src/supervisor/brain.js";
import type { CrewMember, CrewTask, WorkLogEntry } from "../src/protocol.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-crew-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
let n = 0;
const project = () => {
  const p = path.join(scratch, `p${n++}`);
  fs.mkdirSync(p, { recursive: true });
  return p;
};
const full = (local = true) => buildRoster({ claude: true, codex: true, local: local ? { endpoint: "http://127.0.0.1:11434/v1", model: "qwen3" } : null });
const book = (): RecordBook => new Map();
const first = (role: CrewTask["role"], risk: CrewTask["risk"], roster: CrewMember[], b = book(), checkedVendors?: string[]) => route({ role, risk }, roster, b, { checkedVendors })[0];

describe("routing: the cheapest member fit for the role", () => {
  it("summaries and sorting go to the free local model, docs to the cheap Claude, risky code to a strong model", () => {
    const r = full();
    expect(first("summarize", "low", r).member).toBe("local");
    expect(first("triage", "low", r).member).toBe("local");
    expect(first("docs", "low", r).member).toBe("claude-light");
    expect(first("code", "low", r).member).toBe("codex");
    expect(first("code", "high", r).why).toContain("위험한 작업이라 강한 모델");
    // Without a local model, a summary goes to the cheap Claude, not the paste-in web LLM (a person's time counts).
    expect(first("summarize", "low", full(false)).member).toBe("claude-light");
  });

  it("never gives work that writes files to a read-only member", () => {
    const r = full();
    for (const role of ["code", "test", "docs"] as const) for (const c of route({ role, risk: "low" }, r, book())) expect(r.find((m) => m.id === c.member)?.writes).toBe(true);
  });

  it("a review goes to a different vendor than the work it checks", () => {
    const r = full();
    expect(r.find((m) => m.id === first("review", "low", r, book(), ["openai"]).member)?.vendor).toBe("anthropic");
    expect(r.find((m) => m.id === first("review", "low", r, book(), ["anthropic"]).member)?.vendor).toBe("openai");
    expect(first("review", "low", r, book(), ["anthropic"]).why).toContain("다른 회사");
  });

  it("passes over a cheap member that keeps failing at a role, and learns real costs", () => {
    const r = full();
    const b = book();
    addRecord(b, "claude-light", "docs", false, 0.03);
    addRecord(b, "claude-light", "docs", false, 0.03);
    const c = first("docs", "low", r, b);
    expect(c.member).not.toBe("claude-light");
    expect(c.why).toContain("실패가 잦아 한 단계 올림");
    const b2 = book();
    addRecord(b2, "codex", "code", true, 0.9);
    addRecord(b2, "codex", "code", true, 1.1);
    // Codex turned out dearer than the strong Claude estimate for code: the order follows what it really cost.
    expect(first("code", "low", r, b2).member).toBe("claude-strong");
  });

  it("returns nobody when no member can take the role, and compares with the strongest", () => {
    const none = buildRoster({ claude: false, codex: false, local: null });
    expect(route({ role: "code", risk: "low" }, none, book())).toEqual([]);
    expect(topEstimate("code", full(), book())).toBe(0.5);
    expect(topEstimate("summarize", full(), book())).toBe(0.04);
  });
});

describe("splitting a goal", () => {
  const answer = JSON.stringify({
    tasks: [
      { title: "현재 환불 코드 조사", role: "research", detail: "api/refund.js 읽기", done: "정리", deps: [], risk: "low" },
      { title: "회차 제한 넣기", role: "code", detail: "refundWithCap에 회차 인자", done: "4번째 거부", deps: [0], risk: "high" },
      { title: "테스트", role: "test", detail: "node:test", done: "통과", deps: [1], risk: "low", allow: ["node --test api/refund.test.js", "rm -rf x"] },
      { title: "문서", role: "docs", detail: "README", done: "설명", deps: [1, 7], risk: "low" },
      { title: "", role: "code" },
      { title: "이상한 역할", role: "deploy" },
    ],
  });

  it("reads the planner's tasks, drops malformed ones, keeps deps that point backwards", () => {
    const t = parsePlan(`설명 ${answer} 끝`)!;
    expect(t.map((x) => x.title)).toEqual(["현재 환불 코드 조사", "회차 제한 넣기", "테스트", "문서"]);
    expect(t[1].deps).toEqual([t[0].id]);
    expect(t[3].deps).toEqual([t[1].id]);
    expect(t[2].allow).toEqual(["node --test api/refund.test.js"]);
    expect(parsePlan("no json")).toBeNull();
  });

  it("puts a review after risky code, and what waited for the code now waits for the review too", () => {
    const tasks = withReviews(parsePlan(answer)!.map((p) => newTask(p)), (c) => reviewTask(c));
    expect(tasks.map((t) => t.role)).toEqual(["research", "code", "review", "test", "docs"]);
    const [, code, review, test] = tasks;
    expect(review.deps).toEqual([code.id]);
    expect(review.auto).toBe(true);
    expect(test.deps).toEqual([code.id, review.id]);
    const routed = assign(tasks, full(), book());
    expect(routed.every((t) => t.assignee)).toBe(true);
  });
});

describe("what a member gets and gives back", () => {
  it("passes the results of earlier tasks and what others are doing", () => {
    const a = { ...newTask({ id: "a", title: "조사", role: "research", detail: "d", done: "", deps: [], risk: "low" }), status: "done" as const, by: "local", result: "refund.js에 회차 개념 없음" };
    const b = { ...newTask({ id: "b", title: "구현", role: "code", detail: "회차 넣기", done: "4번째 거부", deps: ["a"], risk: "high" }), assignee: "claude-strong" };
    const c = { ...newTask({ id: "c", title: "문서", role: "docs", detail: "x", done: "", deps: [], risk: "low" }), assignee: "claude-light" };
    const p = taskPrompt("환불 회차 제한", b, [a, b, c], full());
    expect(p).toContain("[로컬 모델 (qwen3)] 조사: refund.js에 회차 개념 없음");
    expect(p).toContain("- 문서 (Claude Haiku, todo)");
    expect(p).toContain("RESULT:");
    expect(taskPrompt("g", c, [a, b, c], full(), true)).toContain("프로젝트 파일을 볼 수 없습니다");
  });

  it("reads RESULT and VERDICT, and ignores the instruction a CLI printed back", () => {
    const echo = ["user", "- 마지막 줄에 VERDICT: pass 또는 VERDICT: fail <고칠 점 한 줄>", "- 마지막에 RESULT: 한두 줄로 무엇을 했고", "codex", "검토함"];
    expect(extractResult([...echo, "VERDICT: fail 4번째 환불을 막지 않음", "RESULT: 회차 검사 누락"], "")).toEqual({ result: "fail 4번째 환불을 막지 않음\n회차 검사 누락", verdict: "fail" });
    expect(extractResult([...echo, "VERDICT: pass", "RESULT: 문제 없음"], "").verdict).toBe("pass");
    expect(extractResult(["RESULT: 고침", "[runner] process exited (code 0)", "2026-11-28T18:11:42.702258Z ERROR codex_core: x"], "").result).toBe("고침");
    // No answer of its own: the echo is not taken as one.
    const none = extractResult([...echo, "끝냈습니다"], "요약");
    expect(none.verdict).toBeNull();
    expect(none.result).toBe("요약");
  });
});

describe("local model", () => {
  it("finds a server that answers and picks a chat model, and runs one completion", async () => {
    const f = (async (url: string, init?: RequestInit) => {
      if (url.includes("11434")) throw new Error("refused");
      if (url.endsWith("/models")) return Response.json({ data: [{ id: "nomic-embed" }, { id: "qwen3:8b" }] });
      const body = JSON.parse(String(init?.body)) as { model: string; messages: Array<{ content: string }> };
      return Response.json({ choices: [{ message: { content: `${body.model}: ${body.messages[1].content.slice(0, 5)}` } }] });
    }) as typeof fetch;
    const found = await probeLocal(["http://127.0.0.1:11434", "http://127.0.0.1:1234/v1/"], null, f);
    expect(found).toEqual({ endpoint: "http://127.0.0.1:1234/v1", model: "qwen3:8b" });
    expect(await runLocal(found!.endpoint, found!.model, "s", "안녕하세요 반갑", f)).toBe("qwen3:8b: 안녕하세요");
    expect(normalizeBase("http://x:1/v1/")).toBe("http://x:1/v1");
    expect(await probeLocal(["http://127.0.0.1:11434"], null, f)).toBeNull();
  });
});

describe("crew manager", () => {
  const brainWith = (text: string): Brain => ({ kind: "api", model: "fake", judge: async () => null, complete: async () => text });
  const entry = (id: string, tail: string[], ok = true, cost = 0.12): WorkLogEntry =>
    ({ id, name: "n", preset: "claude-print", cwd: "/", goal: null, prompt: null, startedAt: 0, endedAt: 1, status: ok ? "exited" : "error", exitCode: ok ? 0 : 1, bytes: 0, tail, summary: "", summarySource: "heuristic", git: null, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: cost, models: [], priced: true } }) as WorkLogEntry;

  function setup(plan: object, local = true) {
    const started: Array<{ task: string; member: string; prompt: string; id: string }> = [];
    const notes: string[] = [];
    let seq = 0;
    const m = new CrewManager({
      brain: brainWith(JSON.stringify(plan)),
      file: null,
      roster: () => full(local),
      context: () => ({ brief: "", memory: "", files: "" }),
      startCli: (_root, task, member, prompt) => {
        const id = `s${++seq}`;
        started.push({ task: task.id, member: member.id, prompt, id });
        return { sessionId: id };
      },
      runLocal: async (_m, _s, prompt) => `RESULT: 요약함 (${prompt.length}자)`,
      notify: (_r, t) => notes.push(t),
      changed: () => {},
      log: () => {},
    });
    return { m, started, notes };
  }
  const settle = () => new Promise((r) => setTimeout(r, 20));

  it("splits, runs read-only work by itself, waits for a tap on writing work, and passes results along", async () => {
    const root = project();
    const { m, started, notes } = setup({
      tasks: [
        { title: "이슈 목록 분류", role: "triage", detail: "분류", done: "목록", deps: [], risk: "low" },
        { title: "고치기", role: "code", detail: "고쳐", done: "됨", deps: [0], risk: "high" },
        { title: "문서", role: "docs", detail: "써", done: "됨", deps: [1], risk: "low" },
      ],
    });
    await m.plan(root, "이슈 정리하고 고치기");
    await settle();
    let b = m.view(root)!;
    expect(b.tasks.map((t) => t.role)).toEqual(["triage", "code", "review", "docs"]);
    // The triage went to the free local model on its own and finished.
    expect(b.tasks[0]).toMatchObject({ status: "done", by: "local", result: expect.stringContaining("요약함") });
    expect(b.ready).toEqual([b.tasks[1].id]);
    expect(notes.some((x) => x.includes("차례가 온 작업: 고치기"))).toBe(true);
    expect(b.estTopUsd).toBeGreaterThan(b.estUsd);

    expect(() => m.start(root, b.tasks[3].id)).toThrow(/앞 작업/);
    m.start(root, b.tasks[1].id);
    expect(started.map((s) => [s.task, s.member])).toEqual([[b.tasks[1].id, "codex"]]);
    expect(started[0].prompt).toContain("요약함");
    // The code ends; its review (another vendor, read-only) starts by itself.
    m.sessionEnded(entry("s1", ["바꿈", "RESULT: 회차 검사 추가"]));
    b = m.view(root)!;
    expect(b.tasks[1]).toMatchObject({ status: "done", costUsd: 0.12, result: "회차 검사 추가" });
    expect(started[1]).toMatchObject({ task: b.tasks[2].id, member: "claude-reviewer" });
    expect(m.records()).toContainEqual({ member: "codex", role: "code", done: 1, failed: 0, avgUsd: 0.12 });

    // The review fails: the fix goes back to whoever wrote the code, with a new review after it.
    m.sessionEnded(entry("s2", ["VERDICT: fail 4번째도 통과함", "RESULT: 경계 검사 빠짐"], true, 0.2));
    b = m.view(root)!;
    expect(b.tasks[2].status).toBe("failed");
    // The review did its job; the failure is the code's.
    expect(m.records()).toContainEqual({ member: "claude-reviewer", role: "review", done: 1, failed: 0, avgUsd: 0.2 });
    expect(m.records()).toContainEqual({ member: "codex", role: "code", done: 0, failed: 1, avgUsd: 0.12 });
    expect(b.ready).toEqual([]);
    m.retry(root, b.tasks[2].id);
    b = m.view(root)!;
    const fix = b.tasks[3];
    expect(fix).toMatchObject({ role: "code", assignee: "codex", status: "todo" });
    expect(fix.detail).toContain("경계 검사 빠짐");
    expect(b.tasks[4].role).toBe("review");
    expect(b.tasks[5].deps).toContain(b.tasks[4].id);
    expect(b.tasks[2].status).toBe("skipped");
    expect(b.ready).toEqual([fix.id]);
    expect(readBoard(root)?.tasks).toHaveLength(6);
  });

  it("the room: a person's words become the goal, then reach every task's instruction; the planner answers", async () => {
    const root = project();
    const { m, started } = setup({ tasks: [{ title: "고치기", role: "code", detail: "고쳐", done: "됨", deps: [], risk: "low" }, { title: "문서", role: "docs", detail: "써", done: "됨", deps: [0], risk: "low" }] });
    // The fake brain answers a plan to everything; the planner's reply is that text too.
    expect(m.say(root, "환불 회차 제한 넣기")).toBe("planning");
    await settle();
    let b = m.view(root)!;
    expect(b.goal).toBe("환불 회차 제한 넣기");
    expect(b.thread.map((x) => [x.who, x.kind])).toEqual([["사람", "person"], ["반장", "ai"]]);
    expect(b.thread[1].text).toContain("작업 2개로 나눴습니다");
    expect(m.say(root, "기존 API 응답 형식은 바꾸지 마")).toBe("noted");
    await settle();
    b = m.view(root)!;
    expect(b.thread.slice(-2).map((x) => x.who)).toEqual(["사람", "반장"]);
    m.start(root, b.tasks[0].id);
    expect(started[0].prompt).toContain("## 사람이 대화방에서 한 말");
    expect(started[0].prompt).toContain("기존 API 응답 형식은 바꾸지 마");
    m.sessionEnded(entry("s1", ["RESULT: 회차 검사 추가"]));
    b = m.view(root)!;
    expect(b.thread.some((x) => x.kind === "ai" && x.who === "Codex" && x.text === "회차 검사 추가")).toBe(true);
    expect(b.thread.some((x) => x.kind === "system" && x.text.includes('"고치기"을 맡았습니다'))).toBe(true);
  });

  it("auto mode: writing work starts by itself and a failed review goes back to the author, three rounds at most", async () => {
    const root = project();
    const { m, started, notes } = setup({ tasks: [{ title: "결제 고치기", role: "code", detail: "고쳐", done: "됨", deps: [], risk: "high" }] });
    await m.plan(root, "결제 버그");
    let b = m.view(root)!;
    expect(b.ready).toEqual([b.tasks[0].id]);
    expect(started).toHaveLength(0);
    m.setAuto(root, true);
    b = m.view(root)!;
    expect(b.auto).toBe(true);
    expect(started.map((s) => s.member)).toEqual(["codex"]);
    m.sessionEnded(entry("s1", ["RESULT: 고침"]));
    // Review, fail → fix → review, fail → … each fix by the same author, then it stops for a person.
    for (let round = 1; round <= 4; round++) {
      const review = started[started.length - 1];
      expect(review.member).toBe("claude-reviewer");
      m.sessionEnded(entry(review.id, [`VERDICT: fail ${round}번째 문제`, "RESULT: 아직 틀림"]));
      if (round <= 3) {
        const fix = started[started.length - 1];
        expect(fix).toMatchObject({ member: "codex" });
        expect(fix.prompt).toContain(`${round}번째 문제`);
        m.sessionEnded(entry(fix.id, ["RESULT: 다시 고침"]));
      }
    }
    b = m.view(root)!;
    expect(b.tasks.filter((t) => t.title.startsWith("고치기:"))).toHaveLength(3);
    expect(b.tasks[b.tasks.length - 1].status).toBe("failed");
    expect(b.thread.some((x) => x.text.includes("3번 했는데도"))).toBe(true);
    expect(notes.some((x) => x.includes("자동 고치기 3번 뒤에도"))).toBe(true);
    expect(readBoard(root)?.auto).toBe(true);
  });

  it("a web LLM task waits for a paste; an MCP tool can claim, note and finish a task", async () => {
    const root = project();
    const { m, notes } = setup({ tasks: [{ title: "시장 조사", role: "research", detail: "경쟁 서비스", done: "표", deps: [], risk: "low" }, { title: "정리", role: "plan", detail: "선택지", done: "추천", deps: [], risk: "low" }] }, false);
    await m.plan(root, "조사");
    await settle();
    let b = m.view(root)!;
    // Research would go to the read-only reviewers on its own; move it to the web LLM by hand.
    m.reassign(root, b.tasks[0].id, "web");
    const packet = m.start(root, b.tasks[0].id)!;
    expect(packet.text).toContain("경쟁 서비스");
    expect(m.view(root)!.tasks[0].status).toBe("paste");
    expect(m.packet(root, b.tasks[0].id).text).toBe(packet.text);
    m.paste(root, b.tasks[0].id, "경쟁사 A, B\nRESULT: 둘 다 회차 제한 없음");
    b = m.view(root)!;
    expect(b.tasks[0]).toMatchObject({ status: "done", result: "둘 다 회차 제한 없음", costUsd: 0 });

    const root2 = project();
    const s2 = setup({ tasks: [{ title: "코드 고치기", role: "code", detail: "x", done: "y", deps: [], risk: "low" }] });
    await s2.m.plan(root2, "고치기");
    const id = s2.m.view(root2)!.tasks[0].id;
    s2.m.claim(root2, id, "Cursor");
    s2.m.note(root2, id, "Cursor", "절반 함");
    expect(() => s2.m.finish(root2, id, "Gemini CLI", true, "x")).toThrow(/Cursor/);
    s2.m.finish(root2, id, "Cursor", true, "RESULT: 다 고침");
    const t = s2.m.view(root2)!.tasks[0];
    expect(t).toMatchObject({ status: "done", by: "Cursor", result: "다 고침" });
    expect(t.notes.map((x) => x.text)).toEqual(["맡음", "절반 함"]);
    expect(s2.notes.some((x) => x.includes("작업반 목표 완료"))).toBe(true);
    expect(notes.length).toBeGreaterThan(0);
  });

  it("refuses to plan without a judgment engine, or over running work", async () => {
    const root = project();
    const none = new CrewManager({ brain: { kind: "heuristic", model: null, judge: async () => null, complete: async () => null }, file: null, roster: () => full(), context: () => ({ brief: "", memory: "", files: "" }), startCli: () => ({ sessionId: "x" }), runLocal: async () => "", notify: () => {}, changed: () => {}, log: () => {} });
    await expect(none.plan(root, "목표")).rejects.toThrow(/판단 엔진/);
    const { m } = setup({ tasks: [{ title: "코드", role: "code", detail: "x", done: "", deps: [], risk: "low" }] });
    await m.plan(root, "a");
    m.start(root, m.view(root)!.tasks[0].id);
    await expect(m.plan(root, "b")).rejects.toThrow(/진행 중/);
  });
});

describe("a failed test", () => {
  it("is the code's failure: the fix goes to whoever wrote it, and the same test runs again after the fix's review", async () => {
    const root = fs.mkdtempSync(path.join(scratch, "t-"));
    const started: string[] = [];
    let seq = 0;
    const m = new CrewManager({
      brain: { kind: "api", model: "f", judge: async () => null, complete: async () => JSON.stringify({ tasks: [{ title: "구현", role: "code", detail: "x", done: "y", deps: [], risk: "low" }, { title: "테스트", role: "test", detail: "t", done: "통과", deps: [0], risk: "low" }] }) },
      file: null,
      roster: () => buildRoster({ claude: true, codex: true, local: null }),
      context: () => ({ brief: "", memory: "", files: "" }),
      startCli: (_r, task) => (started.push(task.id), { sessionId: `s${++seq}` }),
      runLocal: async () => "",
      notify: () => {},
      changed: () => {},
      log: () => {},
    });
    const done = (id: string, tail: string[]) => m.sessionEnded({ id, name: "n", preset: "p", cwd: root, goal: null, prompt: null, startedAt: 0, endedAt: 1, status: "exited", exitCode: 0, bytes: 0, tail, summary: "", summarySource: "heuristic", git: null } as WorkLogEntry);
    await m.plan(root, "g");
    let b = m.view(root)!;
    const [code, test] = b.tasks;
    m.start(root, code.id);
    done("s1", ["RESULT: 구현함"]);
    m.start(root, test.id);
    expect(taskPrompt("g", m.view(root)!.tasks[1], m.view(root)!.tasks, buildRoster({ claude: true, codex: true, local: null }))).toContain("VERDICT: pass(모두 통과)");
    done("s2", ["11개 통과 1개 실패", "VERDICT: fail 초과 요청을 거절하지 않음", "RESULT: 테스트 5개 추가"]);
    b = m.view(root)!;
    expect(b.tasks[1].status).toBe("failed");
    expect(m.records().find((r) => r.role === "test")).toMatchObject({ done: 1, failed: 0 });
    expect(m.records().find((r) => r.role === "code")).toMatchObject({ done: 0, failed: 1 });
    m.retry(root, test.id);
    b = m.view(root)!;
    expect(b.tasks.map((t) => t.role)).toEqual(["code", "code", "review", "test"]);
    expect(b.tasks[1]).toMatchObject({ title: "고치기: 구현", assignee: code.assignee });
    expect(b.tasks[1].detail).toContain("초과 요청을 거절하지 않음");
    expect(b.tasks[3]).toMatchObject({ id: test.id, status: "todo", deps: [b.tasks[2].id] });
  });
});
