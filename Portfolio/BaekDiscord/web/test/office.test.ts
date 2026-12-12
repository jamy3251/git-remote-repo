import { describe, expect, it } from "vitest";
import type { CrewBoard, CrewTask, SessionInfo, SessionLink, WorkLogEntry } from "../lib/runner/protocol";
import { BOSS_ID, BUBBLE_MS, buildScene, newDocs, QUIET_MS, type OfficeInput } from "../components/office/behavior";
import { AGENT_RADIUS, assignSlots, DESKS, furnitureRects, placeAgents, ROOM } from "../components/office/layout";
import { NavGrid, separate } from "../components/office/nav";
import { simulate, SIM_PERIOD } from "../components/office/sim";
import { lookOf, KINDS } from "../components/office/characters";

const NOW = 1_800_000_000_000;

function session(id: string, over: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id,
    name: id,
    preset: "claude",
    command: "claude",
    cwd: "D:/p",
    mode: "pty",
    status: "running",
    pid: 1,
    exitCode: null,
    createdAt: NOW - 60_000,
    endedAt: null,
    bytes: 0,
    tags: [],
    goal: null,
    policy: "assist",
    state: "working",
    stateReason: "",
    lastOutputAt: NOW - 1000,
    lastLine: "",
    suggestion: null,
    cols: 80,
    rows: 24,
    agent: "claude",
    interactive: true,
    signal: "hook",
    claudeSessionId: null,
    ...over,
  };
}

function input(over: Partial<OfficeInput> = {}): OfficeInput {
  return { now: NOW, sessions: [], worklog: [], links: [], boards: [], members: [], debates: [], reports: null, chat: [], chatBusy: false, events: [], ...over };
}

function task(id: string, over: Partial<CrewTask>): CrewTask {
  return { id, title: id, role: "code", detail: "", done: "", deps: [], risk: "low", assignee: null, why: "", estUsd: 0, status: "todo", by: null, sessionId: null, result: "", costUsd: null, notes: [], ...over };
}

function board(tasks: CrewTask[], thread: CrewBoard["thread"] = [], over: Partial<CrewBoard> = {}): CrewBoard {
  return { root: "D:/p", name: "p", goal: "목표", createdAt: NOW - 100_000, tasks, estUsd: 0, estTopUsd: 0, spentUsd: 0, ready: [], planning: false, error: null, thread, auto: false, ...over };
}

const byId = (s: ReturnType<typeof buildScene>, id: string) => s.agents.find((a) => a.id === id)!;

