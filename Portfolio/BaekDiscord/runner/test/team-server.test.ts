import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRunnerServer } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";
import type { OnboardingPack, TeamMember } from "../src/protocol.js";
import { writeHandoff } from "../src/handoff.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-team-srv-"));
const proj = path.join(scratch, "shop");
fs.mkdirSync(path.join(proj, "server"), { recursive: true });
const sh = (...a: string[]) => execFileSync("git", a, { cwd: proj, windowsHide: true });
sh("init", "-q", "-b", "main");
fs.writeFileSync(path.join(proj, "server", "api.ts"), "export const a = 1;\n");
sh("add", "-A");
sh("-c", "user.name=정모", "-c", "user.email=x@example.invalid", "commit", "-q", "-m", "feat: 주문 API");

const config: RunnerConfig = {
  host: "127.0.0.1",
  port: 0,
  tunnelPort: 0,
  tunnelIdleMs: 60 * 60_000,
  tunnelMaxMs: 0,
  token: "test-token",
  cwdRoot: scratch,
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

describe("team routes", () => {
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  const auth = { authorization: "Bearer test-token", "content-type": "application/json" };
  const get = async <T>(route: string) => (await (await fetch(`${base}${route}`, { headers: auth })).json()) as T;
  const post = (route: string, body: unknown) => fetch(`${base}${route}`, { method: "POST", headers: auth, body: JSON.stringify(body) });

  beforeAll(async () => {
    vi.spyOn(process, "cwd").mockReturnValue(scratch);
    runner = createRunnerServer(config);
    base = `http://127.0.0.1:${await runner.listen()}/runner`;
  });

  afterAll(async () => {
    await runner.close();
    vi.restoreAllMocks();
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  it("adds people with Korean names, serves the pack by an encoded path, marks a step, writes the file", async () => {
    expect((await post("/team/members", { root: proj, name: "정모", role: "백엔드" })).status).toBe(201);
    expect((await post("/team/members", { root: proj, name: "지은", role: "프론트엔드" })).status).toBe(201);
    const team = await get<{ members: TeamMember[] }>(`/team?cwd=${encodeURIComponent(proj)}`);
    expect(team.members.map((m) => m.name).sort()).toEqual(["정모", "지은"]);
    const id = encodeURIComponent("지은");
    const { pack } = await get<{ pack: OnboardingPack }>(`/team/members/${id}/onboarding?cwd=${encodeURIComponent(proj)}`);
    expect(pack.member.name).toBe("지은");
    expect(pack.buddy).toBe("정모");
    expect(pack.areas[0].owner).toBe("정모");
    const step = (await (await post(`/team/members/${id}/step`, { root: proj, step: "guide", done: true })).json()) as { pack: OnboardingPack };
    expect(step.pack.checklist.find((c) => c.id === "guide")?.done).toBeTypeOf("number");
    const file = path.join(proj, ".devhub", "onboarding", "지은.md");
    for (let t = 0; t < 100 && !fs.existsSync(file); t++) await new Promise((r) => setTimeout(r, 50));
    expect(fs.readFileSync(file, "utf8")).toContain("## 코드 지도");
    expect((await post(`/team/members/${id}/remove`, { root: proj })).status).toBe(200);
  });

  it("an AI over MCP cannot add people", async () => {
    const r = await fetch(`${base}/team/members`, { method: "POST", headers: { ...auth, "x-devhub-via": "mcp" }, body: JSON.stringify({ root: proj, name: "누군가" }) });
    expect(r.status).toBe(400);
  });

  it("keeps a member's own webhook on this PC, sends them the guide, and never shows the address", async () => {
    expect((await post("/team/members", { root: proj, name: "지은", role: "프론트엔드" })).status).toBe(201);
    const hook = "https://discord.com/api/webhooks/123456789/abcdefghijklmnopqrstuvwxyz_0123";
    const real = globalThis.fetch;
    const sent: string[] = [];
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).startsWith("https://discord.com/")) {
        sent.push(JSON.parse(String(init?.body)).content as string);
        return new Response(null, { status: 204 });
      }
      return real(input, init);
    });
    try {
      expect((await post("/team/members/%EC%A7%80%EC%9D%80/contact", { root: proj, discord: "http://evil.example/x" })).status).toBe(400);
      expect((await post("/team/members/%EC%A7%80%EC%9D%80/send", { root: proj })).status).toBe(400);
      const set = await post("/team/members/%EC%A7%80%EC%9D%80/contact", { root: proj, discord: hook, telegram: "123456" });
      expect(set.status).toBe(200);
      const setBody = (await set.json()) as { reach: string[]; warning?: string };
      expect(setBody.reach).toEqual(["telegram", "discord"]);
      expect(setBody.warning).toMatch(/토큰/);

      const team = await get<{ reach: Record<string, string[]> }>(`/team?cwd=${encodeURIComponent(proj)}`);
      expect(team.reach["지은"]).toEqual(["telegram", "discord"]);
      expect(JSON.stringify(team)).not.toContain("webhooks");
      expect(fs.readFileSync(path.join(proj, ".devhub", "team.json"), "utf8")).not.toContain("webhooks");

      const r = await post("/team/members/%EC%A7%80%EC%9D%80/send", { root: proj });
      expect(r.status).toBe(200);
      // Telegram has no bot token here, so only Discord goes.
      expect(((await r.json()) as { results: Array<{ channel: string; ok: boolean }> }).results).toEqual([{ channel: "discord", ok: true }]);
      const msg = sent.at(-1)!;
      expect(msg).toContain("지은님");
      expect(msg).toContain(".devhub/onboarding/지은.md");
      expect(msg.length).toBeLessThanOrEqual(1900);

      await post("/team/members/%EC%A7%80%EC%9D%80/remove", { root: proj });
      const after = await get<{ reach: Record<string, string[]> }>(`/team?cwd=${encodeURIComponent(proj)}`);
      expect(after.reach["지은"]).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it("a contact given with the new member gets the guide once it is written", async () => {
    const hook = "https://discord.com/api/webhooks/555555555/newmember_abcdefghijklmnopqrstu";
    const real = globalThis.fetch;
    const sent: string[] = [];
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input) === hook) {
        sent.push(JSON.parse(String(init?.body)).content as string);
        return new Response(null, { status: 204 });
      }
      return real(input, init);
    });
    try {
      expect((await post("/team/members", { root: proj, name: "Dana", role: "디자인", discord: hook })).status).toBe(201);
      for (let i = 0; i < 50 && !sent.length; i++) await new Promise((r) => setTimeout(r, 100));
      expect(sent[0]).toContain("Dana님, shop에 오신 걸 환영합니다");
    } finally {
      spy.mockRestore();
    }
  });

  it("each member's morning part is about that project and that person", async () => {
    expect((await fetch(`${base}/team/members/nobody/briefing?cwd=${encodeURIComponent(proj)}`, { headers: auth })).status).toBe(404);
    const quiet = await get<{ text: string | null }>(`/team/members/dana/briefing?cwd=${encodeURIComponent(proj)}`);
    // Nothing of her own yet, but she hears what the others are doing in that project.
    expect(quiet.text).toMatch(/## 팀은 지금 \(shop\)\n- 정모: server · 최근 "feat: 주문 API"/);
    expect(quiet.text).not.toContain("넘겨받은 일");
    writeHandoff(proj, { id: "2026-12-13-pay", title: "결제 화면 마무리", author: "정모", at: Date.now(), folder: "", branch: null, agent: "claude", source: "agent", to: ["Dana"], files: [], done: [], decisions: [], failed: [], next: ["버튼 색"], cautions: [], closed: [] });
    const r = await get<{ text: string | null }>(`/team/members/dana/briefing?cwd=${encodeURIComponent(proj)}`);
    expect(r.text).toMatch(/^\[DevHub\] Dana님 아침 브리핑 .* · shop\n/);
    expect(r.text).toContain("넘겨받은 일: 결제 화면 마무리 (shop, 정모)");
    const other = await get<{ text: string | null }>(`/team/members/%EC%A0%95%EB%AA%A8/briefing?cwd=${encodeURIComponent(proj)}`);
    expect(other.text ?? "").not.toContain("넘겨받은 일");
  });

  it("serves the team pulse, tells the control chat, and keeps the remote fetch for people", async () => {
    const r = await get<{ pulse: { base: string | null; members: Array<{ id: string | null; name: string; commits: number; areas: string[]; handed: string[] }> } }>(`/team/pulse?cwd=${encodeURIComponent(proj)}&fresh=1`);
    expect(r.pulse.base).toBe("main");
    expect(r.pulse.members.find((m) => m.name === "정모")).toMatchObject({ commits: 1, areas: ["server"] });
    expect(r.pulse.members.find((m) => m.id === "dana")?.handed).toEqual(["결제 화면 마무리 (정모)"]);
    const mcp = await fetch(`${base}/team/pulse/fetch`, { method: "POST", headers: { ...auth, "x-devhub-via": "mcp" }, body: JSON.stringify({ root: proj }) });
    expect(mcp.status).toBe(400);
    // No remote here: the fetch says so instead of pretending.
    const f = await post("/team/pulse/fetch", { root: proj });
    expect(f.status).toBe(400);
  });
});
