import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Handoff, WorkLogEntry } from "../src/protocol.js";
import {
  BEGIN,
  END,
  buildHandoff,
  contextBlock,
  extractHandoff,
  findHandoffRoot,
  foldersTouch,
  initHandoffs,
  listHandoffs,
  parseHandoff,
  conversationContext,
  ownRecord,
  recordName,
  relevantHandoffs,
  renderHandoff,
  resolveOpen,
  stripHandoffBlock,
  wrapPrompt,
  writeHandoff,
  parseRecipients,
  addressedTo,
} from "../src/handoff.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-handoff-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const DAY = 24 * 60 * 60_000;
const NOW = Date.parse("2026-11-28T03:00:00Z");

function handoff(over: Partial<Handoff> = {}): Handoff {
  return {
    id: "20261128-0300-kim-abcd1234",
    title: "환불 금액 계산 수정",
    author: "kim",
    at: NOW,
    folder: "api",
    branch: "main",
    agent: "claude-print",
    source: "agent",
    files: ["api/refund.ts"],
    done: ["부분 환불 금액을 정수로 계산하게 바꿈"],
    decisions: ["반올림은 내림으로 통일. 결제사 정산과 맞추기 위해서"],
    failed: ["Decimal 라이브러리 도입은 번들 크기 때문에 버림"],
    next: ["쿠폰이 섞인 환불은 아직 안 다룸"],
    cautions: ["refund.test.ts의 고정 날짜를 바꾸면 3건이 깨짐"],
    closed: [],
    ...over,
  };
}

function entry(over: Partial<WorkLogEntry> = {}): WorkLogEntry {
  return {
    id: "abcd1234",
    name: "claude-print-abcd1234",
    preset: "claude-print",
    cwd: path.join(scratch, "proj", "api"),
    goal: "환불 버그 고치기",
    prompt: "환불 버그 고쳐줘\n자세히",
    startedAt: NOW - 60_000,
    endedAt: NOW,
    status: "exited",
    exitCode: 0,
    bytes: 10,
    tail: [],
    git: { branch: "main", insertions: 3, deletions: 1, files: ["api/refund.ts"] },
    summary: "정상 종료 · 변경 +3 -1",
    summarySource: "heuristic",
    ...over,
  };
}

describe("where records live", () => {
  it("finds the nearest opted-in folder at or above the session folder, never above the root", () => {
    const root = path.join(scratch, "find");
    const proj = path.join(root, "proj");
    const deep = path.join(proj, "api", "src");
    fs.mkdirSync(deep, { recursive: true });
    expect(findHandoffRoot(deep, root)).toBeNull();
    initHandoffs(proj);
    expect(findHandoffRoot(deep, root)).toBe(proj);
    expect(findHandoffRoot(proj, root)).toBe(proj);
    // A sibling project that did not opt in gets nothing.
    fs.mkdirSync(path.join(root, "other"));
    expect(findHandoffRoot(path.join(root, "other"), root)).toBeNull();
    // Opted in above the allowed root: not used.
    expect(findHandoffRoot(deep, path.join(proj, "api"))).toBeNull();
  });

  it("init writes a README once and keeps an edited one", () => {
    const proj = path.join(scratch, "init");
    fs.mkdirSync(proj);
    initHandoffs(proj);
    const readme = path.join(proj, ".devhub", "README.md");
    expect(fs.readFileSync(readme, "utf8")).toContain("인계 기록");
    fs.writeFileSync(readme, "우리 팀 규칙", "utf8");
    initHandoffs(proj);
    expect(fs.readFileSync(readme, "utf8")).toBe("우리 팀 규칙");
    // The README is not a record.
    expect(listHandoffs(proj)).toEqual([]);
  });
});

describe("the record the AI prints", () => {
  const block = [
    "작업을 마쳤습니다.",
    BEGIN,
    "제목: 환불 금액 계산 수정",
    "한 일:",
    "- 부분 환불 금액을 정수로 계산",
    "  테스트 12건 통과",
    "결정과 이유:",
    "- 내림으로 통일 (정산과 맞춤)",
    "실패한 시도:",
    "- 없음",
    "남은 일:",
    "1. 쿠폰 환불",
    "주의:",
    "* 고정 날짜를 바꾸지 말 것",
    END,
  ];

  it("is read into sections, joining wrapped lines and dropping empty answers", () => {
    expect(extractHandoff(block.join("\r\n"))).toEqual({
      title: "환불 금액 계산 수정",
      done: ["부분 환불 금액을 정수로 계산 테스트 12건 통과"],
      decisions: ["내림으로 통일 (정산과 맞춤)"],
      failed: [],
      next: ["쿠폰 환불"],
      cautions: ["고정 날짜를 바꾸지 말 것"],
      closed: [],
    });
  });

  it("accepts markdown headings and takes the last block", () => {
    const text = [BEGIN, "한 일:", "- 처음 것", END, "다시 정리합니다", BEGIN, "**제목: 둘째**", "## 한 일", "- 나중 것", END].join("\n");
    expect(extractHandoff(text)).toMatchObject({ title: "둘째", done: ["나중 것"] });
  });

  it("is null without a block, with an unclosed one, or with nothing in it", () => {
    expect(extractHandoff("그냥 답")).toBeNull();
    expect(extractHandoff([BEGIN, "한 일:", "- 잘림"].join("\n"))).toBeNull();
    expect(extractHandoff([BEGIN, "한 일:", "- 없음", END].join("\n"))).toBeNull();
  });

  it("masks secrets", () => {
    const out = extractHandoff([BEGIN, "주의:", "- 키는 sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 입니다", END].join("\n"));
    expect(out?.cautions[0]).not.toContain("abcdefghijklmnopqrstuvwxyz");
  });

  it("is removed from the lines shown elsewhere, but a cut-off block hides nothing", () => {
    expect(stripHandoffBlock(block)).toEqual(["작업을 마쳤습니다."]);
    expect(stripHandoffBlock(["답", BEGIN, "한 일:", "- 잘림"])).toEqual(["답", "한 일:", "- 잘림"]);
  });
});

