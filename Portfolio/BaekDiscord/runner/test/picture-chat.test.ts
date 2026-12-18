import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Picture } from "../src/picture.js";
import { writeCharter, type Charter } from "../src/charter.js";

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-picchat-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const C: Charter = {
  theme: "동네 가게가 혼자 쓰는 주문 앱",
  fixed: [{ id: "F1", text: "결제는 카드와 계좌이체만", owner: null, where: "server/pay", setAt: null, source: null }],
  stack: [{ name: "react", want: "19", instead: ["vue"] }],
  folders: [],
  not: ["카드번호 저장"],
};

function make(root: string) {
  const alerts: string[] = [];
  const notices: string[] = [];
  const p = new Picture({
    dataDir: tmp(),
    root: (cwd) => cwd ?? root,
    brain: null,
    owner: () => "정모",
    people: () => ["정모", "민수"],
    alias: (_r, w) => w,
    directions: () => [],
    material: () => "",
    debate: () => null,
    send: () => false,
    allowAi: () => false,
    log: () => {},
    alert: (key) => alerts.push(key),
    notice: (_r, t) => notices.push(t),
  });
  return { p, alerts, notices, tools: p.chatTools() };
}

describe("the control AI's tools for the shared picture", () => {
  it("reads the charter, or says there is none and where to make one", async () => {
    const root = tmp();
    const { tools } = make(root);
    expect(await tools.charter_read.run({ root })).toMatch(/기획 기준이 없습니다/);
    writeCharter(root, C, "정모", "");
    expect(await tools.charter_read.run({ root })).toContain("결제는 카드와 계좌이체만");
  });

  it("checks a plan against the charter by its rules when the AI may not be used", async () => {
    const root = tmp();
    const { tools } = make(root);
    expect(await tools.align_check.run({ root, text: "주문 화면" })).toMatch(/없어 점검할 수 없습니다/);
    writeCharter(root, C, "정모", "");
    const out = await tools.align_check.run({ root, text: "주문 화면을 vue로 다시 만들기", files: ["web/order/page.vue"] });
    expect(out.length).toBeGreaterThan(0);
    expect(await tools.align_check.run({ root, text: "" })).toMatch(/text/);
  });

  it("puts a choice to a vote of the project's people, and tells them", async () => {
    const root = tmp();
    const { p, tools, alerts, notices } = make(root);
    const out = await tools.agenda_propose.run({ root, title: "결제 대기열을 둘까?", why: "주문이 몰리면 실패", options: [{ label: "둔다" }, { label: "안 둔다" }], recommended: 0 });
    expect(out).toMatch(/안건을 올렸습니다\(ag-/);
    const id = /\((ag-[0-9a-f]+)\)/.exec(out)![1];
    const a = p.agenda.view(root, id, null);
    expect(a.title).toBe("결제 대기열을 둘까?");
    expect(a.byKind).toBe("ai");
    expect(alerts).toEqual([`agenda:${id}`]);
    expect(notices[0]).toContain("결제 대기열");
    // one option is not a vote
    await expect(Promise.resolve().then(() => tools.agenda_propose.run({ root, title: "하나만", why: "x", options: [{ label: "a" }] }))).rejects.toThrow(/둘 이상/);
  });
});
