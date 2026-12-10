import { describe, expect, it } from "vitest";
import { Doctor, findIssues, parseDiagnosis, repeatedError, ruleDiagnosis } from "../src/doctor.js";
import type { SessionInfo } from "../src/protocol.js";

const NOW = 10_000_000;
const base = (o: Partial<SessionInfo>): SessionInfo =>
  ({
    id: "s1",
    name: "작업",
    preset: "claude",
    command: "claude",
    cwd: "D:/p/app",
    mode: "pty",
    status: "running",
    pid: 1,
    exitCode: null,
    createdAt: NOW - 3_600_000,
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
    cols: 100,
    rows: 30,
    agent: "claude",
    interactive: true,
    signal: "output",
    claudeSessionId: null,
    promptLine: null,
    ...o,
  }) as SessionInfo;

describe("doctor", () => {
  it("spots the same error repeated, numbers aside", () => {
    const lines = ["Error: Cannot find module 'x' at line 12", "trying again", "Error: Cannot find module 'x' at line 13", "ok", "Error: Cannot find module 'x' at line 99"];
    expect(repeatedError(lines)).toMatchObject({ count: 3 });
    expect(repeatedError(lines.slice(0, 3))).toBeNull();
  });

  it("finds crashes, loops, stalls, limits, long waits and folder overlaps", () => {
    const tails: Record<string, string[]> = {
      loop: ["npm test", "FAIL src/a.test.ts", "npm test", "FAIL src/a.test.ts", "npm test", "FAIL src/a.test.ts"],
      limit: ["working...", "Claude usage limit reached. Your limit will reset at 5pm"],
      crash: ["Traceback (most recent call last):", "ValueError: bad"],
    };
    const sessions = [
      base({ id: "crash", status: "exited", exitCode: 1, endedAt: NOW - 60_000 }),
      base({ id: "killed", status: "exited", exitCode: null, endedAt: NOW - 60_000 }),
      base({ id: "loop", cwd: "D:/p/loop" }),
      base({ id: "stall", cwd: "D:/p/stall", lastOutputAt: NOW - 11 * 60_000 }),
      base({ id: "limit", cwd: "D:/p/limit" }),
      base({ id: "wait", cwd: "D:/p/wait", state: "waiting_input", stateReason: "권한 요청", lastOutputAt: NOW - 25 * 60_000 }),
      base({ id: "a", cwd: "D:/p/shared" }),
      base({ id: "b", cwd: "D:/p/shared/sub" }),
      base({ id: "wt", cwd: "D:/p/.devhub-worktrees/x/shared" }),
    ];
    const got = findIssues(sessions, (id) => tails[id] ?? [], NOW);
    expect(got.map((i) => i.id).sort()).toEqual(["crash:crash", "error-loop:loop", "limit:limit", "overlap:a,b", "stalled:stall", "waiting-long:wait"]);
    expect(got.find((i) => i.kind === "crash")?.evidence).toContain("ValueError");
  });

  it("does not take PowerShell's UnauthorizedAccess for a login problem, nor a redrawn screen for a loop", () => {
    // what a real Codex conversation left on screen after it had already answered
    const ps = ["+ CategoryInfo : 보안 오류: (:) [], PSSecurityException", "+ FullyQualifiedErrorId : UnauthorizedAccess"];
    const tail = [...ps, "• 10.9.9", ...ps, "• 10.9.9", ...ps];
    const done = base({ id: "cx", interactive: true, state: "waiting_input", stateReason: "응답 끝", lastOutputAt: NOW - 60_000 });
    expect(findIssues([done], () => tail, NOW)).toEqual([]);
    // the same lines while it is still working at it are a loop
    expect(findIssues([{ ...done, state: "working" }], () => tail, NOW).map((i) => i.kind)).toEqual(["error-loop"]);
  });

  it("uses the AI's diagnosis when it answers in shape, the rules otherwise", () => {
    const d = parseDiagnosis('설명 {"cause":"테스트 DB가 없음","fix":"DB를 띄우라고 지시","action":{"type":"send","text":"docker compose up -d db 후 다시 테스트"}} 끝', NOW);
    expect(d).toMatchObject({ by: "ai", action: { type: "send", text: expect.stringContaining("docker") } });
    expect(parseDiagnosis("모르겠어요", NOW)).toBeNull();
    expect(parseDiagnosis('{"cause":"x","action":{"type":"send"}}', NOW)?.action).toEqual({ type: "none" });
    expect(ruleDiagnosis({ kind: "limit", title: "" }, NOW).action.type).toBe("none");
  });

  it("diagnoses serious problems as they appear, fixes on a yes, and forgets solved ones", async () => {
    let sessions = [base({ id: "loop" })];
    const sent: string[] = [];
    const notes: string[] = [];
    let tail = ["Error: boom 1", "Error: boom 2", "Error: boom 3", "Error: boom 4", "Error: boom 5"];
    const doc = new Doctor({
      list: () => sessions,
      tail: () => tail,
      complete: async () => '{"cause":"같은 수정을 반복","fix":"다른 방법","action":{"type":"interrupt-send","text":"멈추고 원인부터"}}',
      send: (id, t) => sent.push(`${id}:${t}`),
      interrupt: (id) => sent.push(`${id}:ESC`),
      restart: () => "다시",
      notify: (t) => notes.push(t),
      now: () => NOW,
    });
    const issues = await doc.scan();
    expect(issues).toHaveLength(1);
    expect(notes[0]).toContain("같은 오류 5번");
    await new Promise((r) => setTimeout(r, 10));
    expect(doc.get("error-loop:loop")?.diagnosis?.cause).toBe("같은 수정을 반복");
    const fixed = await doc.fix("error-loop:loop");
    expect(sent).toEqual(["loop:ESC", "loop:멈추고 원인부터"]);
    expect(fixed.fixed?.by).toBe("human");
    await expect(doc.fix("error-loop:loop")).rejects.toThrow(/이미/);
    // solved: the error is gone and the fixed record stays for a while, then goes
    tail = ["all good"];
    expect((await doc.scan()).map((i) => i.id)).toEqual(["error-loop:loop"]);
    sessions = [];
    expect(doc.text()).toContain("조치함");
  });

  it("falls back to the rules when there is no judgment engine, and auto-sends only on auto sessions", async () => {
    const sent: string[] = [];
    const doc = new Doctor({
      list: () => [base({ id: "st", policy: "auto", lastOutputAt: NOW - 20 * 60_000 })],
      tail: () => ["building..."],
      complete: async () => null,
      send: (id, t) => sent.push(`${id}:${t.slice(0, 10)}`),
      interrupt: () => {},
      restart: () => "",
      now: () => NOW,
      auto: true,
    });
    await doc.scan();
    const i = await doc.diagnose("stalled:st");
    expect(i.diagnosis?.by).toBe("rule");
    expect(sent).toHaveLength(1);
    expect(i.fixed?.by).toBe("auto");
  });
});