describe("office behavior", () => {
  it("always has the 총괄 AI first", () => {
    const s = buildScene(input());
    expect(s.agents[0].id).toBe(BOSS_ID);
    expect(s.agents[0].name).toBe("총괄 AI");
  });

  it("maps session states to what the character does", () => {
    const s = buildScene(
      input({
        sessions: [
          session("typing"),
          session("quiet", { lastOutputAt: NOW - QUIET_MS - 1000, goal: "결제 시험" }),
          session("wait", { state: "waiting_input" }),
          session("err", { state: "error" }),
          session("done", { state: "done", status: "exited", endedAt: NOW - 1000 }),
          session("codex", { agent: "codex" }),
        ],
      }),
    );
    expect(byId(s, "session:typing")).toMatchObject({ activity: "typing", spot: { at: "desk" } });
    expect(byId(s, "session:quiet")).toMatchObject({ activity: "thinking", spot: { at: "whiteboard" }, board: "결제 시험" });
    expect(byId(s, "session:wait")).toMatchObject({ activity: "waiting", spot: { at: "person" }, marker: "기다림", tone: "warn" });
    expect(byId(s, "session:err")).toMatchObject({ activity: "error", marker: "오류", tone: "danger" });
    expect(byId(s, "session:done")).toMatchObject({ activity: "done", tone: "ok" });
    expect(byId(s, "session:codex").kind).toBe("codex");
  });

  it("drops sessions that ended long ago", () => {
    const s = buildScene(input({ sessions: [session("old", { status: "exited", state: "done", endedAt: NOW - 3_600_000 })] }));
    expect(s.agents.some((a) => a.id === "session:old")).toBe(false);
  });

  it("the 총괄 AI goes to the person when someone waits, and says its chat answer", () => {
    const s = buildScene(input({ sessions: [session("wait", { state: "waiting_input" })], chat: [{ id: 1, role: "assistant", text: "확인했습니다", ts: NOW - 2000 }] }));
    expect(s.agents[0].spot).toEqual({ at: "person" });
    expect(s.agents[0].bubble?.text).toBe("확인했습니다");
    const old = buildScene(input({ chat: [{ id: 1, role: "assistant", text: "옛날 말", ts: NOW - BUBBLE_MS - 1 }] }));
    expect(old.agents[0].bubble).toBeNull();
    expect(old.agents[0].lastSaid?.text).toBe("옛날 말");
  });

  it("debaters sit at the meeting table and only the current speaker talks", () => {
    const s = buildScene(
      input({
        debates: [
          {
            id: "d1",
            topic: "캐시",
            cwd: "D:/p",
            participants: [
              { id: "a", kind: "claude", label: "Claude" },
              { id: "b", kind: "local", label: "로컬" },
            ],
            rounds: 2,
            moderator: "a",
            state: "running",
            round: 1,
            turns: [
              { round: 1, who: "a", text: "첫 답", at: NOW - 120_000 },
              { round: 1, who: "b", text: "둘째 답", at: NOW - 90_000 },
            ],
            verdict: null,
            createdAt: NOW - 200_000,
          },
        ],
      }),
    );
    expect(byId(s, "debate:d1:a")).toMatchObject({ spot: { at: "meeting", seat: 0 }, bubble: null, kind: "claude" });
    expect(byId(s, "debate:d1:b")).toMatchObject({ spot: { at: "meeting", seat: 1 }, kind: "local" });
    // The speaker keeps the bubble even though the turn is older than the usual bubble time.
    expect(byId(s, "debate:d1:b").bubble?.text).toBe("둘째 답");
  });

  it("crew: a session's task title shows on it; a web AI waiting for paste goes to the person", () => {
    const s = buildScene(
      input({
        sessions: [session("s1")],
        members: [{ id: "web", name: "ChatGPT 웹", kind: "web", vendor: "openai" }],
        boards: [board([task("t1", { title: "캐시 넣기", status: "running", sessionId: "s1" }), task("t2", { title: "문구", status: "paste", assignee: "web" })])],
      }),
    );
    expect(byId(s, "session:s1").task).toBe("캐시 넣기");
    expect(byId(s, "crew:web")).toMatchObject({ kind: "web", activity: "waiting", spot: { at: "person" }, name: "ChatGPT 웹" });
  });

  it("a failed review sends the reviewer to the author's desk with the real words", () => {
    const s = buildScene(
      input({
        sessions: [session("author")],
        members: [{ id: "loc", name: "로컬 모델", kind: "local", vendor: "local" }],
        boards: [
          board(
            [task("code", { status: "done", sessionId: "author", by: "cli" }), task("rev", { role: "review", status: "done", deps: ["code"], by: "loc", assignee: "loc" })],
            [{ at: NOW - 5000, who: "로컬 모델", kind: "ai", text: "고칠 점: 키에 사용자 id가 없습니다", taskId: "rev", verdict: "fail" }],
          ),
        ],
      }),
    );
    const r = byId(s, "crew:loc");
    expect(r.spot).toEqual({ at: "visit", desk: "session:author" });
    expect(r.activity).toBe("visiting");
    expect(r.bubble?.text).toContain("사용자 id");
  });

  it("linked sessions face each other and the relayed answer is a bubble", () => {
    const link: SessionLink = {
      id: "l",
      from: "a",
      to: "b",
      both: true,
      maxTurns: 6,
      turns: 1,
      status: "on",
      endReason: null,
      note: "",
      createdAt: NOW - 10_000,
      lastAt: NOW - 2000,
      waiting: null,
      log: [{ id: "m", ts: NOW - 2000, from: "a", to: "b", text: "모양을 맞춥시다", via: "hook", state: "sent" }],
    };
    const s = buildScene(input({ sessions: [session("a"), session("b")], links: [link] }));
    expect(byId(s, "session:a").facing).toBe("session:b");
    expect(byId(s, "session:b").facing).toBe("session:a");
    expect(byId(s, "session:a").bubble?.text).toBe("모양을 맞춥시다");
  });

  it("documents: worklog by its session, reports by the 총괄 AI with status words", () => {
    const w: WorkLogEntry = {
      id: "s1",
      name: "문서 정리",
      preset: "claude",
      cwd: "D:/p",
      goal: null,
      prompt: null,
      startedAt: NOW - 50_000,
      endedAt: NOW - 1000,
      status: "exited",
      exitCode: 0,
      bytes: 0,
      tail: [],
      git: null,
      summary: "오타 고침",
      summarySource: "heuristic",
    };
    const reports = simulate(NOW + 60_000, NOW).reports ?? [];
    const s = buildScene(input({ sessions: [session("s1", { state: "done", status: "exited", endedAt: NOW - 1000 })], worklog: [w], reports }));
    const work = s.docs.find((d) => d.id === "work:s1")!;
    expect(work).toMatchObject({ by: "session:s1", status: "끝", tone: "ok" });
    const rep = s.docs.find((d) => d.kind === "report")!;
    expect(rep.by).toBe(BOSS_ID);
    expect(rep.status).toBe("검토 중");
    // A missing reports route (null) is fine.
    expect(buildScene(input({ reports: null })).docs).toEqual([]);
  });

  it("newDocs: everything instant the first time, only new ones carried later", () => {
    const docs = [{ id: "a" }, { id: "b" }] as Parameters<typeof newDocs>[1];
    expect(newDocs(null, docs)).toEqual({ carry: [], instant: docs });
    expect(newDocs(new Set(["a"]), docs).carry.map((d) => d.id)).toEqual(["b"]);
  });
});

