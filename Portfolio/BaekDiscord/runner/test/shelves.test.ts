import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Library, OWNER } from "../src/library.js";
import { buildShelves, classify, moveItems, shelfRoutes, type ShelfDeps, type ShelfView } from "../src/shelves.js";
import { createNote } from "../src/trouble.js";

let root: string;
let dataDir: string;
let library: Library;
let deps: ShelfDeps;
const me = { name: "정모", kind: "person" as const };
const put = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
const LONG = "결제는 카드와 계좌이체를 받는다. 환불은 칠 일 안에 가능하다. 주문 서버가 결제 결과를 저장하고 화면은 결과만 보여 준다. 실패하면 세 번까지 다시 시도하고 그 뒤에는 사람에게 알린다.";
const all = (v: ShelfView) => v.shelves.flatMap((s) => s.items);
const find = (v: ShelfView, key: string) => all(v).find((i) => i.key === key);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "shelves-"));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "shelves-data-"));
  library = new Library({ dataDir });
  deps = { resolveRoot: (c) => c, library, dataDir };
  execFileSync("git", ["init", "-q"], { cwd: root });
  put(".devhub/charter.md", "# 기획 기준\n\n- [F1] 결제는 카드와 계좌이체\n- [F2] 로그인은 이메일\n");
  put("README.md", "# 우리 가게\n\n처음 온 사람은 여기부터 읽으세요. 설치 방법은 아래에.\n");
  put("docs/designs/pay.md", `# 결제 흐름\n\nF1을 따른다. ${LONG}\n`);
  put("docs/pay-copy.md", `# 결제 흐름 사본\n\nF1을 따른다. ${LONG}\n`);
});
afterEach(() => {
  for (const d of [root, dataDir]) fs.rmSync(d, { recursive: true, force: true });
});

describe("shelves", () => {
  it("places by rule with a reason", () => {
    expect(classify({ ref: "docs/adr/001.md", title: "x" }).shelf).toBe("decision");
    expect(classify({ ref: "web/CLAUDE.md", title: "x" }).shelf).toBe("design");
    expect(classify({ ref: null, title: "9월 회의록" })).toEqual({ shelf: "decision", reason: '제목에 "회의록"' });
    expect(classify({ ref: null, title: "그냥 글", tags: ["논문"] }).shelf).toBe("research");
    expect(classify({ ref: "docs/x.md", title: "그냥 글" }).shelf).toBe("reference");
  });

  it("collects files, notes and fixed-item links, and points at empty shelves", () => {
    const n = createNote(root, { title: "웹훅 중복", symptom: "F1 결제가 두 번 저장된다" }, me);
    const v = buildShelves(deps, root, OWNER);
    expect(find(v, "file:.devhub/charter.md")?.shelf).toBe("plan");
    expect(find(v, "file:docs/designs/pay.md")).toMatchObject({ shelf: "design", title: "결제 흐름", fixed: ["F1"] });
    expect(find(v, `file:.devhub/trouble/${n.id}/note.md`)).toMatchObject({ shelf: "trouble", title: "웹훅 중복", fixed: ["F1"] });
    expect(v.fixed.find((f) => f.id === "F2")?.items).toBe(0);
    expect(v.hints.some((h) => h.startsWith("조사·근거"))).toBe(true);
    expect(v.hints.some((h) => h.includes("F2"))).toBe(true);
    expect(find(v, "file:docs/pay-copy.md")?.duplicates[0]).toMatchObject({ key: "file:docs/designs/pay.md" });
    expect(find(v, "file:README.md")?.duplicates).toEqual([]);
  });

  it("uses commit time for age, and records of the past do not go stale", () => {
    put(".devhub/minutes/m1.md", "# 첫 회의\n\n결제부터 만들기로 했다. 담당은 정모.\n");
    const env = { ...process.env, GIT_AUTHOR_DATE: "2024-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2024-01-01T00:00:00Z" };
    execFileSync("git", ["add", "-A"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.com", "commit", "-qm", "x"], { cwd: root, env });
    put("README.md", "# 우리 가게\n\n방금 고친 글이라 오래되지 않았다. 설치 방법은 아래에.\n");
    const v = buildShelves(deps, root, OWNER);
    expect(find(v, "file:docs/designs/pay.md")?.stale).toBe(true);
    expect(find(v, "file:.devhub/minutes/m1.md")?.stale).toBe(false);
    expect(find(v, "file:README.md")?.stale).toBe(false);
  });

  it("keeps private items out of the repository and out of other people's view", async () => {
    const priv = (await library.add({ root, source: { kind: "paste", text: `# 비밀 연봉표\n\n${LONG}` }, by: "정모", visibility: "private" })).item;
    const team = (await library.add({ root, source: { kind: "paste", text: "# 공개 조사\n\n시장 조사 내용을 정리한 글입니다. 경쟁사는 셋." }, by: "정모", visibility: "team" })).item;
    expect(moveItems(deps, root, [`lib:${priv.id}`, `lib:${team.id}`], "people", me, OWNER)).toBe(2);
    const shared = fs.readFileSync(path.join(root, ".devhub", "shelves.json"), "utf8");
    expect(shared).toContain(team.id);
    expect(shared).not.toContain(priv.id);
    expect(find(buildShelves(deps, root, OWNER), `lib:${priv.id}`)?.shelf).toBe("people");

    const other = { name: "민수", owner: false };
    const seen = buildShelves(deps, root, other);
    expect(find(seen, `lib:${priv.id}`)).toBeUndefined();
    expect(JSON.stringify(seen)).not.toContain("연봉표");
    expect(() => moveItems(deps, root, [`lib:${priv.id}`], "plan", { name: "민수", kind: "person" }, other)).toThrow("없습니다");
    const md = (await shelfRoutes(deps, "GET", "/shelves/index", new URL(`http://x/?cwd=${encodeURIComponent(root)}`), async () => ({}), me, OWNER))!.body as { markdown: string };
    expect(md.markdown).toContain("공개 조사");
    expect(md.markdown).not.toContain("연봉표");

    // Taken back from the team: the next move clears it from the shared file.
    library.setVisibility(root, [team.id], "private", [], "정모");
    moveItems(deps, root, ["file:README.md"], "plan", me, OWNER);
    expect(fs.readFileSync(path.join(root, ".devhub", "shelves.json"), "utf8")).not.toContain(team.id);
  });

  it("moves are for people, can be undone, and never overwrite a broken file", () => {
    expect(() => moveItems(deps, root, ["file:README.md"], "plan", { name: "Claude", kind: "ai" }, OWNER)).toThrow("사람만");
    expect(() => moveItems(deps, root, ["file:../x.md"], "plan", me, OWNER)).toThrow("없습니다");
    moveItems(deps, root, ["file:README.md"], "plan", me, OWNER);
    expect(find(buildShelves(deps, root, OWNER), "file:README.md")).toMatchObject({ shelf: "plan", moved: { by: "정모" } });
    moveItems(deps, root, ["file:README.md"], "auto", me, OWNER);
    expect(find(buildShelves(deps, root, OWNER), "file:README.md")).toMatchObject({ shelf: "people", moved: null });
    put(".devhub/shelves.json", "<<<<<<< HEAD\n{}");
    expect(() => moveItems(deps, root, ["file:README.md"], "plan", me, OWNER)).toThrow("병합 충돌");
  });
});
