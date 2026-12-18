import { describe, expect, it } from "vitest";
import { answerWithTools, type RoomTool } from "../src/room.js";

/** A model that replies with the given lines in turn, and remembers what it was shown. */
function script(...replies: Array<string | null>) {
  const seen: Array<Array<{ role: string; content: string }>> = [];
  let i = 0;
  return {
    seen,
    complete: async (_system: string, messages: Array<{ role: "user" | "assistant"; content: string }>) => {
      seen.push(messages.map((m) => ({ ...m })));
      return replies[Math.min(i++, replies.length - 1)];
    },
  };
}

const calls: Array<Record<string, unknown>> = [];
const tools: Record<string, RoomTool> = {
  align_check: { doc: "align_check", run: (a) => (calls.push(a), "기준과 맞음") },
  agenda_propose: {
    doc: "agenda_propose",
    run: () => {
      throw new Error("선택지가 둘 이상 필요합니다");
    },
  },
};

describe("the room's AI with tools", () => {
  it("checks first, then answers with what it found", async () => {
    calls.length = 0;
    const b = script('{"tool":"align_check","args":{"text":"vue로 다시"}}', '확인했어요 {"say":"기준에 맞습니다. 진행해도 됩니다."}');
    const r = await answerWithTools(b, "sys", "대화", tools);
    expect(r).toEqual({ text: "기준에 맞습니다. 진행해도 됩니다.", used: ["align_check"] });
    expect(calls).toEqual([{ text: "vue로 다시" }]);
    expect(b.seen[1].at(-1)!.content).toContain("기준과 맞음");
  });

  it("takes plain words as the answer, for a model that ignores the format", async () => {
    expect(await answerWithTools(script("그냥 답합니다."), "sys", "대화", tools)).toEqual({ text: "그냥 답합니다.", used: [] });
    expect((await answerWithTools(script(null), "sys", "대화", tools)).text).toBe("");
  });

  it("hands a failing or unknown tool back as a result, not a crash", async () => {
    const b = script('{"tool":"agenda_propose","args":{}}', '{"tool":"rm_rf","args":{}}', '{"say":"안건은 선택지가 둘 있어야 해서 못 올렸어요."}');
    const r = await answerWithTools(b, "sys", "대화", tools);
    expect(r.text).toMatch(/못 올렸어요/);
    expect(b.seen[1].at(-1)!.content).toContain("선택지가 둘 이상");
    expect(b.seen[2].at(-1)!.content).toContain("그런 도구는 없습니다");
  });

  it("stops calling tools after the limit and asks for the answer", async () => {
    calls.length = 0;
    const loop = '{"tool":"align_check","args":{"text":"x"}}';
    const b = script(loop, loop, loop, loop, loop);
    const r = await answerWithTools(b, "sys", "대화", tools, 2);
    expect(calls).toHaveLength(2);
    expect(r.text).toBe("답을 정리하지 못했습니다");
    expect(b.seen.at(-1)!.at(-1)!.content).toContain("더 쓸 수 없습니다");
  });
});
