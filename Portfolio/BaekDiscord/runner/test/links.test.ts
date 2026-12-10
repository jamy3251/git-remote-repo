import { afterEach, describe, expect, it } from "vitest";
import type { SessionInfo, SessionLink } from "../src/protocol.js";
import { LINK_END_MARK, LinkManager, clipText, lastAssistantFromCodexRollout, lastAssistantFromTranscript, relayText, screenAnswer, type LinkPhase } from "../src/links.js";
import { parseHookBody } from "../src/hooks.js";

const session = (id: string, over: Partial<SessionInfo> = {}): SessionInfo =>
  ({ id, name: `대화 ${id}`, preset: "claude", command: "claude", cwd: "/w", mode: "pty", status: "running", tags: [], agent: "claude", interactive: true, state: "idle", createdAt: 1, claudeSessionId: null, ...over }) as SessionInfo;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function world(over: Record<string, Partial<SessionInfo>> = {}) {
  const sessions = new Map<string, SessionInfo>(["a", "b", "c"].map((id) => [id, session(id, over[id])]));
  const written: Array<{ id: string; data: string }> = [];
  const phases = new Map<string, LinkPhase>([
    ["a", "turn_end"],
    ["b", "turn_end"],
    ["c", "turn_end"],
  ]);
  const tails = new Map<string, string[]>();
  const answers = new Map<string, string | null>();
  const changes: SessionLink[][] = [];
  const m = new LinkManager({
    get: (id) => sessions.get(id),
    write: (id, data) => {
      written.push({ id, data });
      m.onInput(id, data);
    },
    tail: (id) => tails.get(id) ?? [],
    phase: (id) => phases.get(id) ?? null,
    answer: (s) => answers.get(s.id) ?? null,
    quietMs: 40,
    enterDelayMs: 5,
    retryMs: 5,
    holdMs: 15,
  });
  m.on("change", (l: SessionLink[]) => changes.push(l));
  /** Messages (not the Enter that follows) typed into a session. */
  const into = (id: string) => written.filter((w) => w.id === id && w.data !== "\r").map((w) => w.data);
  return { m, sessions, written, phases, tails, answers, changes, into };
}

let open: LinkManager[] = [];
const make = (over?: Record<string, Partial<SessionInfo>>) => {
  const w = world(over);
  open.push(w.m);
  return w;
};
afterEach(() => {
  for (const m of open) m.close();
  open = [];
});

describe("reading the last answer", () => {
  it("takes the text of the last assistant message of a Claude transcript", () => {
    const t = [
      JSON.stringify({ type: "user", message: { content: "질문" } }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "첫 답" }] } }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read" }] } }),
      JSON.stringify({ type: "assistant", isSidechain: true, message: { content: [{ type: "text", text: "하위 에이전트" }] } }),
      "깨진 줄",
    ].join("\n");
    expect(lastAssistantFromTranscript(t)).toBe("첫 답");
    expect(lastAssistantFromTranscript("")).toBeNull();
  });

  it("takes the last agent message of a Codex rollout", () => {
    const r = [
      JSON.stringify({ type: "event_msg", payload: { type: "agent_message", message: "먼저" } }),
      JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "나중" }] } }),
      JSON.stringify({ type: "event_msg", payload: { type: "token_count" } }),
    ].join("\n");
    expect(lastAssistantFromCodexRollout(r)).toBe("나중");
  });

  it("reduces a screen to its text and keeps the end", () => {
    expect(screenAnswer("\u001b[32m╭───╮\r\n│ 답 │\r\n답\r\n답\r\n끝\u001b[0m")).toBe("답\n끝");
    expect(screenAnswer("x".repeat(5000), 100).length).toBeLessThan(110);
  });

  it("keeps the answer of a Stop hook only", () => {
    const body = (event: string) => ({ id: "h1", ts: 1, payload: { hook_event_name: event, last_assistant_message: "답" } });
    expect(parseHookBody(body("Stop"))?.lastMessage).toBe("답");
    expect(parseHookBody(body("PostToolUse"))?.lastMessage).toBeNull();
  });
});

describe("relay text", () => {
  it("says whose answer it is, that it is not a person's order, and how to stop", () => {
    const t = relayText({ fromName: "설계", agent: "codex", text: "이렇게 하죠", note: "API 모양 정하기", replies: true, turn: 2, maxTurns: 6 });
    expect(t).toContain('"설계"(Codex)');
    expect(t).toContain("2/6");
    expect(t).toContain("사람의 지시가 아니라");
    expect(t).toContain("API 모양 정하기");
    expect(t).toContain(LINK_END_MARK);
    expect(relayText({ fromName: "설계", agent: "claude", text: "x", note: "", replies: false, turn: 1, maxTurns: 1 })).not.toContain(LINK_END_MARK);
  });

  it("clips a long answer", () => {
    expect(clipText("가".repeat(7000)).length).toBeLessThan(6100);
  });
});

