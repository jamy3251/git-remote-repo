import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GUIDE_END, GUIDE_START, compareRefs, nameStyle, planMoves, resolveRef, roleOf, structureOf, structureRoutes, syncGuideFiles, violations } from "../src/structure.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-structure-"));
const run = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=A", "-c", "user.email=a@example.com", ...a], { cwd, encoding: "utf8", windowsHide: true }).trim();
// A project inside a bigger repository, as DevHub often sees.
const mono = path.join(scratch, "mono");
const proj = path.join(mono, "shop");
const put = (rel: string, text = rel) => {
  fs.mkdirSync(path.dirname(path.join(proj, rel)), { recursive: true });
  fs.writeFileSync(path.join(proj, rel), text);
};
const commit = (msg: string) => {
  run(mono, "add", "-A");
  run(mono, "commit", "-q", "-m", msg);
};
const deps = (d: object) => put("package.json", JSON.stringify({ dependencies: d }));
fs.mkdirSync(proj, { recursive: true });
run(mono, "init", "-q", "-b", "main");
put("src/components/base.tsx");
deps({ react: "1" });
commit("first");
run(mono, "checkout", "-q", "-b", "feat/장바구니");
put("src/components/cart-item.tsx");
put("src/components/cart-list.tsx");
deps({ react: "1", zustand: "1" });
commit("a");
run(mono, "checkout", "-q", "main");
run(mono, "checkout", "-q", "-b", "feat/pay");
put("src/widgets/CartItem.tsx");
put("src/widgets/PayButton.tsx");
put("src/widgets/PayForm.tsx");
deps({ react: "1", jotai: "1" });
commit("b");

afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

describe("structure", () => {
  it("tells what a file is for from its path", () => {
    expect(roleOf("web/components/control/a.tsx")).toEqual({ role: "component", folder: "web/components" });
    expect(roleOf("web/app/api/x/route.ts")).toEqual({ role: "api", folder: "web/app/api" });
    expect(roleOf("src/features/cart/components/Item.tsx")).toEqual({ role: "component", folder: "src/features/cart/components" });
    expect(roleOf("src/lib/a.test.ts")).toEqual({ role: "test", folder: "src/lib" });
    expect(roleOf("main.go")).toBeNull();
    expect(nameStyle("a/cart-item.tsx")).toBe("kebab");
    expect(nameStyle("a/cart.tsx")).toBeNull();
  });

  it("refuses refs that are options or ranges", () => {
    for (const bad of ["--output=x", "-x", "main..x", "HEAD@{1}", "a b", "a:b", ""]) expect(() => resolveRef(proj, bad)).toThrow(/올바르지/);
    expect(() => resolveRef(proj, "no-such")).toThrow(/없습니다/);
    expect(resolveRef(proj, "feat/장바구니")).toMatch(/^[0-9a-f]{40}$/);
  });

  it("finds where two branches went their own way and drafts the question", () => {
    const c = compareRefs(proj, "feat/장바구니", "feat/pay");
    expect(c.folders.map((f) => [f.role, f.onlyB.map((x) => x.folder)])).toEqual([["component", ["src/widgets"]]]);
    expect(c.moved).toEqual([{ name: "cart-item.tsx", a: "src/components/cart-item.tsx", b: "src/widgets/CartItem.tsx", same: false }]);
    expect(c.names).toMatchObject([{ role: "component", a: "kebab", b: "Pascal" }]);
    expect(c.libs).toEqual([{ job: "상태 관리", a: ["zustand"], b: ["jotai"] }]);
    expect(c.drafts[0].options).toHaveLength(3);
    expect(c.drafts[1]).toMatchObject({ recommended: null });
    expect(compareRefs(proj, "main", "main").text).toContain("갈린 곳이 없습니다");
  });

  it("checks the agreed folders and plans the move without doing it", () => {
    const v = violations(structureOf(proj, "feat/pay"), { 컴포넌트: "src/components", 모르는것: "x" });
    expect(v).toMatchObject([{ role: "component", folder: "src/widgets", files: 3 }]);
    run(mono, "checkout", "-q", "-b", "feat/more");
    put("src/widgets/New.tsx");
    commit("c");
    run(mono, "checkout", "-q", "feat/pay");
    const p = planMoves(proj, { ref: "feat/pay", target: { 컴포넌트: "src/components" }, others: ["feat/more"] });
    expect(p.moves).toContainEqual({ from: "src/widgets/PayForm.tsx", to: "src/components/PayForm.tsx" });
    expect(p.commands).toContain('git mv "src/widgets/PayForm.tsx" "src/components/PayForm.tsx"');
    expect(p.leftovers).toEqual([{ folder: "src/widgets", ref: "feat/more", files: ["src/widgets/New.tsx"] }]);
    expect(run(mono, "status", "--porcelain")).toBe("");
    expect(() => planMoves(proj, { target: { 컴포넌트: "../x" } })).toThrow(/프로젝트 안/);
  });

  it("does not move onto an existing file", () => {
    put("src/components/PayForm.tsx", "other");
    commit("clash");
    const p = planMoves(proj, { target: { component: "src/components" } });
    expect(p.collisions).toEqual([{ from: "src/widgets/PayForm.tsx", to: "src/components/PayForm.tsx" }]);
    expect(p.leftovers[0]).toMatchObject({ folder: "src/widgets", files: ["src/widgets/PayForm.tsx"] });
  });
});

