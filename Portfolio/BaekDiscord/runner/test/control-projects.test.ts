import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Control } from "../src/control.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function control(dataDir: string, cwds: string[]) {
  return new Control({
    dataDir,
    brain: null as never,
    sessions: () => cwds.map((cwd, i) => ({ id: `s${i}`, cwd }) as never),
    killSession: () => undefined,
    setPolicy: () => undefined,
    queued: () => 0,
    worklog: () => [],
    events: () => [],
    log: () => undefined,
    notify: async () => undefined,
    resolveCwd: (c) => c,
    authorOf: () => "me",
  });
}

describe("projects inside one workspace repository", () => {
  it("lists the project folder of each working folder, not the repo root or a folder above a gap", () => {
    const ws = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "devhub-ws-")));
    dirs.push(ws);
    execFileSync("git", ["init", "-q"], { cwd: ws });
    const app = path.join(ws, "Portfolio", "Shop");
    fs.mkdirSync(path.join(app, "web", "src"), { recursive: true });
    fs.writeFileSync(path.join(app, "package.json"), "{}");
    fs.writeFileSync(path.join(app, "web", "package.json"), "{}");
    fs.writeFileSync(path.join(ws, "README.md"), "모음");
    const loose = path.join(ws, "notes");
    fs.mkdirSync(loose);
    const data = path.join(ws, ".data");
    fs.mkdirSync(data);
    const c = control(data, [path.join(app, "web", "src"), loose, ws]);
    expect(c.knownProjects()).toEqual([app]);
  });
});
