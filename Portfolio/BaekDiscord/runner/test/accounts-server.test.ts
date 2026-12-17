import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRunnerServer } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";
import { writeHandoff } from "../src/handoff.js";
import { readMemory } from "../src/memory.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-acct-srv-"));
const proj = path.join(scratch, "shop");
fs.mkdirSync(path.join(proj, "server"), { recursive: true });
const sh = (...a: string[]) => execFileSync("git", a, { cwd: proj, windowsHide: true, encoding: "utf8" });
sh("init", "-q", "-b", "main");
fs.writeFileSync(path.join(proj, "server", "api.ts"), "export const a = 1;\nexport const b = 2;\n");
fs.writeFileSync(path.join(proj, "package.json"), JSON.stringify({ name: "shop", dependencies: { react: "^19.0.0" } }));
fs.mkdirSync(path.join(proj, ".devhub"), { recursive: true });
fs.writeFileSync(path.join(proj, ".devhub", "brief.md"), "# 가게\n\n작은 상점\n");
sh("add", "-A");
sh("-c", "user.name=정모", "-c", "user.email=x@example.invalid", "commit", "-q", "-m", "feat: 주문 API");
sh("branch", "old-done");

const asked: string[] = [];
const fakeFetch = (async (u: string | URL) => {
  const url = String(u);
  asked.push(url);
  if (url.includes("hn.algolia.com")) return new Response(JSON.stringify({ hits: [{ objectID: "1", title: "React 20 is out", url: "https://react.dev/blog/20", points: 900, num_comments: 300, created_at: new Date().toISOString() }] }));
  return new Response("not here", { status: 404 });
}) as typeof fetch;

const config: RunnerConfig = {
  host: "127.0.0.1",
  port: 0,
  tunnelPort: 0,
  tunnelIdleMs: 60 * 60_000,
  tunnelMaxMs: 0,
  token: "owner-token",
  cwdRoot: scratch,
  dataDir: path.join(scratch, "data"),
  newsFetch: fakeFetch,
  maxSessions: 4,
  historyBytes: 64 * 1024,
  compileTimeoutMs: 20_000,
  runTimeoutMaxMs: 30_000,
  outputCapBytes: 64 * 1024,
  allowedOrigins: [],
  webProxy: null,
  dashboardPath: "/control",
  hooks: false,
  notify: { webhook: null, telegramToken: null, telegramChatId: null, kakaoRestKey: null, kakaoClientSecret: null, kakaoTokenFile: path.join(scratch, "kakao.json"), digestMin: 0, events: [], linkUrl: null },
  supervisor: { enabled: false, defaultPolicy: "assist", intervalMs: 100_000, brain: "heuristic", brainModel: null, apiKey: null, cliTimeoutMs: 1000, notifyWebhook: null },
};

