import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WhereBook, codeBelow, commonFolder, placeBlock, placeOf } from "../src/where.js";

const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "devhub-where-")));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const mk = (...parts: string[]) => {
  const p = path.join(scratch, ...parts);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  return p;
};
const file = (rel: string, text = "") => fs.writeFileSync(mk(rel), text);

// ws/            no code here (a workspace folder)
//   app/         package.json, src/a.ts
//   server/      go.mod
// mono/          package.json at the root of a monorepo
//   packages/web package.json
file("ws/README.md");
file("ws/app/package.json", "{}");
file("ws/app/src/a.ts");
file("ws/server/go.mod");
file("solo/notes/x.md");
file("solo/only/pyproject.toml");
file("mono/package.json", "{}");
file("mono/packages/web/package.json", "{}");
file("mono/packages/web/src/b.ts");

describe("where the code is", () => {
  it("finds code below a folder that has none", () => {
    expect(codeBelow(path.join(scratch, "ws")).map((p) => path.basename(p)).sort()).toEqual(["app", "server"]);
    const split = placeOf({ work: path.join(scratch, "ws") }, null);
    expect(split).toMatchObject({ differs: true, code: path.join(scratch, "ws") });
    expect(split.candidates).toHaveLength(2);
    expect(split.why).toContain("2곳");
    const one = placeOf({ work: path.join(scratch, "solo") }, null);
    expect(one).toMatchObject({ differs: true, code: path.join(scratch, "solo", "only") });
  });

  it("says nothing for a folder that is the code", () => {
    expect(placeOf({ work: path.join(scratch, "ws", "app") }, null)).toMatchObject({ differs: false, why: "" });
  });

  it("points at the package the changes landed in, not the deep folder of the files", () => {
    const repo = path.join(scratch, "mono");
    expect(commonFolder(repo, ["packages/web/src/b.ts", "packages/web/package.json"])).toBe(path.join(repo, "packages", "web"));
    const p = placeOf({ work: repo, repoRoot: repo, files: ["packages/web/src/b.ts"] }, null);
    expect(p).toMatchObject({ differs: true, code: path.join(repo, "packages", "web") });
    expect(p.why).toContain("바뀐 파일");
  });

  it("an isolated session points back at the folder it was asked to work in", () => {
    const p = placeOf({ work: path.join(scratch, ".devhub-worktrees", "x", "s1"), original: path.join(scratch, "ws", "app") }, null);
    expect(p).toMatchObject({ differs: true, code: path.join(scratch, "ws", "app") });
    expect(p.why).toContain("격리");
  });

  it("learns where sessions started in a folder changed things, and a person's confirmation wins", () => {
    const book = new WhereBook(path.join(scratch, "where.json"));
    const ws = path.join(scratch, "ws");
    book.learn(ws, path.join(ws, "server"));
    book.learn(ws, path.join(ws, "server"));
    book.learn(ws, path.join(ws, "app"));
    let p = placeOf({ work: ws }, book);
    expect(p).toMatchObject({ differs: true, code: path.join(ws, "server") });
    expect(p.why).toContain("2번");
    book.setMemo(ws, { code: path.join(ws, "app"), memo: "앱만 고침. 서버는 다른 팀" }, "강정모");
    // Saved to disk and read back by a new book (another runner start).
    p = placeOf({ work: ws }, new WhereBook(path.join(scratch, "where.json")));
    expect(p).toMatchObject({ code: path.join(ws, "app"), confirmed: true, memo: "앱만 고침. 서버는 다른 팀", memoBy: "강정모" });
    const block = placeBlock(p);
    expect(block).toContain(`실제 코드는 ${path.join(ws, "app")}`);
    expect(block).toContain("사람이 남긴 메모: 앱만 고침");
    book.setMemo(ws, { code: null, memo: "" }, "x");
    expect(book.memo(ws)).toBeNull();
  });

  it("puts nothing in front of an instruction when the folder is the code and has no memo", () => {
    expect(placeBlock(placeOf({ work: path.join(scratch, "ws", "app") }, null))).toBe("");
    const book = new WhereBook(null);
    book.setMemo(path.join(scratch, "ws", "app"), { code: null, memo: "테스트는 npm test" }, "a");
    expect(placeBlock(placeOf({ work: path.join(scratch, "ws", "app") }, book))).toBe("## 코드 위치\n사람이 남긴 메모: 테스트는 npm test\n");
  });
});
