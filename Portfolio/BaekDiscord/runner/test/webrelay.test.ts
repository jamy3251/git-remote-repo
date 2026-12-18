import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PACKET_MAX, applyReply, buildPacket, checkReply, packPacket, parseReply, readForPacket, repoFiles, retryText } from "../src/webrelay.js";

const repo = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-webrelay-"));
const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
git("init", "-q");
git("config", "user.name", "tester");
git("config", "user.email", "t@example.invalid");
git("config", "core.autocrlf", "false");
fs.writeFileSync(path.join(repo, "calc.js"), "export const add = (a, b) => a + b;\r\nexport const mul = (a, b) => a * b;\r\n");
fs.writeFileSync(path.join(repo, "notes.md"), "# 메모\n\n- 하나\n");
fs.writeFileSync(path.join(repo, ".env"), "KEY=secret\n");
fs.writeFileSync(path.join(repo, ".gitignore"), ".env\n");
git("add", "-A");
git("commit", "-qm", "init");
afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

const REPLY = `div를 넣었습니다. 0으로 나누면 오류를 던집니다.

<<<FILE calc.js
\`\`\`\`js
export const add = (a, b) => a + b;
export const mul = (a, b) => a * b;
export const div = (a, b) => {
  if (b === 0) throw new Error("0으로 나눌 수 없습니다");
  return a / b;
};
\`\`\`\`
>>>FILE

<<<FILE test/calc.test.js
\`\`\`\`js
import { div } from "../calc.js";
\`\`\`\`
>>>FILE

\`\`\`diff
--- a/notes.md
+++ b/notes.md
@@ -1,3 +1,4 @@
 # 메모
 
 - 하나
+- div 추가
\`\`\`

[파일 요청] package.json
[부탁] 0 나누기 정책 확인 / 기획에 없음 / 오류 또는 Infinity 중 고르기

HANDOFF_BEGIN
제목: div 추가
한 일:
- calc.js에 div
결정과 이유:
- 0이면 오류: 조용히 틀린 값이 퍼지는 것보다 낫다
실패한 시도:
- 없음
남은 일:
- 시험 늘리기
주의:
- 없음
HANDOFF_END`;

describe("a bundle that would be too long", () => {
  it("cuts long sections, keeps a conversation's latest turns, and says which files wait for the next bundle", () => {
    const files = Array.from({ length: 6 }, (_, i) => ({ path: `src/f${i}.ts`, text: `// ${i}\n${"x".repeat(39_000)}` }));
    const r = packPacket({ task: "고쳐 줘", folder: "", charter: "가".repeat(30_000), handoffs: "나".repeat(20_000), brief: `처음 말${"다".repeat(200_000)}마지막 말`, fileList: files.map((f) => f.path), files });
    expect(r.packet.length).toBeLessThanOrEqual(PACKET_MAX);
    expect(r.packet).toContain("마지막 말");
    expect(r.packet).not.toContain("처음 말");
    expect(r.trimmed).toEqual(["기획 기준", "인계 기록", "이어받는 대화"]);
    expect(r.shown.length).toBeGreaterThan(0);
    expect(r.shown.length).toBeLessThan(files.length);
    expect(r.packet).toContain("답하는 형식");
    expect(r.packet).toContain("[파일 요청]");
  });
});

describe("bundle edges", () => {
  it("keeps under the limit with very long paths, fences a file that holds a fence, and reads it back", () => {
    const longList = Array.from({ length: 400 }, (_, i) => `${"deep/".repeat(80)}f${i}.ts`);
    const r = packPacket({ task: "t", folder: "", charter: "가".repeat(12_000), handoffs: "", brief: "다".repeat(40_000), fileList: longList, files: [] });
    expect(r.packet.length).toBeLessThanOrEqual(PACKET_MAX);
    expect(r.packet).toMatch(/400개, 앞 \d+개/);
    const md = "# 글\n````js\nx\n````\n";
    const p = buildPacket({ task: "t", folder: "", charter: "", handoffs: "", fileList: ["a.md"], files: [{ path: "a.md", text: md }] });
    expect(p).toContain("`````\n# 글");
    const back = parseReply(p.slice(p.indexOf("<<<FILE a.md"), p.indexOf("## 답하는 형식")));
    expect(back.files).toEqual([{ path: "a.md", content: md }]);
  });
  it("reads an empty file the AI wants to create", () => {
    expect(parseReply("<<<FILE src/empty.ts\n>>>FILE\n").files).toEqual([{ path: "src/empty.ts", content: "" }]);
    expect(parseReply("<<<FILE src/empty.ts\n````\n````\n>>>FILE\n").files).toEqual([{ path: "src/empty.ts", content: "" }]);
  });
});

