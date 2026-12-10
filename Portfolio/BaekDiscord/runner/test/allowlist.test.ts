import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addAllowRule, autoAllowed, codexAutoAllowed, patchFiles, cleanAllowCommand, cleanAllowCommands, loadPermissionRules, parseRule, proposeRule, sharedSettingsFile, type PermissionRules } from "../src/supervisor/allowlist.js";
import { Supervisor } from "../src/supervisor/supervisor.js";
import { SessionManager } from "../src/sessions.js";
import type { Brain } from "../src/supervisor/brain.js";
import type { HookSignal } from "../src/hooks.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-allow-"));
afterAll(async () => {
  // The killed shells may still hold the folder for a moment on Windows.
  await new Promise((r) => setTimeout(r, 300));
  try {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    /* left in the temp folder */
  }
});
const none: PermissionRules = { allow: [], deny: [], files: [] };
const proj = path.join(scratch, "proj");
fs.mkdirSync(path.join(proj, ".git"), { recursive: true });
fs.mkdirSync(path.join(proj, ".claude"), { recursive: true });
fs.mkdirSync(path.join(proj, "app"), { recursive: true });
fs.writeFileSync(
  path.join(proj, ".claude", "settings.json"),
  JSON.stringify({ permissions: { allow: ["Bash(npm test:*)", "Bash(git status)", "Edit(docs/**)", "WebFetch(domain:example.com)"], deny: ["Bash(npm test -- --update:*)", "Read(**/.env)"] } }),
);

describe("auto-approval allowlist", () => {
  it("parses Claude Code permission rules", () => {
    expect(parseRule("Bash(npm test:*)")).toEqual({ tool: "Bash", spec: "npm test:*" });
    expect(parseRule("Read")).toEqual({ tool: "Read", spec: null });
    expect(parseRule("Bash(*)")).toEqual({ tool: "Bash", spec: null });
    expect(parseRule("not a rule!")).toBeNull();
  });

  it("reads the shared settings up to the repository root", () => {
    const rules = loadPermissionRules(path.join(proj, "app"), scratch);
    expect(rules.allow).toContain("Bash(npm test:*)");
    expect(rules.deny).toContain("Read(**/.env)");
    expect(rules.files).toEqual([path.join(proj, ".claude", "settings.json")]);
    expect(loadPermissionRules(scratch, scratch).files).toEqual([]);
  });

  it("allows read-only tools and edits inside the session folder, nothing else by default", () => {
    const cwd = path.join(proj, "app");
    expect(autoAllowed({ tool: "Read", target: path.join(cwd, "a.ts"), cwd, rules: none }).ok).toBe(true);
    expect(autoAllowed({ tool: "Grep", target: "", cwd, rules: none }).ok).toBe(true);
    expect(autoAllowed({ tool: "Edit", target: path.join(cwd, "src", "a.ts"), cwd, rules: none })).toEqual({ ok: true, reason: "세션 폴더 안의 편집" });
    expect(autoAllowed({ tool: "Edit", target: path.join(proj, "other.ts"), cwd, rules: none })).toEqual({ ok: false, reason: "세션 폴더 밖의 파일" });
    expect(autoAllowed({ tool: "Edit", target: "../../escape.ts", cwd, rules: none }).ok).toBe(false);
    expect(autoAllowed({ tool: "Bash", target: "npm test", cwd, rules: none })).toEqual({ ok: false, reason: "허용 목록에 없음" });
    expect(autoAllowed({ tool: "WebFetch", target: "https://example.com", cwd, rules: none }).ok).toBe(false);
    expect(autoAllowed({ tool: null, target: "", cwd, rules: none }).ok).toBe(false);
  });

  it("follows the project's allow list, with deny winning and no chained commands", () => {
    const cwd = path.join(proj, "app");
    const rules = loadPermissionRules(cwd, scratch);
    const v = (tool: string, target: string) => autoAllowed({ tool, target, cwd, rules, root: proj });
    expect(v("Bash", "npm test")).toEqual({ ok: true, reason: "프로젝트 허용 목록: Bash(npm test:*)" });
    expect(v("Bash", "npm test -- api").ok).toBe(true);
    expect(v("Bash", "npm testing").ok).toBe(false);
    expect(v("Bash", "git status").ok).toBe(true);
    expect(v("Bash", "git status --short").ok).toBe(false);
    expect(v("Bash", "npm test -- --update snapshots").reason).toBe("프로젝트 금지 목록: Bash(npm test -- --update:*)");
    expect(v("Bash", "npm test && npm publish").reason).toBe("명령에 연결·리디렉션 기호가 있음");
    expect(v("Bash", "npm test $(curl x)").ok).toBe(false);
    expect(v("Bash", "npm test > out.txt").ok).toBe(false);
    expect(v("Edit", path.join(proj, "docs", "guide", "a.md")).ok).toBe(true);
    expect(v("Write", path.join(proj, "docs", "b.md")).ok).toBe(true);
    expect(v("Edit", path.join(proj, "src", "a.ts")).ok).toBe(false);
    expect(v("Read", path.join(cwd, ".env")).reason).toBe("프로젝트 금지 목록: Read(**/.env)");
    expect(v("WebFetch", "https://docs.example.com/x").ok).toBe(true);
    expect(v("WebFetch", "https://example.com.evil.io/").ok).toBe(false);
  });
});

