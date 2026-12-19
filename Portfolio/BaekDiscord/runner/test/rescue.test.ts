import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CrashGuard, STORM_COUNT } from "../src/crashguard.js";
import { BACKUP_DAYS, backupData, rescueData } from "../src/store/rescue.js";

const DAY = 86_400_000;
let dir: string;
const write = (f: string, s: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
  fs.writeFileSync(path.join(dir, f), s);
};
const read = (f: string) => fs.readFileSync(path.join(dir, f), "utf8");
beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-rescue-"))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("broken records", () => {
  it("come back from the newest good backup, and the broken file is kept", () => {
    const t = Date.now();
    write("alerts.json", '[{"id":1}]');
    write("rooms/a.json", '{"seq":1}');
    backupData(dir, t - 2 * DAY);
    write("alerts.json", '[{"id":2}]');
    backupData(dir, t - DAY);
    write("alerts.json", ""); // a power cut leaves 0 bytes
    write("rooms/a.json", '{"seq":');
    const r = rescueData(dir, t).sort((a, b) => a.file.localeCompare(b.file));
    expect(r.map((x) => x.file)).toEqual(["alerts.json", "rooms/a.json"]);
    expect(read("alerts.json")).toBe('[{"id":2}]');
    expect(read("rooms/a.json")).toBe('{"seq":1}');
    expect(read(r[1].kept)).toBe('{"seq":');
    expect(rescueData(dir, t)).toEqual([]);
  });

  it("without a backup are set aside, never overwritten", () => {
    write("accounts.json", '[{"name":"민수"},');
    const [r] = rescueData(dir);
    expect(r.from).toBeNull();
    expect(fs.existsSync(path.join(dir, "accounts.json"))).toBe(false);
    expect(read(r.kept)).toContain("민수");
  });

  it("never replace a good backup, and a week is kept", () => {
    const t = Date.now();
    write("a.json", "1");
    for (let i = BACKUP_DAYS + 3; i >= 1; i--) backupData(dir, t - i * DAY);
    write("a.json", "{");
    backupData(dir, t - DAY);
    expect(fs.readdirSync(path.join(dir, "backup"))).toHaveLength(BACKUP_DAYS);
    rescueData(dir, t);
    expect(read("a.json")).toBe("1");
  });
});

describe("crash guard", () => {
  it("records, tells once, hides secrets, and gives up only in a storm", () => {
    let now = 1_000_000;
    const told: string[] = [];
    let died = 0;
    const g = new CrashGuard({ file: path.join(dir, "crash.log"), tell: (m) => told.push(m), die: () => died++, now: () => now });
    for (let i = 0; i < 30; i++) {
      g.caught("unhandledRejection", new Error("토큰 sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123 실패"));
      now += 10_000; // spread out: goes on
    }
    expect(died).toBe(0);
    expect(told).toHaveLength(1);
    expect(read("crash.log") + told[0]).not.toContain("sk-ant-api03-ABCDEFGHIJ");
    now += 120_000;
    for (let i = 0; i < STORM_COUNT; i++) g.caught("uncaughtException", "x");
    expect(died).toBe(1);
  });
});