describe("working with a web AI by pasting", () => {
  it("builds one bundle with the task, the records, the file list, the files and the answer format", () => {
    const files = readForPacket(repo, ["calc.js", ".env", "../outside.txt", "nope.js"]);
    expect(files.map((f) => f.path)).toEqual(["calc.js"]);
    const list = repoFiles(repo);
    expect(list).toContain("calc.js");
    expect(list).not.toContain(".env");
    const p = buildPacket({ task: "div 넣어줘", folder: "", charter: "", handoffs: "- 앞선 결정: 0이면 오류", fileList: list, files, round: 2 });
    for (const s of ["div 넣어줘", "(2번째)", "앞선 결정: 0이면 오류", "<<<FILE calc.js", "[파일 요청]", "[부탁]", "HANDOFF_BEGIN"]) expect(p).toContain(s);
    expect(p).not.toContain("secret");
  });

  it("reads files, diffs, wanted files, asks and the record from the answer", () => {
    const r = parseReply(REPLY.replace(/\n/g, "\r\n"));
    expect(r.files.map((f) => f.path)).toEqual(["calc.js", "test/calc.test.js"]);
    expect(r.files[0].content).toContain("export const div");
    expect(r.files[0].content).not.toContain("````");
    expect(r.diffs).toHaveLength(1);
    expect(r.wants).toEqual(["package.json"]);
    expect(r.asks[0]).toEqual({ title: "0 나누기 정책 확인", why: "기획에 없음", how: "오류 또는 Infinity 중 고르기" });
    expect(r.handoff).toMatchObject({ title: "div 추가", decisions: ["0이면 오류: 조용히 틀린 값이 퍼지는 것보다 낫다"] });
    // a fence that names its file works without the markers
    expect(parseReply("```js path=src/x.js\nconst x = 1;\n```").files).toEqual([{ path: "src/x.js", content: "const x = 1;\n" }]);
  });

  it("checks before writing, refuses paths outside and cut-short files, and keeps the file's line endings", () => {
    const bad = parseReply("<<<FILE ../evil.js\nx\n>>>FILE\n<<<FILE .env\nKEY=1\n>>>FILE\n<<<FILE .git/config\nx\n>>>FILE\n<<<FILE notes.md\n# 메모\n...\n>>>FILE");
    const c = checkReply(repo, bad);
    expect(c.every((x) => !x.ok)).toBe(true);
    expect(c.map((x) => x.note).join(" ")).toMatch(/저장소 밖[\s\S]*바꿀 수 없습니다[\s\S]*줄임표/);
    const r = parseReply(REPLY);
    expect(checkReply(repo, r).map((x) => [x.path, x.kind, x.ok])).toEqual([
      ["calc.js", "change", true],
      ["test/calc.test.js", "new", true],
      ["notes.md", "diff", true],
    ]);
    const { written, skipped } = applyReply(repo, r);
    expect(skipped).toEqual([]);
    expect(written.sort()).toEqual(["calc.js", "notes.md", "test/calc.test.js"]);
    const calc = fs.readFileSync(path.join(repo, "calc.js"), "utf8");
    expect(calc).toContain("export const div");
    expect(calc).toContain("\r\n");
    expect(fs.readFileSync(path.join(repo, "notes.md"), "utf8")).toContain("- div 추가");
    // the same answer again: nothing to change, and the diff no longer fits
    const again = checkReply(repo, r);
    expect(again.find((x) => x.path === "calc.js")?.kind).toBe("same");
    expect(again.find((x) => x.kind === "diff")?.ok).toBe(false);
    // what to paste back: the file that did not fit, as it is now, asked for whole
    const retry = retryText(repo, again)!;
    expect(retry).toContain("<<<FILE notes.md");
    expect(retry).toContain("- div 추가");
    expect(retry).toContain("HANDOFF_BEGIN");
    expect(retry).not.toContain("<<<FILE calc.js");
    expect(retryText(repo, checkReply(repo, parseReply("<<<FILE calc.js\nx\n>>>FILE")))).toBeNull();
  });
});
