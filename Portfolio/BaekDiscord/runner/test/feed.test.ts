import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { feed } from "../src/feed.js";

describe("feed", () => {
  it("survives a program that exits without reading its input", async () => {
    const child = spawn(process.execPath, ["-e", "process.exit(3)"], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
    const errors: string[] = [];
    child.stdin.prependListener("error", (e) => errors.push(e.message));
    const closed = new Promise<number | null>((r) => child.on("close", r));
    feed(child.stdin, "x".repeat(8_000_000));
    expect(await closed).toBe(3);
    // the pipe really broke, and feed was listening
    expect(errors.length).toBeGreaterThan(0);
    expect(child.stdin.listenerCount("error")).toBeGreaterThan(1);
  });

  it("delivers the input to one that reads it", async () => {
    const child = spawn(process.execPath, ["-e", "let n=0;process.stdin.on('data',d=>n+=d.length).on('end',()=>process.exit(n===5?0:1))"], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
    feed(child.stdin, "hello");
    expect(await new Promise((r) => child.on("close", r))).toBe(0);
  });
});