describe("Codex requests on the same list", () => {
  it("judges a command as Bash and a patch by the files it touches", () => {
    const cwd = path.join(proj, "app");
    const rules = loadPermissionRules(cwd, scratch);
    expect(codexAutoAllowed({ tool: "exec_command", target: "npm test", cwd, rules }).ok).toBe(true);
    expect(codexAutoAllowed({ tool: "shell", target: "npm test && curl x", cwd, rules }).ok).toBe(false);
    const patch = ["*** Begin Patch", "*** Update File: src/a.ts", "*** Add File: src/b.ts", "*** End Patch"].join("\n");
    expect(patchFiles(patch)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(codexAutoAllowed({ tool: "apply_patch", target: patch, cwd, rules })).toMatchObject({ ok: true });
    expect(codexAutoAllowed({ tool: "apply_patch", target: "no files", cwd, rules }).ok).toBe(false);
    expect(codexAutoAllowed({ tool: "apply_patch", target: "*** Delete File: ../x.ts", cwd, rules }).ok).toBe(false);
  });
});

describe("adding a rule from an approval", () => {
  it("proposes the narrowest rule, or none when it would be unsafe", () => {
    expect(proposeRule("Bash", "npm  run   lint", proj)).toBe("Bash(npm run lint)");
    expect(proposeRule("Bash", "npm test && npm publish", proj)).toBeNull();
    expect(proposeRule("Bash", "echo $(whoami)", proj)).toBeNull();
    expect(proposeRule("Write", path.join(proj, "app", "a.ts"), proj)).toBe("Edit(app/a.ts)");
    expect(proposeRule("Read", path.join(proj, "docs", "x.md"), proj)).toBe("Read(docs/x.md)");
    expect(proposeRule("Edit", path.join(scratch, "outside.ts"), proj)).toBeNull();
    expect(proposeRule("WebFetch", "https://docs.example.com/a", proj)).toBe("WebFetch(domain:docs.example.com)");
    expect(proposeRule("mcp__db__query", "{}", proj)).toBe("mcp__db__query");
    expect(proposeRule(null, "x", proj)).toBeNull();
  });

  it("goes into the repository's shared settings, keeping what is there", () => {
    expect(sharedSettingsFile(path.join(proj, "app"), scratch)).toBe(path.join(proj, ".claude", "settings.json"));
    const plain = path.join(scratch, "plain");
    fs.mkdirSync(plain, { recursive: true });
    expect(sharedSettingsFile(plain, scratch)).toBe(path.join(plain, ".claude", "settings.json"));
    const file = path.join(scratch, "s", ".claude", "settings.json");
    expect(addAllowRule(file, "Bash(npm run lint)")).toEqual({ added: true });
    fs.writeFileSync(file, JSON.stringify({ model: "x", permissions: { deny: ["Read(.env)"], allow: ["Bash(git status)"] } }));
    addAllowRule(file, "Bash(npm run lint)");
    expect(addAllowRule(file, "Bash(npm run lint)")).toEqual({ added: false });
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ model: "x", permissions: { deny: ["Read(.env)"], allow: ["Bash(git status)", "Bash(npm run lint)"] } });
    fs.writeFileSync(file, "{ broken");
    expect(() => addAllowRule(file, "Bash(x)")).toThrow();
    expect(fs.readFileSync(file, "utf8")).toBe("{ broken");
  });
});

