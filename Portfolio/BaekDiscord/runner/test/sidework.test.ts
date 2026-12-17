import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_SIDEWORK, SideworkDesk, findJobs, gate, sideworkRoutes, type SideSources, type SideworkDeps } from "../src/sidework.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-sidework-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const usage = (week: number | null, win: number | null, projectedPercent: number | null = null) => ({ week: { percent: week, projectedPercent }, window: { percent: win } });
const on = { ...DEFAULT_SIDEWORK, on: true };
const free = { usage: usage(20, 10), frozen: false, busy: false, hasLocal: false };

describe("gate", () => {
  it("runs on spare tokens only when it knows there are some", () => {
    expect(gate(DEFAULT_SIDEWORK, free).ok).toBe(false);
    expect(gate(on, free)).toMatchObject({ ok: true, engine: "cloud" });
    for (const u of [null, usage(null, null), usage(20, null), usage(60, 10), usage(20, 50), usage(40, 10, 130)]) {
      expect(gate(on, { ...free, usage: u }).ok).toBe(false);
      expect(gate(on, { ...free, usage: u, hasLocal: true })).toMatchObject({ ok: true, engine: "local" });
    }
    expect(gate(on, { ...free, busy: true }).ok).toBe(false);
    expect(gate(on, { ...free, doneToday: 3 }).ok).toBe(false);
    expect(gate({ ...on, localOnly: true }, free).ok).toBe(false);
  });
  it("lets a person start one, but not past a freeze or the limits", () => {
    expect(gate(DEFAULT_SIDEWORK, { ...free, busy: true, manual: true }).ok).toBe(true);
    expect(gate(on, { ...free, frozen: true, manual: true }).ok).toBe(false);
    expect(gate(on, { ...free, usage: null, manual: true }).ok).toBe(false);
  });
});

const sources: SideSources = {
  undocumented: [
    { folder: "web/app", commits: 2 },
    { folder: "server", commits: 9 },
  ],
  questions: [
    { ref: "m-1", text: "환불은 누가?" },
    { ref: "m-2", text: "환불은 누가?" },
  ],
  agenda: [
    { id: "a1", title: "DB", options: ["x", "y"], evidence: 0 },
    { id: "a2", title: "충분", options: [], evidence: 2 },
  ],
};

it("finds jobs from gaps, waiting people first, each gap once", () => {
  expect(findJobs(sources).map((j) => j.title)).toEqual(["안건 근거 모으기: DB", "남은 질문: 환불은 누가?", "설명 초안: server", "설명 초안: web/app"]);
});

describe("desk", () => {
  const secret = `sk-ant-api03-${"a".repeat(40)}`;
  const make = (name: string, over: Partial<SideworkDeps> = {}) =>
    new SideworkDesk({ dataDir: path.join(scratch, name), ask: async () => `결론: 된다 ${secret}`, usage: () => usage(10, 10), frozen: () => false, busy: () => false, hasLocal: () => false, roots: () => [scratch], sources: () => sources, ...over });

  it("does one job per tick, keeps a redacted note, and stops at the daily cap", async () => {
    const d = make("a");
    expect((await d.tick()).ok).toBe(false);
    d.setSettings({ on: true, dailyMax: 2, weekMaxPct: 9999 });
    expect(d.settings.weekMaxPct).toBe(95);
    for (let i = 0; i < 4; i++) {
      await d.tick();
      await d.idle();
    }
    const done = d.list().filter((j) => j.state === "done");
    expect(done).toHaveLength(2);
    expect(d.note(done[0].id)).toContain("결론");
    expect(d.note(done[0].id)).not.toContain(secret);
    // Done is done: looking again does not repeat it.
    await d.refresh(scratch);
    expect(d.list().filter((j) => j.kind === "agenda")).toHaveLength(1);
  });

  it("drops a gap for good, removes closed gaps and keeps a person's job", async () => {
    let now: SideSources = sources;
    const d = make("b", { sources: () => now });
    await d.refresh(scratch);
    d.drop(d.list().find((j) => j.kind === "agenda")!.id);
    const mine = d.add(scratch, "성능 조사", "정모");
    expect(d.add(scratch, "성능 조사", "민수").id).toBe(mine.id);
    now = { agenda: sources.agenda };
    await d.refresh(scratch);
    expect(
      d
        .list()
        .filter((j) => j.state === "queued")
        .map((j) => j.id),
    ).toEqual([mine.id]);
  });

  it("records a failure and closes jobs a restart cut off", async () => {
    const d = make("c", { ask: () => Promise.reject(new Error("시간 초과")) });
    const j = d.add(scratch, "x", "정모");
    d.run(j.id);
    expect(() => d.drop(j.id)).toThrow(/하는 중/);
    await d.idle();
    expect(d.get(j.id)).toMatchObject({ state: "failed", error: "시간 초과" });
    const hung = make("d", { ask: () => new Promise(() => undefined) });
    const h = hung.add(scratch, "y", "정모");
    hung.run(h.id);
    expect(make("d").get(h.id).state).toBe("failed");
  });

  it("answers its routes", async () => {
    const deps = { desk: make("e"), root: () => scratch };
    const call = (m: string, r: string, b: unknown = {}) => sideworkRoutes(deps, m, r, new URL(r, "http://x"), async () => b, "정모");
    const added = (await call("POST", "/sidework/jobs", { text: "z" }))!.body as { jobs: Array<{ id: string; by: string }> };
    expect(added.jobs[0].by).toBe("정모");
    expect((await call("POST", `/sidework/jobs/${added.jobs[0].id}/run`))!.status).toBe(202);
    await deps.desk.idle();
    expect((await call("GET", `/sidework/jobs/${added.jobs[0].id}`))!.body).toMatchObject({ job: { state: "done" } });
    expect(await call("GET", "/sideworks")).toBeNull();
  });
});
