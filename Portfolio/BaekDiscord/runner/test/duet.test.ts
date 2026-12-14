import { describe, expect, it } from "vitest";
import { Duet, type DuetDeps } from "../src/duet.js";
import { newTask } from "../src/board.js";
import type { CrewBoard, CrewTask, InboxItem, SessionInfo } from "../src/protocol.js";

const ROOT = process.platform === "win32" ? "C:\\work\\shop" : "/work/shop";

function board(tasks: CrewTask[], extra: Partial<CrewBoard> = {}): CrewBoard {
  return { root: ROOT, name: "shop", goal: "g", createdAt: 0, tasks, estUsd: 0.5, estTopUsd: 1, spentUsd: 0, ready: [], planning: false, error: null, thread: [], auto: false, ...extra };
}
const task = (id: string, role: CrewTask["role"] = "code", status: CrewTask["status"] = "todo") => ({ ...newTask({ id, title: `작업 ${id}`, role, detail: "", done: "", deps: [], risk: "low" }), status });

function harness(planned: () => CrewBoard | null) {
  let now = 1_000_000;
  let b: CrewBoard | null = null;
  const calls = { auto: [] as boolean[], started: 0, alerts: [] as Array<{ key: string; level: string; text: string }>, notes: [] as string[], sent: [] as Array<[string, string]> };
  let sessions: SessionInfo[] = [];
  let inbox: InboxItem[] = [];
  const deps: DuetDeps = {
    file: null,
    sessions: () => sessions,
    board: () => b,
    plan: async () => {
      b = planned();
    },
    setAuto: (_r, on) => calls.auto.push(on),
    startReady: () => {
      calls.started += 1;
    },
    inbox: () => inbox,
    send: (sid, text) => calls.sent.push([sid, text]),
    alert: (key, level, text) => calls.alerts.push({ key, level, text }),
    notify: (text) => calls.notes.push(text),
    changed: () => {},
    log: () => {},
    now: () => now,
    noTimers: true,
    dirty: () => ["math.js", ".devhub/board.json"],
  };
  const duet = new Duet(deps);
  return {
    duet,
    calls,
    setBoard: (x: CrewBoard) => (b = x),
    getBoard: () => b!,
    setSessions: (x: SessionInfo[]) => (sessions = x),
    setInbox: (x: InboxItem[]) => (inbox = x),
    advance: (ms: number) => (now += ms),
  };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("duet", () => {
  it("a small plan starts in auto mode by itself; finishing all tasks ends the errand", async () => {
    const h = harness(() => board([task("t1", "code"), task("t2", "review")]));
    const e = h.duet.start({ root: ROOT, goal: "버튼 색 고치기", by: "alice" });
    expect(e.state).toBe("planning");
    await flush();
    expect(h.duet.errand(e.id).state).toBe("running");
    expect(h.calls.auto).toEqual([true]);
    expect(h.calls.started).toBe(1);
    expect(h.duet.open()).toHaveLength(0);
    h.setBoard(board([task("t1", "code", "done"), task("t2", "review", "done")], { spentUsd: 0.3 }));
    h.advance(12 * 60_000);
    h.duet.tick();
    const done = h.duet.errand(e.id);
    expect(done.state).toBe("done");
    expect(done.log.map((l) => l.text).filter((t) => t.startsWith("끝남"))).toHaveLength(2);
    expect(h.calls.auto.at(-1)).toBe(false);
    expect(h.calls.notes.at(-1)).toContain("끝났습니다: 작업 2개, 12분, $0.30. 커밋하지 않은 파일 1개");
    expect(done.log.at(-1)?.text).toMatch(/^끝났습니다/);
  });

  it("what a finished errand left becomes a report: the errand points to it and its done note is read", async () => {
    const h = harness(() => board([task("t1", "code")]));
    const e = h.duet.start({ root: ROOT, goal: "버튼 색 고치기", by: "alice" });
    await flush();
    h.setBoard(board([task("t1", "code", "done")]));
    h.duet.tick();
    expect(h.duet.leftFiles(e.id)).toEqual(["math.js"]);
    const doneNote = h.duet.state().checkpoints.find((c) => c.errandId === e.id && c.kind === "done")!;
    expect(doneNote.resolvedAt).toBeFalsy();
    const after = h.duet.setReport(e.id, "r-20261214-abc123", "사람");
    expect(after.reportId).toBe("r-20261214-abc123");
    expect(after.log.at(-1)?.text).toBe("변경 보고서를 만듦 (사람)");
    expect(h.duet.state().checkpoints.find((c) => c.id === doneNote.id)?.resolvedAt).toBeTruthy();
  });

  it("a large plan waits for a person; approving starts it, a second errand in the same folder is refused", async () => {
    const h = harness(() => board([task("a"), task("b"), task("c"), task("d", "review")]));
    const e = h.duet.start({ root: ROOT, goal: "결제 붙이기", by: "alice" });
    await flush();
    const cp = h.duet.open()[0];
    expect(cp.kind).toBe("plan");
    expect(cp.title).toContain("파일을 바꾸는 작업 3개");
    expect(h.duet.errand(e.id).state).toBe("waiting");
    expect(h.calls.started).toBe(0);
    expect(() => h.duet.start({ root: ROOT, goal: "또", by: "alice" })).toThrow(/진행 중인 맡긴 일/);
    h.duet.resolve(cp.id, { action: "approve" }, "alice");
    expect(h.duet.errand(e.id).state).toBe("running");
    expect(h.calls.started).toBe(1);
    expect(() => h.duet.resolve(cp.id, { action: "approve" }, "alice")).toThrow(/이미 처리/);
  });

  it("reaching the budget stops new work and asks; raising it goes on", async () => {
    const h = harness(() => board([task("t1"), task("t2", "review")]));
    const e = h.duet.start({ root: ROOT, goal: "x", by: "alice", budgetUsd: 1 });
    await flush();
    h.setBoard(board([task("t1", "code", "running"), task("t2", "review")], { spentUsd: 1.2 }));
    h.duet.tick();
    const cp = h.duet.open()[0];
    expect(cp.kind).toBe("budget");
    expect(h.duet.errand(e.id).state).toBe("waiting");
    expect(h.calls.auto.at(-1)).toBe(false);
    h.duet.tick();
    expect(h.duet.open()).toHaveLength(1);
    h.duet.resolve(cp.id, { action: "raise", usd: 2 }, "alice");
    expect(h.duet.errand(e.id).budgetUsd).toBe(3);
    expect(h.duet.errand(e.id).state).toBe("running");
    expect(h.calls.auto.at(-1)).toBe(true);
  });

  it("a held dangerous action becomes a checkpoint, alerted while away; answering types into the session; it closes if handled elsewhere", async () => {
    const h = harness(() => board([task("t1")]));
    h.duet.setAway(true, "alice");
    h.duet.start({ root: ROOT, goal: "x", by: "alice" });
    await flush();
    const s = { id: "s1", name: "작업반 · 작업 t1", cwd: ROOT, status: "running", lastLine: "rm -rf build?", suggestion: { id: "sg1", createdAt: 0, kind: "escalate", label: "사람 확인 필요 (파일 삭제)", rationale: "삭제", confidence: 0.9, source: "heuristic" } } as unknown as SessionInfo;
    h.setSessions([s]);
    h.duet.tick();
    const cp = h.duet.open()[0];
    expect(cp.kind).toBe("danger");
    expect(cp.blocks).toBe(false);
    expect(h.calls.alerts[0]).toMatchObject({ level: "high" });
    expect(h.calls.alerts[0].text).toContain("사람 확인 필요 (파일 삭제)");
    h.duet.resolve(cp.id, { action: "answer", text: "n" }, "alice");
    expect(h.calls.sent).toEqual([["s1", "n"]]);

    // Same session asks again with a new suggestion; a person answers in the session itself.
    h.setSessions([{ ...s, suggestion: { ...s.suggestion!, id: "sg2", label: "사람 확인 필요" } } as SessionInfo]);
    h.duet.tick();
    const q = h.duet.open()[0];
    expect(q.kind).toBe("question");
    h.setSessions([{ ...s, suggestion: null } as SessionInfo]);
    h.duet.tick();
    expect(h.duet.open()).toHaveLength(0);
    expect(h.duet.state().checkpoints.find((c) => c.id === q.id)?.resolution).toBe("세션에서 이미 처리됨");
  });

  it("failed work with nothing left to run is a stuck checkpoint; coming back gives a digest of the time away", async () => {
    const h = harness(() => board([task("t1"), task("t2", "review")]));
    h.duet.start({ root: ROOT, goal: "x", by: "alice" });
    await flush();
    h.duet.setAway(true, "alice");
    h.advance(95 * 60_000);
    h.setBoard(board([{ ...task("t1", "code", "failed"), result: "테스트 3개 실패" }, task("t2", "review", "done")], { spentUsd: 0.8 }));
    h.duet.tick();
    const cp = h.duet.open()[0];
    expect(cp.kind).toBe("stuck");
    expect(cp.detail).toContain("테스트 3개 실패");
    const { digest } = h.duet.setAway(false, "alice");
    expect(digest).toContain("자리 비운 1시간 35분 동안");
    expect(digest).toContain("이번에 끝남 1");
    expect(digest).toContain("실패 1");
    expect(digest).toContain("기다리는 확인 1개");
    expect(h.duet.state().away).toBeNull();
  });

  it("a change waiting for consent is a non-blocking checkpoint that closes once decided in the inbox", async () => {
    const h = harness(() => board([task("t1")]));
    const e = h.duet.start({ root: ROOT, goal: "x", by: "alice" });
    await flush();
    h.advance(1000);
    const item = { root: ROOT, project: "shop", lane: "look", reason: "보호 경로", report: { id: "rp1", title: "로그인 고침", createdAt: h.duet.errand(e.id).startedAt + 10 } } as unknown as InboxItem;
    h.setInbox([item]);
    h.duet.tick();
    const cp = h.duet.open()[0];
    expect(cp).toMatchObject({ kind: "review", blocks: false, reportId: "rp1" });
    expect(h.duet.errand(e.id).state).toBe("running");
    h.setInbox([]);
    h.duet.tick();
    expect(h.duet.open()).toHaveLength(0);
  });
});