describe("record files", () => {
  it("round-trip through markdown", () => {
    const h = handoff();
    expect(parseHandoff(h.id, renderHandoff(h), 0)).toEqual(h);
  });

  it("a hand-written file with no front matter still reads", () => {
    const h = parseHandoff("note", "## 남은 일\n- 배포 스크립트 확인\n", 123);
    expect(h).toMatchObject({ id: "note", title: "note", author: "알 수 없음", at: 123, folder: "", source: "auto", next: ["배포 스크립트 확인"] });
  });

  it("are listed newest first", () => {
    const proj = path.join(scratch, "list");
    fs.mkdirSync(proj);
    writeHandoff(proj, handoff({ id: "old", at: NOW - 3 * DAY }));
    writeHandoff(proj, handoff({ id: "new", at: NOW }));
    expect(listHandoffs(proj).map((h) => h.id)).toEqual(["new", "old"]);
  });
});

describe("building a record from a finished session", () => {
  const opts = { root: path.join(scratch, "proj"), author: "Kim Dev" };

  it("uses what the AI wrote, signed and placed by the runner", () => {
    const body = { title: "환불 수정", done: ["고침"], decisions: [], failed: [], next: [], cautions: [], closed: [] };
    expect(buildHandoff(entry(), body, opts)).toMatchObject({
      id: "20261128-0300-kim-dev-abcd1234",
      title: "환불 수정",
      author: "Kim Dev",
      folder: "api",
      branch: "main",
      source: "agent",
      files: ["api/refund.ts"],
      done: ["고침"],
    });
  });

  it("without a record from the AI, keeps only what the runner saw, titled by the goal", () => {
    expect(buildHandoff(entry(), null, opts)).toMatchObject({ title: "환불 버그 고치기", source: "auto", done: ["정상 종료 · 변경 +3 -1"], decisions: [] });
    expect(buildHandoff(entry({ name: "결제 정리" }), null, opts)?.title).toBe("결제 정리");
  });

  it("writes nothing when the AI left no record and no file changed", () => {
    expect(buildHandoff(entry({ git: null }), null, opts)).toBeNull();
    expect(buildHandoff(entry({ git: { branch: "main", insertions: 0, deletions: 0, files: [] } }), null, opts)).toBeNull();
  });
});

describe("what the next session reads", () => {
  it("folders touch when one contains the other", () => {
    expect(foldersTouch("api", "api")).toBe(true);
    expect(foldersTouch("api", "api/src")).toBe(true);
    expect(foldersTouch("", "web")).toBe(true);
    expect(foldersTouch("api", "web")).toBe(false);
    expect(foldersTouch("api", "api2")).toBe(false);
  });

  it("picks recent records from the same part of the project", () => {
    const all = [
      handoff({ id: "a", folder: "api" }),
      handoff({ id: "b", folder: "web" }),
      handoff({ id: "c", folder: "" }),
      handoff({ id: "d", folder: "api/src", at: NOW - 61 * DAY }),
    ];
    expect(relevantHandoffs(all, "api", NOW).map((h) => h.id)).toEqual(["a", "c"]);
    expect(relevantHandoffs(all, "api", NOW, 1).map((h) => h.id)).toEqual(["a"]);
  });

  it("puts the records before the instruction and asks for a new one after it", () => {
    const text = wrapPrompt("쿠폰 환불도 처리해줘", [handoff()]);
    const at = (s: string) => text.indexOf(s);
    expect(at("2026-11-28 kim · 환불 금액 계산 수정 (api)")).toBeGreaterThan(-1);
    expect(at("실패한 시도: Decimal 라이브러리")).toBeGreaterThan(-1);
    expect(at("[지시]")).toBeLessThan(at("쿠폰 환불도 처리해줘"));
    expect(at("쿠폰 환불도 처리해줘")).toBeLessThan(at(BEGIN));
    expect(text.trimEnd().endsWith(END)).toBe(true);
  });

  it("with no earlier record, only asks for one", () => {
    const text = wrapPrompt("처음 작업", []);
    expect(text.startsWith("처음 작업")).toBe(true);
    expect(text).toContain(BEGIN);
    expect(text).not.toContain("[지시]");
  });

  it("drops the oldest records when the text gets too long, but always keeps the newest", () => {
    const long = "가".repeat(300);
    const block = contextBlock([handoff({ title: "첫째", done: [long] }), handoff({ title: "둘째", done: [long] }), handoff({ title: "셋째", done: [long] })], 1000);
    expect(block).toContain("첫째");
    expect(block).toContain("둘째");
    expect(block).not.toContain("셋째");
    expect(contextBlock([handoff({ title: "혼자", done: [long] })], 50)).toContain("혼자");
    expect(contextBlock([])).toBe("");
  });
});

