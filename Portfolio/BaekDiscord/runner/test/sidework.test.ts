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
    expect(gate(on, { ...free, usage: usage(60, 10), manual: true }).ok).toBe(false);
    expect(gate(on, { ...free, usage: usage(20, 50), manual: true }).ok).toBe(false);
  });
  it("runs a person's start on the usual tokens when the limits were never written down", () => {
    expect(gate(on, { ...free, usage: null, manual: true })).toMatchObject({ ok: true, engine: "cloud" });
    expect(gate(on, { ...free, usage: null, manual: true }).why).toContain("평소 사용량");
    expect(gate(on, { ...free, usage: null, manual: true, hasLocal: true })).toMatchObject({ ok: true, engine: "local" });
    expect(gate(on, { ...free, usage: null }).ok).toBe(false);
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

describe("a person's orders for spare tokens", () => {
  const day = 86_400_000;
  it("uses tokens about to reset unused: twice the daily number", () => {
    const now = Date.parse("2026-12-17T00:00:00Z");
    const soon = { week: { percent: 20, projectedPercent: null, resetsAt: now + 10 * 3_600_000 }, window: { percent: 10 } };
    expect(gate(on, { ...free, usage: soon, doneToday: 3, now })).toMatchObject({ ok: true, why: expect.stringContaining("두 배") });
    expect(gate(on, { ...free, usage: soon, doneToday: 6, now }).ok).toBe(false);
    expect(gate({ ...on, useExpiring: false }, { ...free, usage: soon, doneToday: 3, now }).ok).toBe(false);
    expect(gate(on, { ...free, usage: { ...soon, week: { ...soon.week, resetsAt: now + 3 * day } }, doneToday: 3, now }).ok).toBe(false);
  });

  it("brings a standing order back, gives every job the direction, picks the model, and hands writing to a worktree session", async () => {
    let t = Date.parse("2026-12-17T00:00:00Z");
    const asked: Array<{ prompt: string; model: string | null | undefined }> = [];
    const wrote: string[] = [];
    const d = new SideworkDesk({
      dataDir: path.join(scratch, "orders"),
      ask: async (_e, prompt, _cwd, model) => (asked.push({ prompt, model }), "결론: 확인함"),
      pickModel: (text) => (/보안/.test(text) ? "opus" : "haiku"),
      write: (prompt) => (wrote.push(prompt), "s-77"),
      usage: () => usage(10, 10),
      frozen: () => false,
      busy: () => false,
      hasLocal: () => false,
      roots: () => [scratch],
      sources: () => ({}),
      now: () => t,
    });
    d.setSettings({ guide: "보안 쪽 위주로, 시험 없는 곳부터" });
    const daily = d.add(scratch, "의존성 보안 공지 확인", "정모", { repeat: "daily" });
    expect(daily.repeat).toBe("daily");
    d.run(daily.id);
    await d.idle();
    expect(asked[0].prompt).toContain("보안 쪽 위주로, 시험 없는 곳부터");
    expect(asked[0].model).toBe("opus");
    expect(d.get(daily.id).model).toBe("opus");
    // the next day it is back; within the day it is not
    t += 3_600_000;
    await d.refresh(scratch);
    expect(d.list(scratch).filter((j) => j.state === "queued")).toHaveLength(0);
    t += day;
    await d.refresh(scratch);
    const again = d.list(scratch).filter((j) => j.state === "queued");
    expect(again.map((j) => [j.title, j.repeat])).toEqual([["의존성 보안 공지 확인", "daily"]]);
    // dropping it stops it for good
    d.drop(again[0].id);
    t += 2 * day;
    await d.refresh(scratch);
    expect(d.list(scratch).filter((j) => j.state === "queued")).toHaveLength(0);

    const w = d.add(scratch, "README 오타 고치기", "정모", { write: true });
    d.run(w.id);
    await d.idle();
    expect(d.get(w.id)).toMatchObject({ state: "done", session: "s-77", model: "haiku" });
    expect(wrote[0]).toContain("따로 떼어 낸 작업 폴더(worktree)");
    expect(d.note(w.id)).toContain("s-77");
    // without a way to start sessions, writing is refused rather than done read-only
    const plain = new SideworkDesk({ dataDir: path.join(scratch, "plain"), ask: async () => "x", usage: () => usage(10, 10), frozen: () => false, busy: () => false, hasLocal: () => false, roots: () => [], sources: () => ({}) });
    expect(() => plain.add(scratch, "고쳐", "정모", { write: true })).toThrow(/시작할 수 없습니다/);
  });
});

describe("side work on this PC's model", () => {
  it("hands over only the files the job names, inside the project, and says so when there are none", async () => {
    const { localMaterial } = await import("../src/sidework.js");
    const fsm = await import("node:fs");
    const osm = await import("node:os");
    const pathm = await import("node:path");
    const root = fsm.mkdtempSync(pathm.join(osm.tmpdir(), "devhub-side-"));
    try {
      fsm.mkdirSync(pathm.join(root, "src"));
      fsm.writeFileSync(pathm.join(root, "src", "a.ts"), "export const a = 1; // sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789");
      fsm.writeFileSync(pathm.join(pathm.dirname(root), "outside.ts"), "secret");
      const r = localMaterial(root, "src/a.ts와 ../outside.ts, 없는 src/b.ts를 봐 줘");
      expect(r.read).toEqual(["src/a.ts"]);
      expect(r.block).toContain("export const a = 1");
      expect(r.block).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
      expect(r.block).not.toContain("secret");
      expect(localMaterial(root, "테스트가 부족한 곳을 찾아 줘").block).toContain("파일을 보지 못해 확인 못함");
    } finally {
      fsm.rmSync(root, { recursive: true, force: true });
      fsm.rmSync(pathm.join(pathm.dirname(root), "outside.ts"), { force: true });
    }
  });
});
