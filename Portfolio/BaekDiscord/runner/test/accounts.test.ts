import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AccountBook, LEVEL_LABEL, ShareBook, allowed, escapeHtml, hashToken, markdownToSafeHtml, needed, shareHtml } from "../src/accounts.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-accounts-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const clock = (start = Date.UTC(2026, 11, 14, 0, 0, 0)) => {
  let t = start;
  const f = () => t;
  f.add = (ms: number) => (t += ms);
  return f as (() => number) & { add: (ms: number) => number };
};

describe("accounts", () => {
  it("shows a token once, keeps only its hash, and verifies it", () => {
    const file = path.join(scratch, "a1", "accounts.json");
    const book = new AccountBook(file);
    const { account, token } = book.create({ name: "민수", level: "input", note: "폰" }, "정모");
    expect(token).toMatch(/^dh_[A-Za-z0-9_-]{43}$/);
    expect(account).toMatchObject({ name: "민수", level: "input", note: "폰", createdBy: "정모", prefix: token.slice(0, 8), revokedAt: null, expiresAt: null });
    expect(account.id).toMatch(/^ac-[a-z0-9]{8}$/);
    expect(JSON.stringify(account)).not.toContain("tokenHash");
    const raw = fs.readFileSync(file, "utf8");
    expect(raw).not.toContain(token);
    expect(raw).toContain(hashToken(token));
    expect(JSON.stringify(book.list())).not.toContain(hashToken(token));
    expect(book.get(account.id)).not.toHaveProperty("tokenHash");
    expect(book.verify(token)?.id).toBe(account.id);
    expect(book.verify(token.slice(0, -1) + (token.endsWith("A") ? "B" : "A"))).toBeNull();
    expect(book.verify("ui-test-token")).toBeNull();
    expect(book.verify("")).toBeNull();
    expect(book.verify(null)).toBeNull();
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it("refuses bad input", () => {
    const book = new AccountBook(path.join(scratch, "a2.json"));
    expect(() => book.create({ name: "", level: "read" }, "x")).toThrow(/1~60/);
    expect(() => book.create({ name: "가".repeat(61), level: "read" }, "x")).toThrow(/1~60/);
    expect(() => book.create({ name: "a", level: "root" }, "x")).toThrow(/권한/);
    expect(() => book.create({ name: "a", level: "read", days: -1 }, "x")).toThrow(/기한/);
    expect(() => book.setLevel("ac-nothere", "read")).toThrow(/없습니다/);
    expect(() => book.revoke("ac-nothere")).toThrow(/없습니다/);
  });

  it("stops working when revoked, expired or removed; level changes take effect", () => {
    const c = clock();
    const book = new AccountBook(path.join(scratch, "a3.json"), c);
    const a = book.create({ name: "A", level: "read", days: 1 }, "x");
    const b = book.create({ name: "B", level: "run" }, "x");
    const d = book.create({ name: "D", level: "admin" }, "x");
    expect(book.verify(a.token)).not.toBeNull();
    c.add(86_400_000);
    expect(book.verify(a.token)).toBeNull();
    book.revoke(b.account.id);
    expect(book.verify(b.token)).toBeNull();
    expect(book.get(b.account.id)?.revokedAt).toBe(c());
    expect(book.setLevel(d.account.id, "input").level).toBe("input");
    expect(book.verify(d.token)?.level).toBe("input");
    book.remove(d.account.id);
    expect(book.verify(d.token)).toBeNull();
    expect(book.list().map((x) => x.name)).toEqual(["A", "B"]);
  });

  it("writes last use at most once a minute", () => {
    const c = clock();
    const file = path.join(scratch, "a4.json");
    const book = new AccountBook(file, c);
    const { token } = book.create({ name: "A", level: "read" }, "x");
    book.verify(token);
    const first = fs.statSync(file).mtimeMs;
    const used = book.list()[0].lastUsedAt;
    expect(used).toBe(c());
    c.add(30_000);
    fs.utimesSync(file, new Date(first - 10_000), new Date(first - 10_000));
    const before = fs.statSync(file).mtimeMs;
    book.verify(token);
    expect(fs.statSync(file).mtimeMs).toBe(before);
    expect(book.list()[0].lastUsedAt).toBe(used);
    c.add(31_000);
    book.verify(token);
    expect(book.list()[0].lastUsedAt).toBe(c());
  });
});

describe("what each level may do", () => {
  it("has Korean labels", () => {
    expect(LEVEL_LABEL).toEqual({ read: "보기", input: "입력", run: "실행", admin: "관리" });
  });

  it("read only looks, and never at secrets", () => {
    for (const r of ["/sessions", "/reports", "/reports/r-1", "/team", "/team/pulse", "/knowledge/search", "/control", "/governance", "/usage", "/team/members/minsu/briefing"]) expect(allowed("read", "GET", r)).toBe(true);
    for (const r of ["/accounts", "/shares", "/notify", "/mcp/key", "/tunnel", "/agents", "/cacao", "/issue-watch"]) expect(allowed("read", "GET", r), r).toBe(false);
    for (const r of ["/sessions", "/sessions/abc/input", "/chat", "/reports/r-1/review", "/knowledge/ask", "/duet/start"]) expect(allowed("read", "POST", r), r).toBe(false);
  });

  it("input talks to what runs, but starts nothing", () => {
    for (const r of ["/sessions/abc/input", "/alerts/ack", "/crew/say", "/pm/ask", "/reports/r-1/review", "/inbox/approve", "/duet/checkpoints/cp-12345678/confirm", "/team/members/x/step"]) expect(allowed("input", "POST", r), r).toBe(true);
    for (const r of ["/chat", "/sessions", "/sessions/abc/kill", "/duet/start", "/crew/plan", "/knowledge/ask", "/research", "/worktrees/abc/apply", "/reports/r-1/commit"]) expect(allowed("input", "POST", r), r).toBe(false);
  });

  it("run starts and stops work, but cannot change access, rules or people", () => {
    for (const r of ["/sessions", "/sessions/abc/kill", "/duet/start", "/duet/errands/du-12345678/report", "/crew/plan", "/queue/abc", "/worktrees/abc/apply", "/knowledge/ask", "/research", "/reports", "/reports/r-1/commit", "/team/pulse/fetch", "/team/members/x/write"]) expect(allowed("run", "POST", r), r).toBe(true);
    expect(allowed("run", "PUT", "/where")).toBe(true);
    for (const r of ["/accounts", "/shares", "/team/members", "/team/members/x/remove", "/team/members/x/contact", "/team/members/x/send", "/control/freeze", "/control/stop-all", "/governance", "/notify/test", "/mcp/key", "/usage/limits", "/hooks", "/agents"]) expect(allowed("run", "POST", r), r).toBe(false);
  });

  it("admin may do everything, and unknown writes need admin", () => {
    for (const r of ["/accounts", "/shares", "/control/freeze", "/team/members", "/something-new"]) expect(allowed("admin", "POST", r)).toBe(true);
    expect(needed("POST", "/something-new")).toBe("admin");
    expect(needed("DELETE", "/sessions/abc")).toBe("admin");
    expect(needed("GET", "/something-new")).toBe("read");
    // the owner's own AI conversations, whole
    for (const r of ["/conversations?cwd=x", "/conversations/claude/11111111-2222", "/outside"]) expect(needed("GET", r)).toBe("admin");
    expect(needed("POST", "/runner/chat")).toBe("admin");
    // The control chat and its switch can start sessions and loosen policies: never below admin.
    for (const t of ["chat", "supervisor", "suggestion"]) expect(allowed("run", "WS", t, true), t).toBe(false);
    expect(needed("GET", "/sessions?cwd=x")).toBe("read");
  });

  it("covers websocket messages, unknown ones need admin", () => {
    expect(allowed("read", "", "attach", true)).toBe(true);
    expect(allowed("read", "", "input", true)).toBe(false);
    expect(allowed("input", "", "input", true)).toBe(true);
    expect(allowed("input", "", "create", true)).toBe(false);
    expect(allowed("run", "", "create", true)).toBe(true);
    expect(allowed("run", "", "set_policy", true)).toBe(false);
    expect(allowed("run", "", "tunnel", true)).toBe(false);
    expect(needed("", "whatever", true)).toBe("admin");
  });
});

describe("share links", () => {
  it("opens until it expires, counts views, and keeps only the hash", () => {
    const c = clock();
    const file = path.join(scratch, "s1.json");
    const book = new ShareBook(file, c);
    const r = book.create({ kind: "report", root: scratch, ref: "r-1", title: "장바구니 보고서" }, "정모");
    expect(r.path).toBe(`/share/${r.token}`);
    expect(r.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(r.share).toMatchObject({ kind: "report", ref: "r-1", title: "장바구니 보고서", createdBy: "정모", views: 0, expiresAt: c() + 72 * 3_600_000 });
    expect(r.share.id).toMatch(/^sh-[a-z0-9]{8}$/);
    expect(fs.readFileSync(file, "utf8")).not.toContain(r.token);
    expect(book.open(r.token)?.views).toBe(1);
    expect(book.open(r.token)?.views).toBe(2);
    expect(book.open("nope")).toBeNull();
    expect(book.open(r.token.slice(0, -2) + "zz")).toBeNull();
    c.add(72 * 3_600_000);
    expect(book.open(r.token)).toBeNull();
    expect(book.list()[0].views).toBe(2);
  });

  it("can be revoked, is listed per project, and refuses bad input", () => {
    const book = new ShareBook(path.join(scratch, "s2.json"));
    const a = book.create({ kind: "team-now", root: path.join(scratch, "p1"), hours: 1 }, "x");
    book.create({ kind: "wiki", root: path.join(scratch, "p2") }, "x");
    expect(book.list(path.join(scratch, "p1")).map((s) => s.id)).toEqual([a.share.id]);
    expect(book.list()).toHaveLength(2);
    book.revoke(a.share.id);
    expect(book.open(a.token)).toBeNull();
    expect(() => book.revoke("sh-none")).toThrow(/없습니다/);
    expect(() => book.create({ kind: "secret", root: scratch }, "x")).toThrow(/공유할 것/);
    expect(() => book.create({ kind: "report", root: "" }, "x")).toThrow(/폴더/);
    expect(() => book.create({ kind: "report", root: scratch, hours: 31 * 24 }, "x")).toThrow(/30일/);
    expect(() => book.create({ kind: "report", root: scratch, hours: 0 }, "x")).toThrow(/30일/);
  });
});

describe("shared page", () => {
  it("escapes everything and keeps only safe markdown", () => {
    expect(escapeHtml(`<a href="x">'&`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;");
    const html = markdownToSafeHtml(
      [
        "# 제목 <script>alert(1)</script>",
        "",
        "문단 **굵게** `code` [좋은](https://example.com/a) [나쁜](javascript:alert(1))",
        "",
        "- 하나",
        "- 둘 <img src=x onerror=alert(1)>",
        "1. 첫째",
        "",
        "```",
        "<b>code</b>",
        "```",
      ].join("\n"),
    );
    expect(html).toContain("<h2>제목 &lt;script&gt;alert(1)&lt;/script&gt;</h2>");
    expect(html).toContain("<strong>굵게</strong>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain('<a href="https://example.com/a" rel="noopener noreferrer nofollow">좋은</a>');
    expect(html).not.toContain('href="javascript');
    expect(html).toContain("<ul>\n<li>하나</li>\n<li>둘 &lt;img src=x onerror=alert(1)&gt;</li>\n</ul>\n<ol>\n<li>첫째</li>\n</ol>");
    expect(html).toContain("<pre><code>&lt;b&gt;code&lt;/b&gt;</code></pre>");
    expect(html).not.toMatch(/<script|<img/);
  });

  it("renders a standalone page with no scripts and the expiry", () => {
    const page = shareHtml("보고서 <1>", "<p>본문</p>", { expiresAt: new Date(2026, 11, 17, 9, 5).getTime(), by: "정모", project: "shop" });
    expect(page.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(page).toContain("<title>보고서 &lt;1&gt;</title>");
    expect(page).toContain("shop · 정모 공유 · 읽기 전용 공유 · 2026-12-17 09:05까지");
    expect(page).toContain("<p>본문</p>");
    expect(page).not.toMatch(/<script|<link|https?:\/\//);
    expect(page).toContain('name="robots" content="noindex,nofollow"');
  });
});
