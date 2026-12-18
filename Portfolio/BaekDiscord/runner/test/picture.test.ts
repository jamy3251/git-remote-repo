import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgendaBook, parseDraft } from "../src/agenda.js";
import { align, charterBlock, cleanCharter, charterHistory, checkStack, parseCharter, readCharter, renderCharter, splitOf, suggestCharter, suggestMaterial, versionFits, writeCharter, type Charter } from "../src/charter.js";
import { DebateRoom } from "../src/debate.js";
import { SyncBook, compareViews, insightsFrom } from "../src/sync.js";

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-picture-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const says = (text: string | null) => ({ complete: async () => text });

const C: Charter = {
  theme: "동네 가게가 혼자 쓰는 주문 앱",
  fixed: [
    { id: "F1", text: "결제는 카드와 계좌이체만", owner: "민수", where: "server/pay", setAt: "2026-12-01", source: null },
    { id: "F2", text: "로그인 없이 주문", owner: null, where: "web/order", setAt: null, source: null },
  ],
  stack: [
    { name: "node", want: ">=20", instead: [] },
    { name: "react", want: "19", instead: ["vue"] },
  ],
  folders: [{ role: "컴포넌트", path: "web/components" }],
  not: ["카드번호 저장"],
};

describe("charter", () => {
  it("survives a round trip, numbers hand-typed items, and never reuses a removed number", () => {
    expect(parseCharter(renderCharter(C))).toEqual(C);
    expect(parseCharter("## 대주제\n앱\n## 확정 기획\n- 새 항목\n- [F2] 둘\n- [F2] 다른 브랜치의 둘\n").fixed.map((f) => f.id)).toEqual(["F3", "F2", "F4"]);
    const root = tmp();
    writeCharter(root, C, "정모", "");
    expect(() => writeCharter(root, { ...C, fixed: [C.fixed[0]] }, "정모", "")).toThrow(/이유/);
    writeCharter(root, { ...C, fixed: [C.fixed[0], { text: "새 기획" }] }, "정모", "로그인이 필요해짐");
    const c = readCharter(root)!;
    expect(c.fixed.map((f) => f.id)).toEqual(["F1", "F3"]);
    const h = charterHistory(root);
    expect(h[0]).toMatchObject({ by: "정모", why: "로그인이 필요해짐" });
    expect(h[0].what).toContain("F2 뺌");
    expect(charterBlock(c)).toContain("[F1] 결제는 카드와 계좌이체만");
  });

  it("compares versions and finds banned packages", () => {
    expect([versionFits(">=20", "v22.1.0"), versionFits(">=20.5", "v20.4.0"), versionFits("19", "^19.0.1"), versionFits("19", "^18.2.0"), versionFits("아무거나", "1.0")]).toEqual([true, false, true, false, null]);
    const root = tmp();
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: { react: "^18.2.0", vue: "^3" } }));
    const f = checkStack(root, C, () => "v18.0.0").filter((x) => x.level === "bad");
    expect(f.map((x) => x.name).sort()).toEqual(["node", "react", "vue"]);
  });

  it("flags breaks, other people's areas and unjudged work, and ignores items the AI made up", async () => {
    const root = tmp();
    const v = () => "v22.0.0";
    const off = await align(root, C, { text: "포인트 결제 추가" }, says('{"hits":[{"id":"F1","verdict":"breaks","why":"카드·이체만"},{"id":"F99","verdict":"breaks","why":"없는 항목"}],"questions":[]}'), v);
    expect(off.verdict).toBe("off");
    expect(off.hits).toHaveLength(1);
    const ask = await align(root, C, { text: "이체 고침", files: ["server/pay/bank.ts"], by: "정모" }, says('{"hits":[{"id":"F1","verdict":"keeps","why":""}]}'), v);
    expect(ask.verdict).toBe("ask");
    expect(ask.others[0]).toMatchObject({ id: "F1", owner: "민수" });
    expect((await align(root, C, { text: "이체 고침", files: ["server/pay/bank.ts"], by: "민수" }, says('{"hits":[]}'), v)).verdict).toBe("ok");
    expect((await align(root, C, { text: "무엇이든" }, says("모르겠습니다"), v)).verdict).toBe("unknown");
  });

  it("shows who moves each item and spreads empty ones", () => {
    const root = tmp();
    const sh = (...a: string[]) => execFileSync("git", a, { cwd: root, windowsHide: true });
    sh("init", "-q", "-b", "main");
    for (const [who, file] of [["민수", "server/pay/a.ts"], ["정모", "web/order/b.ts"]]) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), who);
      sh("add", "-A");
      sh("-c", `user.name=${who}`, "-c", "user.email=x@example.invalid", "commit", "-q", "-m", "feat");
    }
    const s = splitOf(root, C, ["민수", "정모"]);
    expect(s[0]).toMatchObject({ state: "moving", owner: "민수" });
    expect(s[1]).toMatchObject({ state: "empty", suggest: { who: "정모" } });
  });
});

