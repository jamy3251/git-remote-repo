/**
 * A scripted day in the office for `npm run demo` and for when no runner is connected, so the
 * page is never empty. Everything here is made up and the page labels it "데모".
 * A pure function of time: the same moment always gives the same input (tested).
 */
import type { ChangeReport, ChatTurn, CrewBoard, CrewTask, SessionInfo, SessionLink, SupervisorEvent, WorkLogEntry } from "@/lib/runner/protocol";
import type { CrewMemberLite, DebateLite, OfficeInput } from "./behavior";

/** One loop of the script. */
export const SIM_PERIOD = 96_000;
const ROOT = "D:/Projects/demo-shop";

function session(id: string, over: Partial<SessionInfo> & Pick<SessionInfo, "name" | "agent" | "state" | "createdAt">): SessionInfo {
  return {
    id,
    preset: over.agent === "codex" ? "codex" : "claude",
    command: over.agent,
    cwd: ROOT,
    mode: "pty",
    status: "running",
    pid: 1000,
    exitCode: null,
    endedAt: null,
    bytes: 1000,
    tags: ["demo"],
    goal: null,
    policy: "assist",
    stateReason: "",
    lastOutputAt: null,
    lastLine: "",
    suggestion: null,
    cols: 120,
    rows: 30,
    interactive: true,
    signal: "hook",
    promptLine: null,
    claudeSessionId: null,
    ...over,
  };
}

function task(id: string, over: Partial<CrewTask> & Pick<CrewTask, "title" | "role" | "status">): CrewTask {
  return {
    id,
    detail: "",
    done: "",
    deps: [],
    risk: "low",
    assignee: null,
    why: "",
    estUsd: 0,
    by: null,
    sessionId: null,
    result: "",
    costUsd: null,
    notes: [],
    ...over,
  };
}

function report(id: string, title: string, summary: string, createdAt: number, status: ChangeReport["status"]): ChangeReport {
  return {
    id,
    root: ROOT,
    title,
    author: "demo",
    createdAt,
    source: { kind: "session" },
    snapshot: { id, ref: "", commit: "", base: "" },
    branch: "main",
    files: [],
    insertions: 42,
    deletions: 7,
    summary,
    commitMessage: title,
    explainedBy: "heuristic",
    risk: "low",
    findings: [],
    crossCheck: { symbols: [], tests: [], reviewers: [], skills: [], overlaps: [] },
    requiredApprovals: 1,
    reviews: [],
    status,
    committed: status === "committed" ? { sha: "abc1234", at: createdAt, by: "demo" } : null,
    supersededBy: null,
  };
}

const MEMBERS: CrewMemberLite[] = [
  { id: "local-qwen", name: "로컬 모델", kind: "local", vendor: "local" },
  { id: "web-gpt", name: "ChatGPT 웹", kind: "web", vendor: "openai" },
  { id: "cli-claude", name: "Claude", kind: "cli", vendor: "anthropic" },
  { id: "cli-codex", name: "Codex", kind: "cli", vendor: "openai" },
];

const DEBATE_LINES: Array<[string, string]> = [
  ["d-claude", "캐시는 주문 목록에만 두는 게 맞습니다. 결제 쪽은 늘 새 값을 읽어야 합니다."],
  ["d-codex", "동의합니다. 다만 목록 캐시도 주문이 바뀔 때 바로 지워야 합니다."],
  ["d-local", "캐시 키에 사용자 id를 넣지 않으면 남의 주문이 보일 수 있습니다."],
  ["d-web", "만료 시간을 30초로 짧게 두면 지우기를 놓쳐도 피해가 작습니다."],
  ["d-claude", "좋습니다. 키에 사용자 id, 만료 30초, 주문 변경 때 지우기. 셋 다 넣겠습니다."],
  ["d-codex", "시험은 두 사용자가 번갈아 주문하는 경우로 하나 추가합시다."],
];

/**
 * The office input at `now`, for a script that started at `start`.
 * Loop phases (seconds): 0 planning, 10 work, 30 link, 50 a report, 62 a failed review,
 * 70 a session finishes, 76 a debate verdict, 84 someone waits for the person.
 */
