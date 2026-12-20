import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { canInjectCodexHooks, projectHasCodexHooks, withCodexHooks, writeCodexHookLauncher, CODEX_HOOK_EVENTS } from "../src/hooks.js";
import { codexPieces, splitTrailingEnter } from "../src/sessions.js";
import { codexFailedTurn } from "../src/links.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-codexhooks-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

describe("Codex hooks", () => {
  const plain = path.join(scratch, "plain");
  fs.mkdirSync(path.join(plain, ".git"), { recursive: true });

  it("attach only to an interactive Codex line in a project without hooks of its own", () => {
    expect(canInjectCodexHooks("codex", "pty", plain, scratch)).toBe(true);
    expect(canInjectCodexHooks("codex --model x", "pty", plain, scratch)).toBe(true);
    expect(canInjectCodexHooks("codex exec hi", "pipe", plain, scratch)).toBe(false);
    expect(canInjectCodexHooks("claude", "pty", plain, scratch)).toBe(false);
    expect(canInjectCodexHooks("codex | tee x", "pty", plain, scratch)).toBe(false);
    expect(canInjectCodexHooks("codex --dangerously-bypass-hook-trust", "pty", plain, scratch)).toBe(false);
    expect(canInjectCodexHooks('codex -c "hooks.Stop=[]"', "pty", plain, scratch)).toBe(false);
  });

  it("stay off where the repository brings its own (the trust bypass would run them unreviewed)", () => {
    const a = path.join(scratch, "a");
    fs.mkdirSync(path.join(a, ".git"), { recursive: true });
    fs.mkdirSync(path.join(a, ".codex"), { recursive: true });
    fs.mkdirSync(path.join(a, "sub"), { recursive: true });
    fs.writeFileSync(path.join(a, ".codex", "hooks.json"), "{}");
    expect(projectHasCodexHooks(path.join(a, "sub"), scratch)).toBe(true);
    expect(canInjectCodexHooks("codex", "pty", path.join(a, "sub"), scratch)).toBe(false);

    const b = path.join(scratch, "b");
    fs.mkdirSync(path.join(b, ".git"), { recursive: true });
    fs.mkdirSync(path.join(b, ".codex"), { recursive: true });
    fs.writeFileSync(path.join(b, ".codex", "config.toml"), 'model = "x"\n\n[[hooks.PreToolUse]]\nmatcher = "Bash"\n');
    expect(projectHasCodexHooks(b, scratch)).toBe(true);
    fs.writeFileSync(path.join(b, ".codex", "config.toml"), 'model = "x"\n# hooks are not used here\n');
    expect(projectHasCodexHooks(b, scratch)).toBe(false);
    expect(projectHasCodexHooks(plain, scratch)).toBe(false);
  });

  it("run through a launcher whose path needs no quoting", () => {
    const dir = path.join(scratch, "hooks");
    const win = writeCodexHookLauncher(dir, "s1", String.raw`C:\Program Files\nodejs\node.exe`, String.raw`D:\r\bin\devhub-hook.mjs`, "win32");
    expect(path.basename(win)).toBe("s1.cmd");
    expect(fs.readFileSync(win, "utf8")).toBe(String.raw`@"C:\Program Files\nodejs\node.exe" "D:\r\bin\devhub-hook.mjs"` + "\r\n");
    const sh = writeCodexHookLauncher(dir, "s2", "/usr/bin/node", "/r/bin/devhub-hook.mjs", "linux");
    expect(fs.readFileSync(sh, "utf8")).toBe('#!/bin/sh\nexec "/usr/bin/node" "/r/bin/devhub-hook.mjs"\n');
    expect(() => writeCodexHookLauncher(path.join(scratch, "has space"), "s3", "n", "s", "linux")).toThrow();
  });

  it("are passed for this run only, SessionStart waiting and the rest in the background", () => {
    const line = withCodexHooks("codex --model x", String.raw`C:\d\hooks\s1.cmd`);
    expect(line.startsWith("codex --model x --dangerously-bypass-hook-trust ")).toBe(true);
    for (const e of CODEX_HOOK_EVENTS) expect(line).toContain(`-c "hooks.${e}=[{hooks=[{type='command',command='C:/d/hooks/s1.cmd',`);
    expect(line).toContain(`hooks.SessionStart=[{hooks=[{type='command',command='C:/d/hooks/s1.cmd',timeout=10}]}]`);
    expect(line).toContain(`hooks.Stop=[{hooks=[{type='command',command='C:/d/hooks/s1.cmd',async=true,timeout=10}]}]`);
  });
});

describe("sending a line to Codex", () => {
  it("splits the final Enter off a typed line, and leaves single keys alone", () => {
    expect(splitTrailingEnter("fix the bug\r")).toEqual({ text: "fix the bug" });
    expect(splitTrailingEnter("two\nlines\r\n")).toEqual({ text: "two\nlines" });
    expect(splitTrailingEnter("y\r")).toBeNull();
    expect(splitTrailingEnter("\r")).toBeNull();
    expect(splitTrailingEnter("no enter")).toBeNull();
  });
});

describe("typing into Codex", () => {
  it("gives every ? a key press of its own, so none is taken for the shortcut key", () => {
    expect(codexPieces("됐어? 정말?\r")).toEqual(["됐어", "?", " 정말", "?", "\r"]);
    expect(codexPieces("?뭐야")).toEqual([" ", "?", "뭐야"]);
    expect(codexPieces("그냥\r")).toEqual(["그냥", "\r"]);
    for (const key of ["?", "\r", "\u001b[A", "y\r"]) expect(codexPieces(key)).toEqual([key]);
  });

  it("reads from its record that a turn ended in an error, and only the last turn counts", () => {
    const ev = (type: string, o: object = {}) => JSON.stringify({ timestamp: "2026-12-19T09:13:12.285Z", type: "event_msg", payload: { type, ...o } });
    const limit = ev("task_complete", { error: { message: "You've hit your usage limit. Upgrade or try again at 8:13 PM.", codex_error_info: "usage_limit_exceeded" } });
    expect(codexFailedTurn([ev("task_started"), limit].join("\n"))).toEqual({ reason: "Codex 사용 한도를 다 써서 답하지 못함 (다시 되는 때: 8:13 PM)", at: Date.parse("2026-12-19T09:13:12.285Z") });
    expect(codexFailedTurn([limit, ev("task_started")].join("\n"))).toBeNull();
    expect(codexFailedTurn([limit, ev("task_started"), ev("task_complete", { last_agent_message: "ok" })].join("\n"))).toBeNull();
    expect(codexFailedTurn("")).toBeNull();
  });
});
