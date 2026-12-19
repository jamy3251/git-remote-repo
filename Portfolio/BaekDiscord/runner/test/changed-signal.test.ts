import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AlertBook } from "../src/alerts.js";
import { RoomBook } from "../src/room.js";

/** Open dashboards badge their icon on these signals, so they must come at once and for every change. */
describe("change signals", () => {
  let dir: string;
  beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-signal-"))));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("tells about an alert before the messengers answer, and again when it is seen", async () => {
    let answer: () => void = () => {};
    const book = new AlertBook({ file: path.join(dir, "a.json"), send: () => new Promise((r) => (answer = () => r([]))), channels: () => 1, noTimers: true });
    const seen: number[] = [];
    book.onChange = () => seen.push(book.open().length);
    const raised = book.raise("k", "high", "살펴 주세요");
    expect(seen).toEqual([1]);
    answer();
    const a = await raised;
    book.ack(a.id, "나");
    expect(seen.at(-1)).toBe(0);
  });

  it("tells about every word in a room", () => {
    const room = new RoomBook(dir);
    const said: string[] = [];
    room.onSay = (m) => said.push(`${m.who}: ${m.text}`);
    room.say(dir, "민수", "person", "왔어");
    expect(said).toEqual(["민수: 왔어"]);
  });
});