describe("accounts, share links, git and news on a running runner", () => {
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  let origin = "";
  const call = (token: string, route: string, body?: unknown) =>
    fetch(`${base}${route}`, { method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const owner = (route: string, body?: unknown) => call("owner-token", route, body);

  beforeAll(async () => {
    vi.spyOn(process, "cwd").mockReturnValue(scratch);
    runner = createRunnerServer(config);
    const port = await runner.listen();
    origin = `http://127.0.0.1:${port}`;
    base = `${origin}/runner`;
  });

  afterAll(async () => {
    await runner.close();
    vi.restoreAllMocks();
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  it("gives each person a token with a level, signs their records with their name, and takes it back", async () => {
    const made = await owner("/accounts", { name: "민수", level: "read" });
    expect(made.status).toBe(201);
    const { token, account } = (await made.json()) as { token: string; account: { id: string; name: string } };
    expect(token).toMatch(/^dh_/);
    const listed = (await (await owner("/accounts")).json()) as { accounts: Array<Record<string, unknown>> };
    expect(JSON.stringify(listed)).not.toContain(token);
    expect(listed.accounts[0]).not.toHaveProperty("tokenHash");

    // Read: looks, but cannot write.
    expect(((await (await call(token, "/me")).json()) as { me: { name: string; level: string } }).me).toMatchObject({ name: "민수", level: "read" });
    expect((await call(token, `/team/pulse?cwd=${encodeURIComponent(proj)}`)).status).toBe(200);
    const denied = await call(token, "/pm/memory", { root: proj, kind: "fact", topic: "t", text: "읽기 계정은 못 씁니다" });
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { code: string }).code).toBe("level_forbidden");
    expect((await call(token, "/accounts", { name: "몰래", level: "admin" })).status).toBe(403);

    // Run: the record is signed by the person, not by this PC's git user.
    const lv = await owner(`/accounts/${account.id}/level`, { level: "run" });
    expect([lv.status, await lv.text()]).toEqual([200, expect.anything()]);
    const mem = await call(token, "/pm/memory", { root: proj, kind: "fact", topic: "배포", text: "배포는 화요일에 한다" });
    expect([mem.status, await mem.text()]).toEqual([200, expect.anything()]);
    expect((await call(token, "/pm/memory", { root: proj, kind: "fact", topic: "배포", text: "배포는 화요일에 한다" })).status).toBe(200);
    expect(readMemory(proj).find((m) => m.text.includes("화요일"))?.proposedBy).toBe("민수");
    // The owner's own request right after is the owner again (nothing leaks between requests).
    expect(((await (await owner("/me")).json()) as { me: { owner: boolean } }).me.owner).toBe(true);

    expect((await owner(`/accounts/${account.id}/revoke`, {})).status).toBe(200);
    expect((await call(token, "/me")).status).toBe(401);
  });

  it("shares a handoff and the team picture by a link that needs no token, until it is revoked", async () => {
    writeHandoff(proj, { id: "2026-12-14-pay", title: "결제 화면 마무리", author: "정모", at: Date.now(), folder: "", branch: null, agent: "claude", source: "agent", to: ["Dana"], files: [], done: ["버튼 <script>alert(1)</script>"], decisions: [], failed: [], next: ["색"], cautions: [], closed: [] });
    expect((await owner("/shares", { root: proj, kind: "handoff", ref: "nope" })).status).toBe(404);
    const made = (await (await owner("/shares", { root: proj, kind: "handoff", ref: "2026-12-14-pay", title: "결제 인계", hours: 2 })).json()) as { path: string; share: { id: string; expiresAt: number } };
    expect(made.path).toMatch(/^\/runner\/share\/[A-Za-z0-9_-]{20,}$/);
    const page = await fetch(`${origin}${made.path}`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await page.text();
    expect(html).toContain("결제 화면 마무리");
    expect(html).not.toContain("<script>alert(1)");
    const team = (await (await owner("/shares", { root: proj, kind: "team-now" })).json()) as { path: string };
    expect(await (await fetch(`${origin}${team.path}`)).text()).toContain("정모");
    expect((await owner(`/shares/${made.share.id}/revoke`, {})).status).toBe(200);
    expect((await fetch(`${origin}${made.path}`)).status).toBe(404);
    expect((await fetch(`${origin}/runner/share/aaaaaaaaaaaaaaaaaaaaaaaaaaaa`)).status).toBe(404);
  });

  it("answers why a line is there, lists branches to tidy, and deletes only a merged one", async () => {
    const why = (await (await owner(`/git/why?cwd=${encodeURIComponent(proj)}&file=server/api.ts&start=1&end=2`)).json()) as { text: string };
    expect(why.text).toContain("feat: 주문 API");
    const board = (await (await owner(`/git/branches?cwd=${encodeURIComponent(proj)}`)).json()) as { board: { rows: Array<{ name: string; canDelete: boolean }> } };
    expect(board.board.rows.find((r) => r.name === "old-done")?.canDelete).toBe(true);
    expect((await owner("/git/branches/delete", { root: proj, name: "main" })).status).toBe(400);
    expect((await owner("/git/branches/delete", { root: proj, name: "old-done" })).status).toBe(200);
    expect(sh("branch", "--list", "old-done").trim()).toBe("");
    const ci = (await (await owner(`/git/ci?cwd=${encodeURIComponent(proj)}`)).json()) as { ci: { available: boolean; reason?: string } };
    expect(ci.ci).toEqual({ available: false, reason: "GitHub 원격이 없습니다" });
  });

  it("picks news for this PC's projects without sending their names anywhere", async () => {
    const r = (await (await owner("/news?fresh=1")).json()) as { off: boolean; digest: { items: Array<{ title: string; why: string }> } };
    expect(r.off).toBe(false);
    expect(r.digest.items[0]).toMatchObject({ title: "React 20 is out" });
    expect(r.digest.items[0].why).toMatch(/react/i);
    expect(asked.some((u) => /shop|정모|devhub-acct/.test(decodeURIComponent(u)))).toBe(false);
    const s = (await (await owner("/news/settings", { keywords: ["rust"], mute: ["crypto"] })).json()) as { settings: { keywords: string[]; mute: string[] } };
    expect(s.settings).toMatchObject({ keywords: ["rust"], mute: ["crypto"] });
  });
});