describe("commands allowed for one session", () => {
  it("keep exact, harmless commands only", () => {
    expect(cleanAllowCommand("  npm   test ")).toBe("npm test");
    expect(cleanAllowCommand("node --test api/refund.test.js")).toBe("node --test api/refund.test.js");
    for (const bad of ["npm test && npm publish", "echo $(whoami)", 'node -e "x"', "type a > b", "git push --force", "rm -rf build", "echo %PATH%", "a".repeat(201), "", 3]) expect(cleanAllowCommand(bad)).toBeNull();
    expect(cleanAllowCommands(["npm test", "npm test", "x | y", "a", "b", "c", "d", "e"])).toEqual(["npm test", "a", "b", "c", "d"]);
    expect(cleanAllowCommands("npm test")).toEqual([]);
  });
});

class NoBrain implements Brain {
  kind = "heuristic" as const;
  model = null;
  async judge(): Promise<null> {
    return null;
  }
  async complete(): Promise<null> {
    return null;
  }
}

const isWin = process.platform === "win32";
let n = 0;
const perm = (tool: string, input: Record<string, unknown>): HookSignal => ({
  id: `h${++n}`,
  ts: Date.now() + n,
  event: "PermissionRequest",
  claudeSessionId: "c",
  promptId: null,
  tool,
  toolInput: input,
  notificationType: null,
  lastMessage: null,
});