describe("open work across records", () => {
  it("drops an item once a later record says it is finished, comparing wording loosely", () => {
    const all = [
      handoff({ id: "new", at: NOW, next: ["문서 갱신"], closed: ["쿠폰이 섞인 환불은 아직 안 다룸.", "없던 항목"] }),
      handoff({ id: "old", at: NOW - DAY, next: ["쿠폰이 섞인 `환불`은 아직 안 다룸", "커밋"] }),
    ];
    const open = resolveOpen(all);
    expect(open.map((h) => h.id)).toEqual(["new", "old"]);
    expect(open[0].next).toEqual(["문서 갱신"]);
    expect(open[1].next).toEqual(["커밋"]);
  });

  it("an earlier record cannot close a later one's item", () => {
    const all = [handoff({ id: "new", at: NOW, next: ["커밋"] }), handoff({ id: "old", at: NOW - DAY, next: [], closed: ["커밋"] })];
    expect(resolveOpen(all)[0].next).toEqual(["커밋"]);
  });

  it("the finished list is stored but not shown to the next session", () => {
    const h = handoff({ closed: ["쿠폰 환불"] });
    expect(parseHandoff(h.id, renderHandoff(h), 0).closed).toEqual(["쿠폰 환불"]);
    expect(contextBlock([h])).not.toContain("끝낸 남은 일");
    expect(wrapPrompt("x", [])).toContain("끝낸 남은 일:");
  });
});

describe("a conversation", () => {
  it("gets the earlier records and the exact file to write its own into", () => {
    const text = conversationContext([handoff()], { file: "D:/p/.devhub/handoffs/20261128-0300-kim-s1.md", author: "kim", folder: "api", branch: "main", agent: "claude" });
    expect(text).toContain("환불 금액 계산 수정");
    expect(text).toContain("파일: D:/p/.devhub/handoffs/20261128-0300-kim-s1.md");
    expect(text).toContain("author: kim");
    expect(text).toContain("folder: api");
    expect(text).toContain("## 끝낸 남은 일");
    expect(conversationContext([], { file: "f.md", author: "kim", folder: "", branch: null, agent: "claude" })).toContain("folder: .");
  });

  it("a record it wrote under its session id is found, so the runner adds no second one", () => {
    const proj = path.join(scratch, "own");
    fs.mkdirSync(proj);
    initHandoffs(proj);
    expect(ownRecord(proj, "s1")).toBeNull();
    const name = recordName(NOW, "Kim Dev", "s1");
    expect(name).toBe("20261128-0300-kim-dev-s1");
    writeHandoff(proj, handoff({ id: name }));
    expect(ownRecord(proj, "s1")).toBe(`${name}.md`);
    expect(ownRecord(proj, "s2")).toBeNull();
  });
});

describe("handing a record to someone", () => {
  it("reads the recipient line, keeps it through the file, and puts their records first", () => {
    const out = [BEGIN, "제목: 결제 재시도", "받는 사람: 민지, 준호", "한 일:", "- 재시도 넣음", "남은 일:", "- 시험 보강", END].join("\n");
    const body = extractHandoff(out)!;
    expect(body.to).toEqual(["민지", "준호"]);
    expect(extractHandoff([BEGIN, "제목: x", "받는 사람: 없음", "한 일:", "- y", END].join("\n"))!.to).toBeUndefined();
    expect(parseRecipients("@민지 및 준호")).toEqual(["민지", "준호"]);
    const h = handoff({ folder: "web", to: ["Min Ji"] });
    const back = parseHandoff(h.id, renderHandoff(h), 0);
    expect(back.to).toEqual(["Min Ji"]);
    expect(addressedTo(back, "minji")).toBe(true);
    // a record for someone else's folder still reaches them first
    const other = handoff({ id: "b", folder: "api", title: "다른 일" });
    const picked = relevantHandoffs([other, back], "api", NOW, 5, "Min Ji");
    expect(picked.map((x) => x.title)).toEqual([back.title, "다른 일"]);
    expect(relevantHandoffs([other, back], "api", NOW, 5, "someone").map((x) => x.id)).toEqual(["b"]);
    expect(contextBlock([back])).toContain("받는 사람: Min Ji");
  });
});