describe("charter draft", () => {
  it("reads only the README, package info and top folders, hides secrets, and keeps what the AI made", async () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, "README.md"), "# 주문 앱\n동네 가게용. 키 sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789\n");
    fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ name: "order", description: "주문", dependencies: { react: "19" } }));
    fs.writeFileSync(path.join(d, "secret.txt"), "비밀 내용");
    fs.mkdirSync(path.join(d, "web"));
    const m = suggestMaterial(d);
    expect(m).toContain("# README");
    expect(m).toContain("react");
    expect(m).toContain("web");
    expect(m).not.toContain("비밀 내용");
    expect(m).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
    const r = await suggestCharter(d, says('초안입니다 {"theme":"동네 가게 주문 앱","fixed":[{"text":"로그인 없이 주문"},{"text":""}],"stack":[{"name":"react","want":"19","instead":[]}],"folders":[{"role":"화면","path":"web"},{"role":"밖","path":"C:/x"}],"not":[]}'));
    expect(r?.charter.theme).toBe("동네 가게 주문 앱");
    expect(r?.charter.fixed.map((f) => f.id)).toEqual(["F1"]);
    expect(r?.charter.folders).toEqual([{ role: "화면", path: "web" }]);
    expect(r?.from).toEqual(["README", "package.json", "맨 위 폴더"]);
    expect(readCharter(d)).toBeNull();
  });
  it("gives nothing without material, without AI, or without a theme", async () => {
    const d = tmp();
    expect(await suggestCharter(d, says('{"theme":"x"}'))).toBeNull();
    fs.writeFileSync(path.join(d, "README.md"), "앱");
    expect(await suggestCharter(d, null)).toBeNull();
    expect(await suggestCharter(d, says('{"theme":""}'))).toBeNull();
    expect(await suggestCharter(d, says("모르겠습니다"))).toBeNull();
  });
});

describe("agenda", () => {
  const draft = { title: "포인트 결제를 넣을까?", why: "방향이 갈림", options: [{ label: "넣는다", pros: ["재방문"], cons: ["정산 복잡"] }, { label: "안 넣는다" }], recommended: 1, recommendedWhy: "F1을 지킴" };

  it("hides counts until you vote, keeps one vote a person, and closes on the result", () => {
    const root = tmp();
    const b = new AgendaBook();
    const a = b.create(root, { ...draft, voters: ["민수", "정모"], about: "F1" }, "Claude", "ai");
    expect(a.recommended?.option).toBe("B");
    b.vote(root, a.id, "민수", { option: "A" });
    expect(b.view(root, a.id, "정모")).toMatchObject({ votes: null, counts: null, voted: ["민수"], waiting: ["정모"] });
    expect(() => b.vote(root, a.id, "지나가던 사람", { option: "A" })).toThrow(/투표자가 아닙니다/);
    expect(() => b.close(root, a.id, "정모")).toThrow(/아직 투표하지 않은/);
    b.vote(root, a.id, "정모", { option: "B", why: "정산" });
    expect(b.view(root, a.id, "정모").tie).toBe(true);
    expect(() => b.close(root, a.id, "정모")).toThrow(/동률/);
    b.vote(root, a.id, "민수", { option: "B" });
    expect(b.view(root, a.id, "민수").counts).toEqual({ B: 2 });
    expect(b.close(root, a.id, "정모").result).toMatchObject({ option: "B", counts: { B: 2 } });
    expect(() => b.vote(root, a.id, "민수", { option: "A" })).toThrow(/닫힌/);
  });

  it("needs a reason to decide before the votes are in, and refuses an unreadable id", () => {
    const root = tmp();
    const b = new AgendaBook();
    const a = b.create(root, { ...draft, voters: ["민수", "정모"] }, "정모", "person");
    expect(() => b.close(root, a.id, "정모", { pick: "A" })).toThrow(/이유/);
    expect(b.close(root, a.id, "정모", { pick: "A", why: "마감이 오늘" }).result?.why).toBe("마감이 오늘");
    expect(() => b.view(root, "../../x", null)).toThrow(/없습니다/);
  });

  it("takes a draft from the AI only when it has real options", () => {
    expect(parseDraft('앞말 {"title":"t","options":[{"label":"a"},{"label":"b"}],"recommended":7} 뒷말')).toMatchObject({ title: "t", recommended: null });
    expect(parseDraft('{"title":"t","options":[{"label":"a"}]}')).toBeNull();
  });
});

