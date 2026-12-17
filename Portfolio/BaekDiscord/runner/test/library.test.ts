import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Library, OWNER, canSee, type Viewer } from "../src/library.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-library-"));
const root = path.join(scratch, "shop");
const other = path.join(scratch, "other");
const dataDir = path.join(scratch, "data");
fs.mkdirSync(root, { recursive: true });
fs.mkdirSync(other, { recursive: true });
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const minsu: Viewer = { name: "민수", owner: false };
const jieun: Viewer = { name: "지은", owner: false };
let clock = 1_000;
const lib = new Library({ dataDir, extract: { which: () => null }, now: () => (clock += 1000) });
const teamIndex = () => JSON.parse(fs.readFileSync(path.join(root, ".devhub", "library", "index.json"), "utf8")) as { items: Array<Record<string, unknown>> };

describe("library visibility rules", () => {
  it("owner sees all; an account sees team items and the ones naming them; private is the owner's", () => {
    expect(canSee({ visibility: "private", people: [] }, OWNER)).toBe(true);
    expect(canSee({ visibility: "private", people: [] }, minsu)).toBe(false);
    expect(canSee({ visibility: "team", people: [] }, minsu)).toBe(true);
    expect(canSee({ visibility: "people", people: ["민수 "] }, minsu)).toBe(true);
    expect(canSee({ visibility: "people", people: ["민수"] }, jieun)).toBe(false);
    expect(canSee({ visibility: "people", people: ["민수"] }, { name: null, owner: false })).toBe(false);
  });
});

