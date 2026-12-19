import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cleanParticipants, DebateRoom, roundPrompt, type Debate } from "../src/debate.js";

const until = async (fn: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

function fakeRoom(opts: { webWaitMs?: number; failCodex?: boolean } = {}) {
  const prompts: Array<{ who: string; prompt: string }> = [];
  const room = new DebateRoom({
    claude: async (p) => {
      prompts.push({ who: "claude", prompt: p });
      return p.includes("정리 담당") ? "### 합의한 것\n캐시를 쓴다\n### 바로 할 일\n- cache.ts 추가" : `claude 답 ${prompts.filter((x) => x.who === "claude").length} sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123`;
    },
    codex: async (p) => {
      prompts.push({ who: "codex", prompt: p });
      if (opts.failCodex) throw new Error("로그인 필요");
      return `codex 답 ${prompts.filter((x) => x.who === "codex").length}`;
    },
    local: async (p) => {
      prompts.push({ who: "local", prompt: p });
      return "로컬 답";
    },
    webWaitMs: opts.webWaitMs ?? 2000,
  });
  return { room, prompts };
}

describe("debate room", () => {
  it("names participants and refuses a debate nobody can sum up", () => {
    expect(cleanParticipants([{ kind: "claude" }, { kind: "claude", model: "haiku" }, { kind: "web" }, { kind: "gpt" }]).map((p) => p.label)).toEqual(["Claude", "Claude 2 (haiku)", "웹 AI"]);
    const { room } = fakeRoom();
    expect(() => room.start({ topic: "x", cwd: ".", participants: [{ kind: "claude" }] })).toThrow(/둘 이상/);
    expect(() => room.start({ topic: "x", cwd: ".", participants: [{ kind: "web" }, { kind: "web" }] })).toThrow(/정리를 맡을/);
    expect(() => room.start({ topic: " ", cwd: ".", participants: [{ kind: "claude" }, { kind: "codex" }] })).toThrow(/주제/);
  });

  it("runs rounds where each sees the others, then the moderator sums up", async () => {
    const { room, prompts } = fakeRoom();
    const d = room.start({ topic: "캐시를 넣을까?", cwd: "D:/p", participants: [{ kind: "claude" }, { kind: "codex" }, { kind: "local" }], rounds: 2 });
    await until(() => room.get(d.id)!.state === "done");
    const done = room.get(d.id)!;
    expect(done.turns.map((t) => `${t.round}:${t.who}`).sort()).toEqual(["1:claude-1", "1:codex-2", "1:local-3", "2:claude-1", "2:codex-2", "2:local-3"]);
    expect(done.verdict).toContain("캐시를 쓴다");
    // round 2 shows the others' round-1 answers, not one's own as "others"
    const r2codex = prompts.filter((p) => p.who === "codex")[1].prompt;
    expect(r2codex).toContain("### Claude");
    expect(r2codex).toContain("로컬 답");
    expect(r2codex).toContain("## 당신의 지난 답\ncodex 답 1");
    // secrets are masked in what is kept
    expect(JSON.stringify(done.turns)).not.toContain("sk-ant-api03-ABCDEFGHIJ");
  });

  it("goes on when one participant fails, and records why", async () => {
    const { room } = fakeRoom({ failCodex: true });
    const d = room.start({ topic: "t", cwd: ".", participants: [{ kind: "claude" }, { kind: "codex" }], rounds: 1 });
    await until(() => room.get(d.id)!.state === "done");
    const t = room.get(d.id)!.turns.find((x) => x.who === "codex-2")!;
    expect(t).toMatchObject({ error: true });
    expect(t.text).toContain("로그인 필요");
  });

  it("waits for a web AI's post each round, and shows it what to answer", async () => {
    const { room } = fakeRoom();
    const d = room.start({ topic: "웹도 참여", cwd: ".", participants: [{ kind: "claude" }, { kind: "web", label: "ChatGPT" }], rounds: 2 });
    await until(() => room.get(d.id)!.state === "waiting-web");
    const ask = room.prompt(d.id, null);
    expect(ask.for?.label).toBe("ChatGPT");
    expect(ask.prompt).toContain("1라운드");
    expect(() => room.post(d.id, "ChatGPT", "엉뚱한 라운드", 2)).toThrow(/지금은 1라운드/);
    room.post(d.id, "ChatGPT", "웹 답 1", 1);
    expect(() => room.post(d.id, "ChatGPT", "또")).toThrow();
    await until(() => room.get(d.id)!.round === 2 && room.get(d.id)!.state === "waiting-web");
    expect(room.prompt(d.id, "ChatGPT").prompt).toContain("claude 답 1");
    room.post(d.id, null, "웹 답 2");
    await until(() => room.get(d.id)!.state === "done");
    expect(room.get(d.id)!.turns.filter((t) => t.who === "web-2").map((t) => t.text)).toEqual(["웹 답 1", "웹 답 2"]);
  });

  it("goes on without a web AI that does not answer in time, and can be stopped", async () => {
    const { room } = fakeRoom({ webWaitMs: 50 });
    const d = room.start({ topic: "t", cwd: ".", participants: [{ kind: "claude" }, { kind: "web" }], rounds: 1 });
    await until(() => room.get(d.id)!.state === "done");
    expect(room.get(d.id)!.turns.map((t) => t.who)).toEqual(["claude-1"]);
    const slow = fakeRoom({ webWaitMs: 60_000 }).room;
    const s = slow.start({ topic: "t", cwd: ".", participants: [{ kind: "claude" }, { kind: "web" }], rounds: 2 });
    await until(() => slow.get(s.id)!.state === "waiting-web");
    expect(slow.stop(s.id).state).toBe("stopped");
    await new Promise((r) => setTimeout(r, 30));
    expect((slow.get(s.id) as Debate).state).toBe("stopped");
  });

  it("stays stopped when stopped while the conclusion is being written", async () => {
    let finish: (s: string) => void = () => {};
    const seen: string[] = [];
    const room = new DebateRoom({
      claude: (p) => (p.includes("정리 담당") ? new Promise<string>((r) => (finish = r)) : Promise.resolve("답")),
      codex: async () => "답",
      local: async () => "답",
      onChange: (d) => seen.push(d.state),
    });
    const d = room.start({ topic: "t", cwd: ".", participants: [{ kind: "claude" }, { kind: "codex" }], rounds: 1 });
    const unset = finish;
    await until(() => finish !== unset);
    room.stop(d.id);
    finish("늦은 정리");
    await new Promise((r) => setTimeout(r, 30));
    expect(room.get(d.id)).toMatchObject({ state: "stopped", verdict: null });
    expect(seen).not.toContain("done");
  });

  it("removes an ended debate for good, never a running one", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-debate-"));
    try {
      const deps = { claude: async () => "답", codex: async () => "답", local: async () => "답", webWaitMs: 60_000 };
      const room = new DebateRoom(deps, dir);
      const keep = room.start({ topic: "남길 것", cwd: ".", participants: [{ kind: "claude" }, { kind: "codex" }], rounds: 1 });
      await until(() => room.get(keep.id)!.state === "done");
      const d = room.start({ topic: "지울 것", cwd: ".", participants: [{ kind: "claude" }, { kind: "web" }], rounds: 1 });
      await until(() => room.get(d.id)!.state === "waiting-web");
      expect(() => room.remove(d.id)).toThrow(/먼저 멈추세요/);
      room.stop(d.id);
      room.remove(d.id);
      expect(() => room.remove(d.id)).toThrow(/없습니다/);
      await new Promise((r) => setTimeout(r, 30));
      // a restarted runner does not bring it back
      expect(new DebateRoom(deps, dir).list().map((x) => x.id)).toEqual([keep.id]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("asks for answers first, critique after", () => {
    const d = { topic: "주제", cwd: "c", participants: cleanParticipants([{ kind: "claude" }, { kind: "codex" }]), turns: [], rounds: 2 } as unknown as Debate;
    expect(roundPrompt(d, d.participants[0], 1)).toMatch(/다른 참여자의 답을 보기 전에/);
    expect(roundPrompt(d, d.participants[0], 2)).toMatch(/맞는 점·틀린 점/);
  });
});