describe("sync", () => {
  it("shows others' answers only after your own and names the gaps", async () => {
    const root = tmp();
    const b = new SyncBook();
    const r = b.start(root, "정모", { questions: ["먼저 할 것?"], people: ["민수", "정모"] });
    b.answer(root, r.id, "민수", ["결제부터"]);
    expect(b.view(root, r.id, "정모").answers).toBeNull();
    b.answer(root, r.id, "정모", ["주문 화면부터"]);
    expect(b.view(root, r.id, "정모").answers).toHaveLength(2);
    const topics = [{ topic: "먼저 할 것?", views: [{ who: "민수", view: "결제부터" }, { who: "정모", view: "주문 화면부터" }] }];
    const ai = await compareViews(says('{"gaps":[{"n":0,"kind":"differs","why":"순서가 다름","item":"F9"}]}'), topics, C);
    expect(ai.gaps[0]).toMatchObject({ kind: "differs", item: null });
    // Without an AI it does not pretend to know.
    expect((await compareViews(null, topics, C)).gaps[0].kind).toBe("unclear");
  });

  it("calls an idea that serves no fixed item new scope", async () => {
    const i = await insightsFrom(says('{"ideas":[{"title":"영수증","fit":"inside","item":"F1"},{"title":"배달","fit":"inside","item":null}]}'), C, "");
    expect(i?.map((x) => x.fit)).toEqual(["inside", "extends"]);
  });
});

describe("a person in a debate", () => {
  it("waits for them, keeps their seat theirs, and lets anyone drop a word the next round reads", async () => {
    const prompts: string[] = [];
    const room = new DebateRoom({ claude: async (p) => (prompts.push(p), "AI 답"), codex: async () => "", local: async () => "" });
    const d = room.start({ topic: "순서", cwd: ".", rounds: 2, participants: [{ kind: "claude" }, { kind: "person", label: "민수" }, { kind: "person" }] });
    expect(d.participants).toHaveLength(2);
    expect(d.moderator).toBe("claude-1");
    await expect.poll(() => room.get(d.id)!.state).toBe("waiting-web");
    expect(() => room.post(d.id, "민수", "AI가 대신", null, null)).toThrow(/본인만/);
    expect(() => room.post(d.id, null, "AI가 대신", null, null)).toThrow(/자리가 없습니다/);
    room.say(d.id, "정모", "마감은 금요일");
    room.post(d.id, null, "결제부터", null, "민수");
    await expect.poll(() => room.get(d.id)!.round).toBe(2);
    await expect.poll(() => prompts.length).toBe(2);
    expect(prompts[1]).toContain("마감은 금요일");
    expect(prompts[1]).toContain("결제부터");
    room.post(d.id, null, "그대로", null, "민수");
    await expect.poll(() => room.get(d.id)!.state).toBe("done");
  });
});

describe("charter numbers", () => {
  it("keeps the number when the same sentence comes back without one", () => {
    const base = { theme: "t", stack: [], folders: [], not: [] };
    const a = cleanCharter({ ...base, fixed: [{ text: "하나" }, { text: "둘" }] }, null);
    const b = cleanCharter({ ...base, fixed: [{ text: "둘" }, { text: "셋" }, { text: "둘" }] }, a);
    expect(b.fixed.map((f) => f.id)).toEqual(["F2", "F3", "F4"]);
  });
});