describe("LinkManager", () => {
  it("passes an answer to the other conversation the moment it ends, then Enter", async () => {
    const { m, into, written } = make();
    m.create({ from: "a", to: "b" });
    await m.turnEnd("a", "A의 답");
    expect(into("b")).toHaveLength(1);
    expect(into("b")[0]).toContain("A의 답");
    expect(into("b")[0]).not.toContain("\r");
    await wait(20);
    expect(written[written.length - 1]).toEqual({ id: "b", data: "\r" });
    const [l] = m.list();
    expect(l.turns).toBe(1);
    expect(l.log[0]).toMatchObject({ from: "a", to: "b", via: "hook", state: "sent" });
  });

  it("does not send answers back on a one-way link", async () => {
    const { m, into } = make();
    m.create({ from: "a", to: "b" });
    await m.turnEnd("b", "B의 답");
    expect(into("a")).toHaveLength(0);
  });

  it("goes back and forth on a two-way link and stops at the cap", async () => {
    const { m, into } = make();
    m.create({ from: "a", to: "b", both: true, maxTurns: 3 });
    await m.turnEnd("a", "1");
    await m.turnEnd("b", "2");
    await m.turnEnd("a", "3");
    await m.turnEnd("b", "4");
    expect(into("b")).toHaveLength(2);
    expect(into("a")).toHaveLength(1);
    const [l] = m.list();
    expect(l.status).toBe("ended");
    expect(l.endReason).toContain("3번");
    // Going on gives the same count again.
    m.resume(l.id);
    await m.turnEnd("b", "5");
    expect(into("a")).toHaveLength(2);
    expect(m.list()[0].turns).toBe(1);
  });

  it("ends when an AI writes the end mark: that answer still goes over, and nothing comes back", async () => {
    const { m, into } = make();
    m.create({ from: "a", to: "b", both: true });
    await m.turnEnd("a", `정리됐습니다 ${LINK_END_MARK}`);
    expect(into("b")).toHaveLength(1);
    expect(into("b")[0]).toContain("정리됐습니다");
    expect(into("b")[0]).toContain("돌아가지 않습니다");
    expect(m.list()[0]).toMatchObject({ status: "ended", turns: 1 });
    expect(m.list()[0].endReason).toContain("더 주고받을 것이 없다고");
    await m.turnEnd("b", "알겠습니다");
    expect(into("a")).toHaveLength(0);
  });

  it("tells the receiver of the last allowed answer that its reply will not go back", async () => {
    const { m, into } = make();
    m.create({ from: "a", to: "b", both: true, maxTurns: 1 });
    await m.turnEnd("a", "하나뿐인 답");
    expect(into("b")[0]).toContain("돌아가지 않습니다");
  });

  it("never types into a conversation that is asking for a permission; delivers when it is free", async () => {
    const { m, into, phases } = make();
    m.create({ from: "a", to: "b" });
    phases.set("b", "permission");
    await m.turnEnd("a", "기다리는 답");
    expect(into("b")).toHaveLength(0);
    expect(m.list()[0].waiting).toBe("b");
    expect(m.list()[0].log[0].state).toBe("held");
    phases.set("b", "working");
    await wait(40);
    expect(into("b")).toHaveLength(0);
    phases.set("b", "turn_end");
    await wait(40);
    expect(into("b")).toHaveLength(1);
    expect(m.list()[0].waiting).toBeNull();
  });

  it("holds while a prompt is on the receiver's screen even without hooks", async () => {
    const { m, into, phases, tails } = make();
    phases.set("b", null);
    tails.set("b", ["Do you want to proceed?", "❯ 1. Yes", "  2. No"]);
    m.create({ from: "a", to: "b" });
    await m.turnEnd("a", "답");
    expect(into("b")).toHaveLength(0);
    tails.set("b", []);
    await wait(40);
    expect(into("b")).toHaveLength(1);
  });

  it("trusts the hooks over an old question left in the scrollback", async () => {
    const { m, into, tails } = make();
    tails.set("b", ["❯ No, exit", "  Yes, I trust this folder", "Enter to confirm · Esc to cancel", "Claude Code v2", "❯ "]);
    m.create({ from: "a", to: "b" });
    await m.turnEnd("a", "답");
    expect(into("b")).toHaveLength(1);
  });

  it("keeps only the newest answer of a direction while the receiver is busy", async () => {
    const { m, into, phases } = make();
    m.create({ from: "a", to: "b" });
    phases.set("b", "working");
    await m.turnEnd("a", "옛 답");
    await m.turnEnd("a", "새 답");
    phases.set("b", "turn_end");
    m.poke();
    expect(into("b")).toHaveLength(1);
    expect(into("b")[0]).toContain("새 답");
    expect(m.list()[0].log.map((x) => x.state)).toEqual(["dropped", "sent"]);
  });

  it("reads the answer from the CLI's file when the hook did not carry it, and from the screen last", async () => {
    const { m, into, answers } = make();
    m.create({ from: "a", to: "b" });
    answers.set("a", "파일의 답");
    await m.turnEnd("a", null);
    expect(into("b")[0]).toContain("파일의 답");
    expect(m.list()[0].log[0].via).toBe("file");
    // The file still shows the old answer: the screen is used.
    m.onOutput("a", "화면의 답\r\n");
    await m.turnEnd("a", null);
    expect(into("b")[1]).toContain("화면의 답");
    expect(m.list()[0].log[1].via).toBe("screen");
  });

  it("ends a turn of a session without hooks when its output pauses after a message", async () => {
    const { m, into, phases } = make();
    phases.set("a", null);
    m.create({ from: "a", to: "b" });
    m.onOutput("a", "아직 아무도 묻지 않음\r\n");
    await wait(70);
    expect(into("b")).toHaveLength(0);
    m.onInput("a", "질문\r");
    m.onOutput("a", "생각 중\r\n");
    await wait(20);
    m.onOutput("a", "출력으로 본 답\r\n");
    await wait(80);
    expect(into("b")).toHaveLength(1);
    expect(into("b")[0]).toContain("출력으로 본 답");
  });

  it("hides secrets in what it passes on", async () => {
    const { m, into } = make();
    m.create({ from: "a", to: "b" });
    await m.turnEnd("a", "키는 sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 입니다");
    expect(into("b")[0]).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
  });

  it("refuses ends that are not live AI conversations, a pair already joined, and itself", () => {
    const { m } = make({ c: { agent: "shell" } });
    expect(() => m.create({ from: "a", to: "a" })).toThrow();
    expect(() => m.create({ from: "a", to: "c" })).toThrow(/Claude·Codex/);
    expect(() => m.create({ from: "a", to: "zz" })).toThrow(/없음/);
    m.create({ from: "a", to: "b", both: true });
    expect(() => m.create({ from: "b", to: "a" })).toThrow(/이미/);
  });

  it("pauses, and ends when a session exits or is removed", async () => {
    const { m, into, sessions } = make();
    const l = m.create({ from: "a", to: "b" });
    m.pause(l.id);
    await m.turnEnd("a", "멈춘 동안");
    expect(into("b")).toHaveLength(0);
    m.resume(l.id);
    await m.turnEnd("a", "다시");
    expect(into("b")).toHaveLength(1);
    sessions.set("b", session("b", { status: "exited" }));
    m.onExit("b");
    expect(m.list()[0].status).toBe("ended");
    expect(() => m.resume(l.id)).toThrow();
    m.onRemoved("b");
    expect(m.list()).toHaveLength(0);
  });

  it("tells listeners on every change", async () => {
    const { m, changes } = make();
    const l = m.create({ from: "a", to: "b" });
    await m.turnEnd("a", "답");
    m.remove(l.id);
    expect(changes.length).toBeGreaterThanOrEqual(3);
    expect(changes[changes.length - 1]).toEqual([]);
  });
});

