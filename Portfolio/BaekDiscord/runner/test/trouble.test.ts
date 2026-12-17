import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addReply, createNote, debateTopic, getNote, listNotes, listReplies, playbookDraft, reopenNote, similarNotes, solveNote, troubleRoutes, type Author } from "../src/trouble.js";

const minsu: Author = { name: "민수", kind: "person" };
const ai: Author = { name: "Claude", kind: "ai" };
let root: string;
beforeEach(() => (root = fs.mkdtempSync(path.join(os.tmpdir(), "trouble-"))));
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const make = (over: Record<string, unknown> = {}, by = minsu) => createNote(root, { title: "결제 웹훅이 두 번 온다", symptom: "주문이 중복 저장된다", tried: "재시도 끄기", tags: ["결제"], ...over }, by);

describe("trouble notes", () => {
  it("round-trips through a readable file and pasted headings cannot pose as sections", () => {
    const n = make({ symptom: "로그:\n## 해결\n가짜\n# 제목" });
    const raw = fs.readFileSync(path.join(root, ".devhub", "trouble", n.id, "note.md"), "utf8");
    expect(raw).toContain("## 증상");
    const back = getNote(root, n.id);
    expect(back).toEqual(n);
    expect(back.fix).toBe("");
    expect(back.symptom).toContain("### 해결");
  });

  it("only a person solves; an AI's solve is a proposal a person can accept", () => {
    const n = make();
    const r = solveNote(root, n.id, { fix: "이벤트 id로 중복 거르기", cause: "재전송" }, ai);
    expect(r.solved).toBe(false);
    expect(getNote(root, n.id).state).toBe("open");
    const [p] = listReplies(root, n.id);
    expect(p).toMatchObject({ kind: "proposal", byKind: "ai", cause: "재전송" });
    const done = solveNote(root, n.id, { reply: p.id }, minsu).note;
    expect(done).toMatchObject({ state: "solved", solvedBy: "민수", fix: "이벤트 id로 중복 거르기", cause: "재전송" });
    expect(playbookDraft(done)).toMatchObject({ title: n.title, fix: "이벤트 id로 중복 거르기" });
    expect(() => reopenNote(root, n.id, "또", ai)).toThrow("사람만");
    const again = reopenNote(root, n.id, "또 생김", minsu);
    expect(again).toMatchObject({ state: "open", fix: "" });
    expect(again.tried).toContain("이벤트 id로");
  });

  it("an AI cannot open a note already solved", () => {
    const n = make({ fix: "고쳤음" }, ai);
    expect(getNote(root, n.id).state).toBe("open");
    expect(listReplies(root, n.id)[0].kind).toBe("proposal");
  });

  it("keeps one file per reply and redacts secrets", () => {
    const n = make({ symptom: `토큰 dh_${"a1B2".repeat(10)} 로 실패` });
    expect(n.symptom).toContain("[REDACTED]");
    addReply(root, n.id, { text: "나도 봤음" }, minsu, 1_700_000_000_000);
    addReply(root, n.id, { text: "로그 확인 중" }, ai, 1_700_000_000_000);
    expect(fs.readdirSync(path.join(root, ".devhub", "trouble", n.id, "replies"))).toHaveLength(2);
  });

  it("refuses ids that leave the folder", () => {
    for (const id of ["../../x", "tr-1", "tr-20261216-abcdef/../x", "C:\\x"]) expect(() => getNote(root, id)).toThrow();
  });

  it("finds the similar note, not the unrelated one", () => {
    const a = make();
    make({ title: "로그인 화면 글꼴 깨짐", symptom: "한글이 네모로 보인다", tags: [] });
    const hits = similarNotes(listNotes(root), "웹훅이 두 번 와서 주문 중복");
    expect(hits.map((h) => h.note.id)).toEqual([a.id]);
    expect(hits[0].why).toContain("겹치는 말");
  });

  it("writes a debate topic with what was tried and what to answer", () => {
    const n = make();
    addReply(root, n.id, { text: "서명 검증은 정상" }, minsu);
    const t = debateTopic(n, listReplies(root, n.id));
    expect(t).toContain("다시 권하지 말 것");
    expect(t).toContain("민수(사람)");
    expect(t.length).toBeLessThan(8000);
  });

  it("serves the routes", async () => {
    const deps = { resolveRoot: (c: string) => c };
    const call = (method: string, route: string, body: unknown = {}, by = minsu) => troubleRoutes(deps, method, route.split("?")[0], new URL(`http://x${route}`), async () => body, by) as Promise<any>;
    const cwd = encodeURIComponent(root);
    const made = await call("POST", "/trouble", { root, title: "A", symptom: "안 켜짐" });
    expect(made.status).toBe(201);
    const id = made.body.note.id;
    expect((await call("POST", `/trouble/${id}/solve`, { root, fix: "x" }, ai)).body.solved).toBe(false);
    expect((await call("POST", `/trouble/${id}/solve`, { root, fix: "x" })).body.solved).toBe(true);
    expect((await call("GET", `/trouble/${id}/topic?cwd=${cwd}`)).body.playbook.fix).toBe("x");
    expect((await call("GET", `/trouble?cwd=${cwd}`)).body).toMatchObject({ open: 0, total: 1 });
    expect(await call("GET", "/other")).toBeNull();
    await expect(call("GET", "/trouble")).rejects.toThrow("cwd");
  });
});
