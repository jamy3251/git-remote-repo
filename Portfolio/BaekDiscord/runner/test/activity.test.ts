import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ActivityLog, dayOf, dayStart, fromSupervisorEvent } from "../src/activity.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-activity-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const at = (day: string, h: number, m = 0) => dayStart(day) + h * 3_600_000 + m * 60_000;

describe("activity log", () => {
  it("writes one file per local day, masks secrets, and finds records newest first with filters", () => {
    let now = at("2026-12-14", 9);
    const log = new ActivityLog(path.join(scratch, "a"), () => now);
    const shop = path.join(scratch, "shop");
    log.record({ who: "민수", whoKind: "account", kind: "session.start", root: shop, text: "결제 화면 고치기 시작" });
    now = at("2026-12-14", 10);
    log.record({ who: "결제-claude", whoKind: "agent", kind: "claim", root: shop, path: "web/components/cart.tsx", text: "장바구니 파일 선점" });
    now = at("2026-12-15", 1);
    log.record({ who: "민수", whoKind: "account", kind: "session.end", root: path.join(shop, "web"), text: "끝, 토큰 sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789 썼음", result: "fail", refs: { session: "s-1" } });
    log.record({ who: "정모", whoKind: "person", kind: "report.review", root: path.join(scratch, "other"), text: "보고서 동의", result: "ok" });

    expect(log.days()).toEqual(["2026-12-15", "2026-12-14"]);
    expect(fs.existsSync(path.join(scratch, "a", `${dayOf(at("2026-12-14", 9))}.jsonl`))).toBe(true);

    const all = log.query();
    expect(all.map((r) => r.kind)).toEqual(["report.review", "session.end", "claim", "session.start"]);
    expect(all[1].text).not.toContain("ABCDEFGHIJKLMNOP");
    expect(all[1].refs).toEqual({ session: "s-1" });

    expect(log.query({ kind: "session" }).map((r) => r.kind)).toEqual(["session.end", "session.start"]);
    expect(log.query({ kind: "session." }).length).toBe(2);
    expect(log.query({ who: "민수" }).length).toBe(2);
    expect(log.query({ root: shop }).length).toBe(3); // sub-folder counts as the project
    expect(log.query({ q: "장바구니" })[0].path).toBe("web/components/cart.tsx");
    expect(log.query({ from: at("2026-12-15", 0) }).length).toBe(2);
    expect(log.query({ to: at("2026-12-14", 9, 30) }).map((r) => r.kind)).toEqual(["session.start"]);
    expect(log.query({ limit: 1 }).length).toBe(1);
  });

  it("caps long text, survives a torn line, and never throws on a bad folder", () => {
    const dir = path.join(scratch, "b");
    const log = new ActivityLog(dir, () => at("2026-12-14", 12));
    const r = log.record({ who: "x", whoKind: "system", kind: "weird kind!", text: "가".repeat(10_000) });
    expect(r!.text.length).toBeLessThanOrEqual(2000);
    expect(r!.kind).toBe("weirdkind");
    fs.appendFileSync(path.join(dir, "2026-12-14.jsonl"), '{"broken":');
    expect(log.query().length).toBe(1);
    const blocked = path.join(scratch, "file-not-dir");
    fs.writeFileSync(blocked, "x");
    expect(new ActivityLog(blocked).record({ who: "x", whoKind: "system", kind: "k", text: "t" })).toBeNull();
  });

  it("writes the day's journal by project and person, with failures, and a CSV a spreadsheet opens", () => {
    let now = at("2026-12-14", 9);
    const log = new ActivityLog(path.join(scratch, "c"), () => now);
    const shop = path.join(scratch, "shop");
    for (let i = 0; i < 10; i++) {
      now = at("2026-12-14", 9, i);
      log.record({ who: "민수", whoKind: "account", kind: "session.input", root: shop, text: `입력 ${i}` });
    }
    log.record({ who: "결제-claude", whoKind: "agent", kind: "session.end", root: shop, text: "시험 실패로 끝", result: "fail" });
    log.record({ who: "정모", whoKind: "person", kind: "report.create", root: path.join(scratch, "blog"), text: "보고서 \"첫 글\", 쉼표" });
    const j = log.journal("2026-12-14");
    expect(j).toContain("# 2026-12-14 한 일");
    expect(j).toContain("움직임 12개 · 사람과 에이전트 3명 · 실패 1개");
    expect(j.indexOf("## shop")).toBeLessThan(j.indexOf("## blog"));
    expect(j).toContain("### 민수 (계정) · 10개");
    expect(j).toContain("- … 외 2개");
    expect(j).toContain("### 결제-claude (에이전트)");
    expect(j).toMatch(/## 실패\n- \d{2}:\d{2} 결제-claude · session.end: 시험 실패로 끝 \(shop\)/);
    expect(log.journal("2026-12-14", { root: path.join(scratch, "blog") })).not.toContain("민수");
    expect(log.journal("2026-01-01")).toContain("기록이 없습니다.");

    const csv = log.exportCsv({ who: "정모" });
    expect(csv.startsWith("﻿시각,누가")).toBe(true);
    expect(csv).toContain('"보고서 ""첫 글"", 쉼표"');
    expect(csv.trim().split("\r\n")).toHaveLength(2);
  });

  it("mirrors the runner's own log lines, skipping the loop's chatter", () => {
    expect(fromSupervisorEvent({ id: 1, ts: 0, sessionId: null, level: "info", message: "점검", actor: "supervisor" })).toBeNull();
    expect(fromSupervisorEvent({ id: 2, ts: 0, sessionId: null, level: "action", message: "공유 링크 만듦: 결제 인계", actor: "human" })).toMatchObject({ who: "사람", whoKind: "person", kind: "share.create" });
    expect(fromSupervisorEvent({ id: 3, ts: 0, sessionId: "s-9", level: "error", message: "알 수 없는 문제", actor: "system" })).toMatchObject({ kind: "supervisor.error", result: "fail", refs: { session: "s-9", event: "3" } });
    expect(fromSupervisorEvent({ id: 4, ts: 0, sessionId: null, level: "action", message: "합쳐진 브랜치 지움: old (abc1234)", actor: "human" })?.kind).toBe("branch.delete");
  });
});
