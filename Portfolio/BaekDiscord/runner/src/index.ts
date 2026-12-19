import { loadConfig } from "./config.js";
import path from "node:path";
import { CrashGuard } from "./crashguard.js";
import { createRunnerServer } from "./server.js";
import { presetInfos } from "./presets.js";
import { languageInfos } from "./compiler/languages.js";

const cfg = loadConfig();
const runner = createRunnerServer(cfg);

const failedToStart = (e: NodeJS.ErrnoException) => {
  if (e.code === "EADDRINUSE") console.error(`[devhub-runner] 포트 ${cfg.port}을 이미 다른 프로그램이 쓰고 있습니다. DevHub가 이미 켜져 있는지 확인하세요 (다른 포트로 켜려면 RUNNER_PORT).`);
  else console.error(`[devhub-runner] 켜지 못했습니다: ${e.message}`);
  process.exit(2);
};
runner.server.once("error", failedToStart);

runner.listen().then((port) => {
  const log = (m: string) => console.log(`[devhub-runner] ${m}`);
  // From here on sessions are running: a missed error is recorded instead of ending them all.
  runner.server.off("error", failedToStart);
  new CrashGuard({
    file: path.join(runner.dataDir, "crash.log"),
    tell: (m) => {
      console.error(`[devhub-runner] 놓친 오류 (계속 실행): ${m}`);
      void runner.alerts.raise(`crash:${m.slice(0, 60)}`, "mid", `러너 안에서 오류가 났지만 계속 돌고 있습니다: ${m} (자세한 것은 .data/crash.log)`).catch(() => undefined);
    },
    die: () => {
      console.error("[devhub-runner] 오류가 계속 나서 다시 시작합니다");
      process.exit(1);
    },
  }).install();
  log(`listening on http://${cfg.host}:${port}  (API under /runner, dashboard proxied from ${cfg.webProxy ?? "off"})`);
  log(`tunnel listener: 127.0.0.1:${runner.tunnelPort()} (remote traffic only; serves /control and the runner API)`);
  log(`cwd root: ${cfg.cwdRoot}`);
  log(`token: ${cfg.token}`);
  log(`dashboard: http://127.0.0.1:${port}${cfg.dashboardPath}#rt=${cfg.token}`);
  log(`presets: ${presetInfos().map((p) => `${p.id}${p.available ? "" : "(x)"}`).join(", ")}`);
  log(`languages: ${languageInfos().map((l) => `${l.id}${l.available ? "" : "(x)"}`).join(", ")}`);
  const sup = runner.supervisor.config();
  log(`supervisor: ${sup.enabled ? "on" : "off"}, default policy ${sup.defaultPolicy}, brain ${sup.brain}${sup.brainModel ? ` (${sup.brainModel})` : ""}, notify ${sup.notifyWebhook ? "on" : "off"}`);
  const t = runner.tunnel.status();
  log(`tunnel providers: ngrok ${t.available.ngrok ? "ok" : "missing"}, cloudflared ${t.available.cloudflared ? "ok" : "missing"}`);
  if (process.env.RUNNER_TUNNEL === "1") void runner.tunnel.start();
});

const shutdown = () => {
  console.log("[devhub-runner] shutting down");
  runner.close().finally(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
