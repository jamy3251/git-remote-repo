import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gather } from "../src/knowledge.js";
import { buildMap, commitFiles, layout, mapText } from "../src/kmap.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-kmap-"));
const repo = path.join(scratch, "shop");
const w = (rel: string, t: string) => (fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }), fs.appendFileSync(path.join(repo, rel), t));
const commit = (who: string, msg: string, at: number) =>
  execFileSync("git", ["-c", `user.name=${who}`, "-c", "user.email=x@example.invalid", "commit", "-q", "-m", msg], {
    cwd: repo,
    windowsHide: true,
    env: { ...process.env, GIT_AUTHOR_DATE: `@${at} +0000`, GIT_COMMITTER_DATE: `@${at} +0000` },
  });
const add = () => execFileSync("git", ["add", "-A"], { cwd: repo, windowsHide: true });

afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

describe("knowledge map", () => {
  fs.mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo, windowsHide: true });
  const t0 = 1_790_000_000;
  // Payments: documented, mentioned folder, linked docs. Owned by Alice.
  w("docs/payment.md", "# 결제 흐름\n\n결제는 `server/pay` 에서 처리합니다. 결제 승인 뒤 영수증을 보냅니다. 자세한 환불은 [환불](refund.md)을 보세요.\n\n## 결제 실패\n\n결제 실패는 세 번 다시 시도합니다. 결제 승인 기록을 남깁니다.\n");
  w("docs/refund.md", "# 환불 규칙\n\n환불은 결제 승인 뒤 7일 안에만. 환불 처리는 server/pay 의 refund 함수입니다. 결제 기록과 영수증을 대조합니다.\n");
  w("server/pay/index.ts", "export const pay = 1;\n");
  add();
  commit("Alice", "feat: 결제", t0);
  // Cart UI: documented in a different doc, owned by Bob.
  w("docs/cart.md", "# 장바구니 화면\n\n장바구니 화면은 web/components 에 있습니다. 장바구니 수량 버튼과 장바구니 합계를 보여 줍니다. 화면 색은 DESIGN.md를 따릅니다.\n\n## 장바구니 비우기\n\n장바구니 비우기 버튼은 확인을 묻습니다. 화면 합계를 다시 계산합니다.\n");
  w("docs/ui.md", "# 화면 규칙\n\n모든 화면은 web/components 의 공용 버튼을 씁니다. 장바구니 화면과 주문 화면이 같은 합계 표시를 씁니다.\n");
  w("web/components/cart.tsx", "export const cart = 1;\n");
  add();
  commit("Bob", "feat: 장바구니 화면", t0 + 100);
  // Undocumented code with several commits.
  for (let i = 0; i < 3; i++) {
    w("jobs/cron/nightly.ts", `// ${i}\n`);
    add();
    commit("Bob", `chore: 밤 작업 ${i}`, t0 + 200 + i);
  }
  // Many changes to server/pay after the docs were written: the payment doc may be stale.
  for (let i = 0; i < 6; i++) {
    w("server/pay/index.ts", `// change ${i}\n`);
    add();
    commit("Alice", `fix: 결제 ${i}`, t0 + 10_000 + i);
  }
  // Docs' own time: old (before the later commits).
  for (const f of ["docs/payment.md", "docs/refund.md", "docs/cart.md", "docs/ui.md"]) fs.utimesSync(path.join(repo, f), t0 + 50, t0 + 50);

  it("reads commits with files relative to the project", () => {
    const c = commitFiles(repo);
    expect(c[0]).toMatchObject({ author: "Alice", files: ["server/pay/index.ts"] });
    expect(c.some((x) => x.files.includes("jobs/cron/nightly.ts"))).toBe(true);
  });

  it("builds documents, folders, people and concepts with links and mentions, and groups them", () => {
    const m = buildMap({ root: repo, chunks: gather(repo), now: (t0 + 20_000) * 1000 });
    const ids = new Set(m.nodes.map((n) => n.id));
    for (const id of ["doc:docs/payment.md", "doc:docs/refund.md", "doc:docs/cart.md", "folder:server/pay", "folder:web/components", "folder:jobs/cron", "person:alice", "person:bob"]) expect(ids.has(id)).toBe(true);
    expect(m.edges).toContainEqual(expect.objectContaining({ a: "doc:docs/payment.md", b: "doc:docs/refund.md", kind: "links" }));
    expect(m.edges.some((e) => e.kind === "mentions" && [e.a, e.b].includes("folder:server/pay") && [e.a, e.b].includes("doc:docs/payment.md"))).toBe(true);
    expect(m.edges.some((e) => e.kind === "wrote" && [e.a, e.b].includes("person:bob") && [e.a, e.b].includes("folder:web/components"))).toBe(true);
    // Concepts come from words that repeat across documents, not particles.
    const concepts = m.nodes.filter((n) => n.kind === "concept").map((n) => n.label);
    expect(concepts).toEqual(expect.arrayContaining(["결제", "장바구니", "환불"]));
    expect(concepts.some((c) => ["니다", "합니", "구니", "the"].includes(c))).toBe(false);
    // Payment things and cart things land in different clusters, each with its expert.
    const of = (id: string) => m.clusters.find((c) => c.nodes.includes(id));
    expect(of("doc:docs/payment.md")?.id).toBe(of("doc:docs/refund.md")?.id);
    expect(of("doc:docs/cart.md")?.id).toBe(of("doc:docs/ui.md")?.id);
    expect(of("doc:docs/payment.md")?.id).not.toBe(of("doc:docs/cart.md")?.id);
    expect(of("doc:docs/payment.md")?.expert).toBe("Alice");
    expect(of("doc:docs/cart.md")?.expert).toBe("Bob");
    // Same input, same map.
    expect(buildMap({ root: repo, chunks: gather(repo), now: (t0 + 20_000) * 1000 }).clusters).toEqual(m.clusters);
  });

  it("finds code without documents and documents that may be stale", () => {
    const m = buildMap({ root: repo, chunks: gather(repo), now: (t0 + 20_000) * 1000 });
    expect(m.gaps).toContainEqual(expect.objectContaining({ kind: "undocumented", folder: "jobs/cron" }));
    expect(m.gaps.find((g) => g.kind === "stale")).toMatchObject({ doc: "docs/payment.md" });
    expect(m.gaps.some((g) => g.kind === "undocumented" && g.folder === "server/pay")).toBe(false);
    const text = mapText(m);
    expect(text).toMatch(/^지식 지도: 문서 \d+/);
    expect(text).toContain("문서 없는 코드: jobs/cron");
    expect(text).toContain("낡을 수 있는 문서");
  });

  it("lays out every node inside the box, the same way each time, and keeps to the caps", () => {
    const m = buildMap({ root: repo, chunks: gather(repo) });
    const pos = layout(m, 800, 600);
    expect(Object.keys(pos).sort()).toEqual(m.nodes.map((n) => n.id).sort());
    for (const p of Object.values(pos)) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(800);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(600);
    }
    expect(layout(m, 800, 600)).toEqual(pos);
    const many = Array.from({ length: 500 }, (_, i) => ({ id: `d${i}`, kind: "doc" as const, ref: `docs/n${i}.md`, title: `주제${i % 7}번 결제${i % 3}`, text: `문서 ${i} 결제 환불 장바구니 주제${i % 7}번 server/pay`, at: 0 }));
    const big = buildMap({ root: repo, chunks: many, commits: [] });
    expect(big.nodes.length).toBeLessThanOrEqual(300);
    expect(big.edges.length).toBeLessThanOrEqual(1200);
  });

  it("outside git it still maps the documents", () => {
    const plain = path.join(scratch, "plain");
    fs.mkdirSync(path.join(plain, "docs"), { recursive: true });
    fs.writeFileSync(path.join(plain, "README.md"), "# 노트\n\n결제와 환불에 대한 노트입니다. 결제 흐름을 적습니다.\n");
    const m = buildMap({ root: plain, chunks: gather(plain) });
    expect(m.nodes.some((n) => n.kind === "doc")).toBe(true);
    expect(m.nodes.some((n) => n.kind === "person")).toBe(false);
  });
});