export function simulate(now: number, start: number): OfficeInput {
  const t = Math.max(0, now - start);
  const loop = Math.floor(t / SIM_PERIOD);
  const p = (t % SIM_PERIOD) / 1000;
  const at = (sec: number) => start + loop * SIM_PERIOD + sec * 1000;
  const loopStart = at(0);
  const between = (a: number, b: number) => p >= a && p < b;

  const sessions: SessionInfo[] = [
    session("demo-a", {
      name: "결제 모듈 시험 보강",
      agent: "claude",
      createdAt: start - 600_000,
      goal: "결제 실패 경로 시험 8개 추가",
      state: between(84, 92) ? "waiting_input" : "working",
      stateReason: between(84, 92) ? "파일 쓰기 권한을 묻는 중" : "",
      lastOutputAt: between(18, 30) ? at(14) : now - 1000,
      lastLine: between(18, 30) ? "시험 순서를 정리하는 중" : "test/payment.test.ts 쓰는 중",
    }),
    session("demo-b", {
      name: "로그인 화면 정리",
      agent: "codex",
      createdAt: start - 500_000,
      goal: "로그인 폼 검증을 한 곳으로 모으기",
      state: "working",
      lastOutputAt: between(40, 55) ? at(36) : now - 2000,
      lastLine: "src/login/form.tsx 고치는 중",
    }),
    session("demo-c", {
      name: "배포 스크립트 점검",
      agent: "claude",
      createdAt: start - 400_000,
      state: between(0, 12) ? "waiting_input" : between(44, 58) ? "error" : "working",
      stateReason: between(44, 58) ? "명령이 코드 1로 끝남" : "",
      lastOutputAt: now - 1500,
      lastLine: between(44, 58) ? "Error: deploy.sh: permission denied" : "scripts/deploy.sh 읽는 중",
    }),
    session(`demo-d${loop}`, {
      name: `문서 오타 정리 ${loop + 1}`,
      agent: "codex",
      createdAt: loopStart,
      state: p >= 70 ? "done" : "working",
      status: p >= 70 ? "exited" : "running",
      exitCode: p >= 70 ? 0 : null,
      endedAt: p >= 70 ? at(70) : null,
      lastOutputAt: now - 800,
      lastLine: "README.md 고치는 중",
    }),
  ];

  const worklog: WorkLogEntry[] = [];
  for (let k = loop - (p >= 70 ? 0 : 1); k >= Math.max(0, loop - 6); k--) {
    const end = start + k * SIM_PERIOD + 70_000;
    worklog.push({
      id: `demo-d${k}`,
      name: `문서 오타 정리 ${k + 1}`,
      preset: "codex",
      cwd: ROOT,
      goal: null,
      prompt: null,
      startedAt: start + k * SIM_PERIOD,
      endedAt: end,
      status: "exited",
      exitCode: 0,
      bytes: 2000,
      tail: ["README.md 3곳 고침"],
      git: null,
      summary: "README와 설치 안내의 오타 5개를 고쳤습니다. 시험은 그대로 통과합니다.",
      summarySource: "heuristic",
    });
  }

  const links: SessionLink[] = between(30, 60)
    ? [
        {
          id: "demo-link",
          from: "demo-a",
          to: "demo-b",
          both: true,
          maxTurns: 6,
          turns: p >= 46 ? 2 : p >= 34 ? 1 : 0,
          status: "on",
          endReason: null,
          note: "로그인과 결제의 오류 메시지 모양 맞추기",
          createdAt: at(30),
          lastAt: at(34),
          waiting: null,
          log: [
            ...(p >= 34 ? [{ id: "l1", ts: at(34), from: "demo-a", to: "demo-b", text: "결제 오류는 { code, message } 모양으로 돌려줍니다. 로그인도 같은 모양이면 화면 하나로 보여줄 수 있습니다.", via: "hook" as const, state: "sent" as const }] : []),
            ...(p >= 46 ? [{ id: "l2", ts: at(46), from: "demo-b", to: "demo-a", text: "좋습니다. 로그인 쪽도 { code, message }로 바꿨습니다. code 이름표를 공유 파일로 뺄까요?", via: "hook" as const, state: "sent" as const }] : []),
          ],
        },
      ]
    : [];

  const reviewFail = p >= 62;
  const tasks: CrewTask[] = [
    task("t-code", { title: "주문 목록 캐시 넣기", role: "code", status: p >= 22 ? "done" : "running", assignee: "cli-claude", by: "cli-claude", sessionId: "demo-a", startedAt: at(10) }),
    task("t-research", { title: "캐시 만료 방식 조사", role: "research", status: between(10, 40) ? "running" : p >= 40 ? "done" : "todo", assignee: "local-qwen", by: "local-qwen", startedAt: at(10) }),
    task("t-paste", { title: "오류 문구 다듬기", role: "docs", status: between(12, 30) ? "paste" : p >= 30 ? "done" : "todo", assignee: "web-gpt", by: "web-gpt", startedAt: at(12) }),
    task("t-review", { title: "캐시 변경 검토", role: "review", status: p >= 62 ? "done" : p >= 54 ? "running" : "todo", deps: ["t-code"], assignee: "local-qwen", by: "local-qwen", startedAt: at(54) }),
  ];
  const thread: CrewBoard["thread"] = [
    { at: at(2), who: "사람", kind: "person", text: "주문 목록이 느립니다. 캐시를 넣어 주세요." },
    ...(p >= 8 ? [{ at: at(8), who: "반장", kind: "ai" as const, text: "네 가지로 나눴습니다. 코드는 Claude, 조사는 로컬 모델, 문구는 ChatGPT 웹이 맡습니다." }] : []),
    ...(p >= 24 ? [{ at: at(24), who: "로컬 모델", kind: "ai" as const, text: "만료 시간 방식과 변경 때 지우기 방식을 같이 쓰는 것이 흔합니다.", taskId: "t-research" }] : []),
    ...(reviewFail
      ? [{ at: at(62), who: "로컬 모델", kind: "ai" as const, text: "고칠 점: 캐시 키에 사용자 id가 없어 다른 사람의 주문이 보일 수 있습니다.", taskId: "t-review", verdict: "fail" as const }]
      : []),
  ];
  const boards: CrewBoard[] = [
    {
      root: ROOT,
      name: "demo-shop",
      goal: "주문 목록 응답을 1초 안으로",
      createdAt: loopStart,
      tasks,
      estUsd: 0.4,
      estTopUsd: 1.2,
      spentUsd: 0.1,
      ready: [],
      planning: p < 8,
      error: null,
      thread,
      auto: false,
    },
  ];

  const debateStart = 14;
  const shownTurns = Math.max(0, Math.min(DEBATE_LINES.length, Math.floor((p - debateStart) / 9) + 1));
  const debates: DebateLite[] =
    p >= debateStart
      ? [
          {
            id: `demo-debate-${loop}`,
            topic: "주문 목록 캐시를 어디에 둘까",
            cwd: ROOT,
            participants: [
              { id: "d-claude", kind: "claude", label: "Claude" },
              { id: "d-codex", kind: "codex", label: "Codex" },
              { id: "d-local", kind: "local", label: "로컬 모델" },
              { id: "d-web", kind: "web", label: "웹 AI" },
            ],
            rounds: 2,
            moderator: "d-claude",
            state: p >= 76 ? "done" : between(40, 46) ? "waiting-web" : "running",
            round: shownTurns > 4 ? 2 : 1,
            turns: DEBATE_LINES.slice(0, shownTurns).map(([who, text], i) => ({ round: i >= 4 ? 2 : 1, who, text, at: at(debateStart + i * 9) })),
            verdict: p >= 76 ? "결론: 캐시는 주문 목록에만, 키에 사용자 id, 만료 30초, 주문 변경 때 지우기. 두 사용자 시험을 추가." : null,
            createdAt: at(debateStart),
            updatedAt: p >= 76 ? at(76) : now,
          },
        ]
      : [];

  const reports: ChangeReport[] = [];
  for (let k = Math.max(0, loop - 3); k <= loop; k++) {
    const created = start + k * SIM_PERIOD + 50_000;
    if (created > now) continue;
    const age = (now - created) / 1000;
    reports.push(report(`demo-r${k}`, `주문 목록 캐시 ${k + 1}차`, "주문 목록에 30초 캐시를 넣고, 주문이 바뀌면 지웁니다.", created, age > 30 ? "committed" : age > 15 ? "approved" : "open"));
  }

  const chatBusy = between(4, 10);
  const chat: ChatTurn[] = [
    { id: 1, role: "user", text: "지금 누가 뭐 하고 있어?", ts: at(4) },
    ...(p >= 10 ? [{ id: 2, role: "assistant" as const, text: "네 개가 돌고 있습니다. 배포 점검 세션이 답을 기다려서 제가 확인하러 갑니다.", ts: at(10) }] : []),
  ];
  const events: SupervisorEvent[] = p >= 86 ? [{ id: loop * 10 + 1, ts: at(86), sessionId: "demo-a", level: "action", message: "결제 모듈 세션이 쓰기 권한을 묻습니다. 승인할지 정해 주세요.", actor: "supervisor" }] : [];

  return { now, sessions, worklog, links, boards, members: MEMBERS, debates, reports, chat, chatBusy, events };
}
