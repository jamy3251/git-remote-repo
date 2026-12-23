import { defineConfig } from "vitest/config";

/**
 * Files that start a runner or open real terminals (ConPTY on Windows). Run together with everything else,
 * one worker per core starves the terminals and a different one of these times out in each full run.
 * They run after the plain tests, a few at a time; the plain tests keep running in parallel.
 */
const TERMINALS = [
  "accounts-server", "picture-server", "room-server",
  "allowlist",
  "control-server",
  "crew-server",
  "decisions",
  "demo",
  "duet-server",
  "handoff-server",
  "hooks",
  "insight",
  "links-server",
  "notify-server",
  "pm-server",
  "server",
  "supervisor",
  "takeover-server",
  "team-server",
  "teamwork-server",
  "tunnel-listener",
  "webcode",
  "webchats",
  "tell-ai",
  "oauth-server",
].map((n) => `test/${n}.test.ts`);

export default defineConfig({
  test: {
    testTimeout: 30000,
    // News reads public feeds over the network; tests turn it on only with a fake fetch (cfg.newsFetch).
    env: { DEVHUB_NEWS: "off" },
    projects: [
      { extends: true, test: { name: "unit", include: ["test/**/*.test.ts"], exclude: TERMINALS, maxWorkers: 8, sequence: { groupOrder: 0 } } },
      { extends: true, test: { name: "terminals", include: TERMINALS, maxWorkers: 3, sequence: { groupOrder: 1 } } },
    ],
  },
});
