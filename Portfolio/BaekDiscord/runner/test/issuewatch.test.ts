import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { IssueWatcher } from "../src/issuewatch.js";
import type { IssueItem } from "../src/protocol.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-iw-"));
const issue = (number: number, labels: string[]): IssueItem => ({ number, title: `이슈 ${number}`, body: "본문", url: `https://github.com/x/y/issues/${number}`, labels });

describe("issue watch", () => {
  it("lets labelled issues wait for a yes, starts only on approval, and never asks twice", async () => {
    const started: string[] = [];
    const notes: string[] = [];
    let open = [issue(1, ["devhub"]), issue(2, ["bug"])];
    const file = path.join(dir, "iw.json");
    const w = new IssueWatcher({
      file,
      list: async () => open,
      prompt: (i) => `이슈 #${i.number} 처리`,
      start: (_w, item) => {
        started.push(item.prompt);
        return "s1";
      },
      notify: (t) => notes.push(t),
    });
    const watch = w.add("/repo");
    expect(watch).toMatchObject({ label: "devhub", preset: "claude-print" });
    expect(() => w.add("/repo")).toThrow(/이미/);
    expect(await w.scan()).toBe(1);
    expect(started).toEqual([]);
    expect(notes[0]).toContain("#1");
    const [item] = w.state().items;
    expect(item).toMatchObject({ number: 1, status: "waiting" });
    // a second look does not raise it again
    open = [...open, issue(3, ["devhub", "ui"])];
    expect(await w.scan()).toBe(1);
    expect(w.approve(item.key)).toMatchObject({ status: "started", sessionId: "s1" });
    expect(started).toEqual(["이슈 #1 처리"]);
    expect(() => w.approve(item.key)).toThrow(/이미/);
    const third = w.state().items.find((i) => i.number === 3)!;
    w.dismiss(third.key);
    // remembered after a restart
    const again = new IssueWatcher({ file, list: async () => open, prompt: () => "", start: () => "x" });
    expect(await again.scan()).toBe(0);
    expect(again.state().items.map((i) => [i.number, i.status])).toEqual([
      [3, "dismissed"],
      [1, "started"],
    ]);
  });

  it("keeps an error per watch instead of failing the scan", async () => {
    const w = new IssueWatcher({ file: null, list: async () => Promise.reject(new Error("gh CLI가 없습니다")), prompt: () => "", start: () => "" });
    w.add("/repo", "auto", "codex-write");
    expect(await w.scan()).toBe(0);
    expect(w.state().watches[0]).toMatchObject({ label: "auto", preset: "codex-write", error: "gh CLI가 없습니다" });
  });
});
