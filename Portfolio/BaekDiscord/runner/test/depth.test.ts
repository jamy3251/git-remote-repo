import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { claudeProjectSlug, findConversation, matchDepth, planTakeover, workState } from "../src/takeover.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-depth-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const claude = path.join(scratch, "claude");
const codex = path.join(scratch, "codex");
const proj = path.join(scratch, "shop");
fs.mkdirSync(proj, { recursive: true });
const homes = { claude, codex };
const jl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const CID = "11111111-2222-3333-4444-666666666666";
const XID = "01a2aaaa-bbbb-7ccc-8ddd-ffffffffffff";
const cdir = path.join(claude, "projects", claudeProjectSlug(proj));
fs.mkdirSync(cdir, { recursive: true });
const said = (text: string, tool?: unknown) => ({ type: "assistant", sessionId: CID, cwd: proj, message: { model: "claude-opus-5-5", role: "assistant", content: [{ type: "thinking", thinking: "" }, { type: "text", text }, ...(tool ? [tool] : [])] } });
fs.writeFileSync(
  path.join(cdir, `${CID}.jsonl`),
  jl([
    { type: "user", sessionId: CID, cwd: proj, message: { role: "user", content: "결제 실패 원인 찾고 고쳐줘" } },
    said("살펴보겠습니다.", { type: "tool_use", name: "TaskCreate", input: { subject: "재현하기" } }),
    said("두 번째.", { type: "tool_use", name: "TaskCreate", input: { subject: "원인 고치기" } }),
    said("세 번째.", { type: "tool_use", name: "TaskCreate", input: { subject: "시험 추가" } }),
    said("재현했습니다.", { type: "tool_use", name: "TaskUpdate", input: { taskId: "1", status: "completed" } }),
    said("원인은 재시도 때 같은 주문 번호를 다시 쓰는 것입니다. 그래서 멱등 키를 주문마다 새로 만들기로 했습니다.", { type: "tool_use", name: "TaskUpdate", input: { taskId: "2", status: "in_progress" } }),
    said("- 이건 목록일 뿐이라 이유가 아닙니다 때문에"),
    { type: "system", effort: "high", perTurnEffort: "high" },
  ]),
);
const xdir = path.join(codex, "sessions", "2026", "12", "16");
fs.mkdirSync(xdir, { recursive: true });
fs.writeFileSync(
  path.join(xdir, `rollout-2026-12-16T10-00-00-${XID}.jsonl`),
  jl([
    { type: "session_meta", payload: { id: XID, cwd: proj, timestamp: "2026-12-16T10:00:00Z" } },
    { type: "turn_context", payload: { model: "gpt-6-mini", effort: "low" } },
    { type: "event_msg", payload: { type: "user_message", message: "버튼 색 바꿔" } },
    { type: "response_item", payload: { type: "function_call", name: "update_plan", arguments: JSON.stringify({ plan: [{ step: "색 찾기", status: "completed" }, { step: "바꾸기", status: "pending" }] }) } },
    { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "브랜드 색 대신 회색을 쓰기로 했습니다, 대비가 낮아서요." }] } },
  ]),
);

describe("taking over at the same depth", () => {
  it("reads the model, effort, plan and reasons each AI left", () => {
    const c = findConversation("claude", CID, homes)!;
    expect(c).toMatchObject({ model: "claude-opus-5-5", effort: "high" });
    expect(workState(c)).toEqual({ plan: ["[x] 재현하기", "[~] 원인 고치기", "[ ] 시험 추가"], reasons: ["원인은 재시도 때 같은 주문 번호를 다시 쓰는 것입니다.", "그래서 멱등 키를 주문마다 새로 만들기로 했습니다."] });
    const x = findConversation("codex", XID, homes)!;
    expect(x).toMatchObject({ model: "gpt-6-mini", effort: "low" });
    expect(workState(x)).toEqual({ plan: ["[x] 색 찾기", "[ ] 바꾸기"], reasons: ["브랜드 색 대신 회색을 쓰기로 했습니다, 대비가 낮아서요."] });
  });

  it("keeps the depth on the AI that takes over, and says so in the brief", () => {
    const c = findConversation("claude", CID, homes)!;
    expect(matchDepth(c, "codex")).toMatchObject({ depth: "deep", model: null, effort: "high" });
    const toCodex = planTakeover(c, "codex", { ...homes, stopAt: scratch });
    expect(toCodex).toMatchObject({ preset: "codex", model: null, effort: "high", depth: "deep" });
    const brief = fs.readFileSync(toCodex.file, "utf8");
    for (const s of ["## 앞선 AI의 사고 수준", "claude-opus-5-5, 생각 깊이 high", "같은 깊이로 이어가세요", "- [~] 원인 고치기", "멱등 키를 주문마다"]) expect(brief).toContain(s);
    // the same AI resuming its own conversation keeps its model and only carries the effort
    expect(planTakeover(c, "claude", { ...homes, stopAt: scratch })).toMatchObject({ resume: CID, effort: "high", depth: "deep" });
    expect(planTakeover(c, "claude", { ...homes, stopAt: scratch }).model).toBeUndefined();
    // a light Codex job handed to Claude goes to a light model, not the strongest
    expect(planTakeover(findConversation("codex", XID, homes)!, "claude", { ...homes, stopAt: scratch })).toMatchObject({ model: "haiku", effort: "low" });
    // and a person can turn it off
    expect(planTakeover(c, "codex", { ...homes, stopAt: scratch, keepDepth: false }).effort).toBeUndefined();
  });
});