describe("guide files", () => {
  const root = path.join(scratch, "guide");
  fs.mkdirSync(root);
  const at = (f: string) => fs.readFileSync(path.join(root, f), "utf8");

  it("keeps what people wrote, line endings included", () => {
    fs.writeFileSync(path.join(root, "CLAUDE.md"), "# 내 규칙\r\n- 하나\r\n");
    expect(syncGuideFiles(root, "기준 1\n기준 2", undefined, { preview: true }).map((r) => r.action)).toEqual(["create", "update"]);
    expect(fs.existsSync(path.join(root, "AGENTS.md"))).toBe(false);
    syncGuideFiles(root, "기준 1\n기준 2");
    const head = `# 내 규칙\r\n- 하나\r\n\r\n${GUIDE_START}\r\n`;
    expect(at("CLAUDE.md")).toBe(`${head}기준 1\r\n기준 2\r\n${GUIDE_END}\r\n`);
    fs.appendFileSync(path.join(root, "CLAUDE.md"), "뒤에 쓴 글\r\n");
    syncGuideFiles(root, `바뀐 $& 기준 ${GUIDE_END}`);
    expect(at("CLAUDE.md")).toBe(`${head}바뀐 $& 기준\r\n${GUIDE_END}\r\n뒤에 쓴 글\r\n`);
    expect(syncGuideFiles(root, "바뀐 $& 기준").every((r) => r.action === "same")).toBe(true);
  });

  it("leaves broken markers, importing files and other files alone", () => {
    fs.writeFileSync(path.join(root, "AGENTS.md"), `${GUIDE_START}\n끝이 없음`);
    fs.writeFileSync(path.join(root, "CLAUDE.md"), "@AGENTS.md\n");
    expect(syncGuideFiles(root, "x").map((r) => r.action)).toEqual(["blocked", "included"]);
    expect(at("AGENTS.md")).toBe(`${GUIDE_START}\n끝이 없음`);
    expect(() => syncGuideFiles(root, "x", ["../evil.md"])).toThrow(/안내 파일/);
  });

  it("answers its routes and leaves others to the server", async () => {
    const d = { root: () => proj, promise: () => ({ 컴포넌트: "src/components" }), guideBlock: () => "기준" };
    const url = new URL("http://x/");
    const r = await structureRoutes(d, "GET", "/structure", url, async () => ({}), "A");
    expect(r?.body).toMatchObject({ current: "feat/pay", violations: [{ folder: "src/widgets" }] });
    expect(await structureRoutes(d, "GET", "/structures", url, async () => ({}), "A")).toBeNull();
  });
});