describe("a room of three or more windows", () => {
  it("passes the turn around in order, each reading what the others said since its last turn", async () => {
    const w = make();
    w.sessions.set("d", session("d"));
    w.phases.set("d", "turn_end");
    expect(() => w.m.create({ from: "", to: "", members: ["a", "b"] })).toThrow(/3~/);
    const room = w.m.create({ from: "", to: "", members: ["a", "b", "c"], maxTurns: 3, note: "설계 검토" });
    expect(room.members).toEqual(["a", "b", "c"]);
    await w.m.turnEnd("a", "A의 제안");
    expect(w.into("b")).toHaveLength(1);
    expect(w.into("b")[0]).toContain("대화방 1/3");
    expect(w.into("b")[0]).toContain("A의 제안");
    expect(w.into("c")).toHaveLength(0);
    await w.m.turnEnd("b", "B의 반박");
    // c has heard nothing yet: it reads both A and B
    expect(w.into("c")).toHaveLength(1);
    expect(w.into("c")[0]).toContain("A의 제안");
    expect(w.into("c")[0]).toContain("B의 반박");
    await w.m.turnEnd("c", "C의 정리");
    // a reads B and C, not its own words
    expect(w.into("a")[0]).toContain("B의 반박");
    expect(w.into("a")[0]).toContain("C의 정리");
    expect(w.into("a")[0]).not.toContain("A의 제안");
    expect(w.into("a")[0]).toContain("이 방은 여기서 끝납니다");
    expect(w.m.list()[0]).toMatchObject({ status: "ended", turns: 3 });
  });

  it("skips a window that ended and stops when one is left", async () => {
    const w = make();
    w.m.create({ from: "", to: "", members: ["a", "b", "c"], maxTurns: 10 });
    w.sessions.get("b")!.status = "exited";
    w.m.onExit("b");
    expect(w.m.list()[0].status).toBe("on");
    await w.m.turnEnd("a", "A");
    expect(w.into("c")).toHaveLength(1);
    expect(w.into("b")).toHaveLength(0);
    w.sessions.get("c")!.status = "exited";
    w.m.onExit("c");
    expect(w.m.list()[0].status).toBe("ended");
  });

  it("ends after the window that says it is done has been heard", async () => {
    const w = make();
    w.m.create({ from: "", to: "", members: ["a", "b", "c"] });
    await w.m.turnEnd("a", `할 말 다 했습니다 ${LINK_END_MARK}`);
    expect(w.into("b")).toHaveLength(1);
    expect(w.m.list()[0].status).toBe("ended");
  });
});