describe("office layout", () => {
  it("keeps seat numbers stable and fills the lowest free one", () => {
    const a = assignSlots(["x", "y", "z"], {}, 2);
    expect(a).toEqual({ x: 0, y: 1, z: -1 });
    const b = assignSlots(["y", "z", "w"], a, 2);
    expect(b.y).toBe(1);
    expect(b.z).toBe(0);
    expect(b.w).toBe(-1);
  });

  it("never gives two characters the same spot, even when crowded", () => {
    const sessions: SessionInfo[] = [];
    const states: SessionInfo["state"][] = ["working", "waiting_input", "error", "idle"];
    for (let i = 0; i < 30; i++) sessions.push(session(`s${i}`, { state: states[i % 4], createdAt: NOW - 100_000 + i, lastOutputAt: i % 3 === 0 ? NOW - 60_000 : NOW }));
    const sim = simulate(NOW + 63_000, NOW);
    const s = buildScene({ ...sim, sessions: [...sim.sessions, ...sessions], now: NOW + 63_000 });
    const { places } = placeAgents(s.agents, { desks: {}, lounge: {} });
    expect(places.size).toBe(s.agents.length);
    const pts = [...places.values()];
    for (let i = 0; i < pts.length; i++)
      for (let j = i + 1; j < pts.length; j++) expect(Math.hypot(pts[i].x - pts[j].x, pts[i].z - pts[j].z)).toBeGreaterThanOrEqual(AGENT_RADIUS * 2);
  });

  it("every spot is reachable floor (not inside furniture or walls)", () => {
    const nav = new NavGrid(ROOM, 0.25, furnitureRects(), AGENT_RADIUS);
    const sim = simulate(NOW + 63_000, NOW);
    const s = buildScene({ ...sim, now: NOW + 63_000 });
    const { places } = placeAgents(s.agents, { desks: {}, lounge: {} });
    for (const p of places.values()) expect(nav.blockedAt(p.x, p.z, AGENT_RADIUS * 0.85)).toBe(false);
    expect(DESKS.length).toBe(12);
  });
});

describe("office walking", () => {
  const nav = new NavGrid(ROOM, 0.25, furnitureRects(), AGENT_RADIUS);

  it("plans around desks and ends exactly on the target", () => {
    const from = { x: DESKS[0].x, z: DESKS[0].z - 1.2 };
    const to = { x: DESKS[8].x, z: DESKS[8].z + 0.85 };
    const path = nav.path(from, to);
    expect(path[path.length - 1]).toEqual(to);
    let prev = from;
    for (const p of path.slice(0, -1)) {
      expect(nav.clearLine(prev, p)).toBe(true);
      prev = p;
    }
  });

  it("goes around a character standing in the way", () => {
    const from = { x: -10, z: -7.5 };
    const to = { x: -6, z: -7.5 };
    expect(nav.path(from, to)).toEqual([to]);
    const around = nav.path(from, to, [{ x: -8, z: -7.5 }]);
    expect(around.length).toBeGreaterThan(1);
  });

  it("separation pushes walkers apart and never moves a seated one", () => {
    const bodies = [
      { id: "seated", x: 0, z: 0, fixed: true },
      { id: "w1", x: 0.1, z: 0, fixed: false },
      { id: "w2", x: 0.1, z: 0.05, fixed: false },
    ];
    const left = separate(bodies, AGENT_RADIUS, () => false, 8);
    expect(left).toBe(0);
    expect(bodies[0]).toMatchObject({ x: 0, z: 0 });
    for (let i = 0; i < 3; i++)
      for (let j = i + 1; j < 3; j++) expect(Math.hypot(bodies[i].x - bodies[j].x, bodies[i].z - bodies[j].z)).toBeGreaterThanOrEqual(AGENT_RADIUS * 2 - 1e-6);
  });
});

describe("office demo script", () => {
  it("is a pure function of time and shows every kind of moment within one loop", () => {
    expect(simulate(NOW + 5000, NOW)).toEqual(simulate(NOW + 5000, NOW));
    const seen = new Set<string>();
    for (let t = 0; t < SIM_PERIOD; t += 1000) {
      const s = buildScene(simulate(NOW + t, NOW));
      for (const a of s.agents) seen.add(a.activity);
    }
    for (const want of ["typing", "thinking", "waiting", "error", "done", "debating", "visiting"]) expect(seen).toContain(want);
  });

  it("every kind has a look and a custom model path", () => {
    for (const k of KINDS) expect(lookOf(k).url).toBe(`/office/characters/${k}.glb`);
    expect(lookOf("boss").tint).toBe("#7c9cff");
  });
});