describe("library store", () => {
  let fileId = "";
  let pasteId = "";

  it("keeps a private paste on this PC only, and the same paste twice is one item", async () => {
    const a = await lib.add({ root, by: "정모", source: { kind: "paste", text: "# 노트북LM 요약\n\n배포는 화요일. 쿠폰은 0과 1 사이." } });
    expect(a.status).toBe("created");
    expect(a.item).toMatchObject({ title: "노트북LM 요약", visibility: "private", source: "paste", version: 1, addedBy: "정모" });
    expect(fs.existsSync(path.join(dataDir, "library", `${a.item.id}.md`))).toBe(true);
    expect(fs.existsSync(path.join(root, ".devhub", "library"))).toBe(false);
    pasteId = a.item.id;
    const again = await lib.add({ root, by: "정모", source: { kind: "paste", text: "# 노트북LM 요약\n\n배포는 화요일. 쿠폰은 0과 1 사이." } });
    expect(again).toMatchObject({ status: "unchanged", item: { id: pasteId } });
    await expect(lib.add({ root, by: "정모", source: { kind: "paste", text: "   " } })).rejects.toThrow("비어");
  });

  it("puts a team file in the repository without this PC's paths, and a changed file becomes a new version", async () => {
    const src = path.join(scratch, "회의록.md");
    fs.writeFileSync(src, "# 회의록\n\n## 결정\n\n금요일 배포 금지. 결제는 카드만 받고, 쿠폰은 다음 판에서 다시 본다.\n");
    const a = await lib.add({ root, by: "정모", source: { kind: "file", path: src }, visibility: "team", tags: ["회의"] });
    expect(a.status).toBe("created");
    expect(a.item).toMatchObject({ title: "회의록", format: "md", method: "plain", visibility: "team", tags: ["회의"] });
    fileId = a.item.id;
    expect(fs.readFileSync(path.join(root, ".devhub", "library", `${fileId}.md`), "utf8")).toContain("금요일 배포 금지");
    const shared = teamIndex().items[0];
    expect(shared.root).toBe("");
    expect(shared.origin).toBe("회의록.md");
    expect(JSON.stringify(teamIndex())).not.toContain(scratch.replace(/\\/g, "\\\\"));

    expect((await lib.add({ root, by: "정모", source: { kind: "file", path: src } })).status).toBe("unchanged");
    fs.appendFileSync(src, "\n## 추가\n\n환불은 7일.\n");
    const b = await lib.add({ root, by: "민수", source: { kind: "file", path: src } });
    expect(b).toMatchObject({ status: "updated", item: { id: fileId, version: 2, updatedBy: "민수" } });
    expect(lib.get(root, fileId, OWNER)!.text).toContain("환불은 7일");
  });

  it("reads a Notion page as an item and keeps its address as the origin", async () => {
    const n = await lib.add({ root, by: "정모", source: { kind: "notion", page: { id: "p1", title: "주간 회의", url: "https://www.notion.so/p1", editedAt: null, markdown: "# 주간 회의\n\n다음 주 출시" } } });
    expect(n.item).toMatchObject({ title: "주간 회의", source: "notion", origin: "https://www.notion.so/p1", format: "notion", visibility: "private" });
  });

  it("lists by who is looking, and moves items between private, people and team", async () => {
    expect(lib.list(root, OWNER)).toHaveLength(3);
    expect(lib.list(root, minsu).map((i) => i.id)).toEqual([fileId]);
    expect(lib.get(root, pasteId, minsu)).toBeNull();
    expect(lib.list(other, OWNER)).toEqual([]);

    await expect(async () => lib.setVisibility(root, [pasteId], "people", [], "정모")).rejects.toThrow("사람 이름");
    lib.setVisibility(root, [pasteId], "people", ["민수"], "정모");
    expect(lib.get(root, pasteId, minsu)!.text).toContain("배포는 화요일");
    expect(lib.get(root, pasteId, jieun)).toBeNull();

    // To the team: the text moves into the repository; back to private: out again.
    lib.setVisibility(root, [pasteId], "team", [], "정모");
    expect(fs.existsSync(path.join(root, ".devhub", "library", `${pasteId}.md`))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, "library", `${pasteId}.md`))).toBe(false);
    expect(lib.get(root, pasteId, jieun)!.item.visibility).toBe("team");
    lib.setVisibility(root, [pasteId, fileId], "private", [], "정모");
    expect(fs.existsSync(path.join(root, ".devhub", "library", `${fileId}.md`))).toBe(false);
    expect(lib.get(root, fileId, OWNER)!.text).toContain("환불은 7일");
    expect(lib.list(root, minsu)).toEqual([]);
    expect(() => lib.setVisibility(root, ["lb-nope0000"], "team", [], "정모")).toThrow("자료가 없습니다");
  });

  it("gives knowledge chunks only from what the viewer may see", () => {
    lib.setVisibility(root, [fileId], "team", [], "정모");
    const mine = lib.chunksFor(root, minsu);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((c) => c.ref === `library/${fileId}` && c.kind === "doc")).toBe(true);
    expect(mine.some((c) => c.title === "회의록: 결정" && c.text.includes("금요일 배포 금지"))).toBe(true);
    const all = lib.chunksFor(root, OWNER);
    expect(all.some((c) => c.text.includes("다음 주 출시"))).toBe(true);
    expect(new Set(all.map((c) => c.id)).size).toBe(all.length);
  });

  it("a note too short for sections is still one chunk", async () => {
    const n = await lib.add({ root, by: "정모", source: { kind: "paste", text: "짧은 메모" }, visibility: "team" });
    expect(lib.chunksFor(root, minsu).find((c) => c.ref === `library/${n.item.id}`)).toMatchObject({ title: "짧은 메모", text: "짧은 메모" });
    lib.remove(root, n.item.id);
  });

  it("removes an item and its text", () => {
    lib.remove(root, fileId);
    expect(lib.get(root, fileId, OWNER)).toBeNull();
    expect(fs.existsSync(path.join(root, ".devhub", "library", `${fileId}.md`))).toBe(false);
    expect(() => lib.remove(root, fileId)).toThrow("자료가 없습니다");
  });

  it("reads a document file through the extractor and keeps its warnings", async () => {
    const pdf = path.join(scratch, "scan.pdf");
    fs.writeFileSync(pdf, "%PDF-1.4\n1 0 obj\n<< /Type /Page >>\nendobj\n%%EOF");
    const r = await lib.add({ root, by: "정모", source: { kind: "file", path: pdf }, visibility: "people", people: ["지은"] });
    expect(r.item).toMatchObject({ title: "scan", format: "pdf", method: "pdf-simple", chars: 0, people: ["지은"] });
    expect(r.item.warnings.some((w) => w.includes("글자가 없는 PDF"))).toBe(true);
    await expect(lib.add({ root, by: "정모", source: { kind: "file", path: path.join(scratch, "없는.pdf") } })).rejects.toThrow("파일이 없습니다");
  });
});
