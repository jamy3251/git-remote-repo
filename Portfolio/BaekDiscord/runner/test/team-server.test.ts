import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRunnerServer } from "../src/server.js";
import type { RunnerConfig } from "../src/config.js";
import type { OnboardingPack, TeamMember } from "../src/protocol.js";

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
});
