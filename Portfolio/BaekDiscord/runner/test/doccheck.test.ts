import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { anchorOf, checkDocs } from "../src/doccheck.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-doccheck-"));
const write = (f: string, t: string) => {
  fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  fs.writeFileSync(path.join(root, f), t);
};
beforeAll(() => {
  execFileSync("git", ["init", "-q"], { cwd: root });
  write("package.json", JSON.stringify({ scripts: { dev: "x", "check:all": "y" } }));
  write("src/app/main.ts", "process.env.SHOP_PORT; process.env.SHOP_KEY; process.env.SHOP_MODE;");
  write("src/moved/cart.ts", "export {}");
  write("docs/guide.md", "# 안내\n\n## 켜는 법 (PC)\n\n## 켜는 법 (PC)\n");
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
const found = (md: string) => {
  write("README.md", md);
  return checkDocs(root).findings.map((f) => [f.kind, f.what, f.line, f.maybe]);
};

describe("documents against the code", () => {
  it("finds what is gone, with the line and where it may have moved", () => {
    expect(found("시작은 `src/app/main.ts`.\n장바구니는 `src/cart.ts:12`에 있다.\n`npm run dev` 다음 `npm run serve`.\n포트는 `SHOP_PORT`, 주소는 `SHOP_HOST`.\n[안내](docs/guide.md#켜는-법-pc) [둘째](docs/guide.md#켜는-법-pc-1) [없음](docs/guide.md#끄는-법) [파일](docs/none.md)")).toEqual([
      ["path", "src/cart.ts", 2, "src/moved/cart.ts"],
      ["script", "serve", 3, null],
      ["env", "SHOP_HOST", 4, null],
      ["anchor", "docs/guide.md#끄는-법", 5, null],
      ["link", "docs/none.md", 5, null],
    ]);
  });
  it("stays quiet about the web, other tools, shorter paths, run-time files, plans and code blocks", () => {
    expect(found("[웹](https://x.dev/a.md) `app/main.ts` `GITHUB_TOKEN` `SHOP_*` `.data/state.json`\n`src/old.ts`는 지웠다.\n새로 만들 예정: `src/next.ts`\n```\n[x](nope.md) `src/none.ts`\n```\nnpm run check:all")).toEqual([]);
  });
  it("leaves out records of the past", () => {
    write("CHANGELOG.md", "`src/gone.ts`");
    write("docs/designs/a.md", "`src/gone.ts`");
    expect(found("x")).toEqual([]);
    expect(checkDocs(root)).toMatchObject({ docs: 2, skipped: 2 });
  });
  it("names headings the way GitHub does", () => expect(anchorOf("5-14. 기획 기준 (`.devhub`)")).toBe("5-14-기획-기준-devhub"));
});