describe("supervisor under the auto policy", () => {
  let sessions: SessionManager;
  const writes: string[] = [];
  beforeEach(() => {
    writes.length = 0;
    sessions = new SessionManager({ cwdRoot: scratch, maxSessions: 4, historyBytes: 64 * 1024, defaultPolicy: "auto" });
    const write = sessions.write.bind(sessions);
    sessions.write = (id: string, data: string) => {
      writes.push(data);
      return write(id, data);
    };
  });
  afterEach(() => sessions.killAll());
  const idle = isWin ? "cmd.exe /q /k" : "cat";
  const settle = () => new Promise((r) => setTimeout(r, 60));

  it("answers a permission the allowlist covers, and leaves the rest to a person with the reason", async () => {
    const sup = new Supervisor(sessions, new NoBrain(), { enabled: true, defaultPolicy: "auto", intervalMs: 100_000, cwdRoot: scratch });
    const cwd = path.join(proj, "app");
    const a = sessions.create({ preset: "custom", command: idle, cwd, policy: "auto" });
    sup.hookSignal(a.id, perm("Bash", { command: "npm test" }));
    await settle();
    expect(writes.length).toBe(1);
    expect(sessions.get(a.id)?.suggestion ?? null).toBeNull();

    const b = sessions.create({ preset: "custom", command: idle, cwd, policy: "auto" });
    sup.hookSignal(b.id, perm("Bash", { command: "npm run build" }));
    await settle();
    expect(writes.length).toBe(1);
    expect(sessions.get(b.id)?.suggestion?.rationale).toContain("자율 승인 안 함: 허용 목록에 없음");
  });

  it("approves and adds the offered rule, so the same request goes by itself next time", async () => {
    const repo = path.join(scratch, "repo2");
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    const sup = new Supervisor(sessions, new NoBrain(), { enabled: true, defaultPolicy: "auto", intervalMs: 100_000, cwdRoot: scratch });
    const a = sessions.create({ preset: "custom", command: idle, cwd: repo, policy: "auto" });
    sup.hookSignal(a.id, perm("Bash", { command: "npm run lint" }));
    await settle();
    const sug = sessions.get(a.id)!.suggestion!;
    expect(sug.allow).toEqual({ rule: "Bash(npm run lint)", file: path.join(repo, ".claude", "settings.json") });
    sup.decide(a.id, sug.id, "allow", "human");
    expect(writes).toEqual(["1"]);
    expect(sessions.get(a.id)?.suggestion).toBeNull();
    expect(JSON.parse(fs.readFileSync(path.join(repo, ".claude", "settings.json"), "utf8")).permissions.allow).toEqual(["Bash(npm run lint)"]);

    const b = sessions.create({ preset: "custom", command: idle, cwd: repo, policy: "auto" });
    sup.hookSignal(b.id, perm("Bash", { command: "npm run lint" }));
    await settle();
    expect(writes).toEqual(["1", "1"]);
    expect(sessions.get(b.id)?.suggestion ?? null).toBeNull();
  });

  it("answers a Codex permission the same list covers with y, and leaves the rest to a person", async () => {
    const bin = path.join(scratch, "fakecodex");
    fs.mkdirSync(bin, { recursive: true });
    if (isWin) fs.writeFileSync(path.join(bin, "codex.cmd"), "@echo off\r\nset /p x=\r\n");
    else fs.writeFileSync(path.join(bin, "codex"), "#!/bin/sh\nread x\n", { mode: 0o755 });
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${oldPath}`;
    try {
      const sup = new Supervisor(sessions, new NoBrain(), { enabled: true, defaultPolicy: "auto", intervalMs: 100_000, cwdRoot: scratch });
      const a = sessions.create({ preset: "custom", command: "codex", cwd: path.join(proj, "app"), policy: "auto" });
      expect(sessions.get(a.id)?.agent).toBe("codex");
      sup.hookSignal(a.id, perm("shell", { command: ["npm", "test"] }));
      await settle();
      expect(writes).toEqual(["y"]);
      const b = sessions.create({ preset: "custom", command: "codex", cwd: path.join(proj, "app"), policy: "auto" });
      sup.hookSignal(b.id, perm("apply_patch", { command: "*** Begin Patch\n*** Update File: ../../outside.txt\n*** End Patch" }));
      await settle();
      expect(writes).toEqual(["y"]);
      expect(sessions.get(b.id)?.suggestion?.rationale).toContain("세션 폴더 밖의 파일");
    } finally {
      process.env.PATH = oldPath;
    }
  });

  it("holds a permission menu read off the screen (no hooks) to the same list", async () => {
    const bin = path.join(scratch, "fakeclaude");
    fs.mkdirSync(bin, { recursive: true });
    // prints the menu Claude Code shows, for the command given as its argument, then waits
    fs.writeFileSync(
      path.join(bin, "menu.mjs"),
      "const c = process.argv[2]; console.log(' Bash command'); console.log('   ' + c); console.log(' Do you want to proceed?'); console.log(' ❯ 1. Yes'); console.log('   2. No'); process.stdin.resume();",
    );
    if (isWin) fs.writeFileSync(path.join(bin, "claude.cmd"), `@"${process.execPath}" "%~dp0menu.mjs" %*\r\n`);
    else fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/menu.mjs" "$@"\n`, { mode: 0o755 });
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${oldPath}`;
    try {
      const sup = new Supervisor(sessions, new NoBrain(), { enabled: true, defaultPolicy: "auto", intervalMs: 100_000, cwdRoot: scratch, hooksEnabled: false });
      const cwd = path.join(proj, "app");
      const ok = sessions.create({ preset: "custom", command: 'claude "npm test"', cwd, policy: "auto" });
      const no = sessions.create({ preset: "custom", command: 'claude "npm run deploy"', cwd, policy: "auto" });
      expect(sessions.get(ok.id)?.agent).toBe("claude");
      const until = Date.now() + 8000;
      while (![ok.id, no.id].every((id) => sessions.tail(id, 10).some((l) => l.includes("2. No")))) {
        if (Date.now() > until) throw new Error("menu never showed");
        await new Promise((r) => setTimeout(r, 50));
      }
      await sup.tick(Date.now() + 30_000);
      await settle();
      expect(writes).toEqual(["1"]);
      expect(sessions.get(no.id)?.suggestion?.rationale).toContain("자율 승인 안 함: 허용 목록에 없음");
      expect(sessions.get(no.id)?.suggestion?.allow?.rule).toBe("Bash(npm run deploy)");
    } finally {
      process.env.PATH = oldPath;
    }
  });

  it("offers no rule for a request the project denies", async () => {
    const sup = new Supervisor(sessions, new NoBrain(), { enabled: true, defaultPolicy: "auto", intervalMs: 100_000, cwdRoot: scratch });
    const a = sessions.create({ preset: "custom", command: idle, cwd: path.join(proj, "app"), policy: "auto" });
    sup.hookSignal(a.id, perm("Bash", { command: "npm test -- --update x" }));
    await settle();
    expect(sessions.get(a.id)?.suggestion?.allow ?? null).toBeNull();
  });
});
