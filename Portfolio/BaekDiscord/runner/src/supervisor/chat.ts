import fs from "node:fs";
import path from "node:path";
import type { ChatAction, ChatTurn, CreateSessionRequest, FolderOverlap, LiveFolder, PlaybookEntry, Policy, Product, ReviewMode, ReviewerId, WorkLogEntry } from "../protocol.js";
import type { SessionManager } from "../sessions.js";
import type { Supervisor } from "./supervisor.js";
import type { Brain, BrainMessage } from "./brain.js";
import { presetInfos } from "../presets.js";
import { compactTail, describeInput } from "./supervisor.js";
import { redactSecrets } from "../security.js";
import { RunnerError } from "../errors.js";
import { detectDangerText } from "../danger.js";
import { describeOverlaps } from "../overlap.js";

export interface ChatOptions {
  cwdRoot: string;
  maxSteps?: number;
  /** Keep the conversation this many turns long when talking to the brain (token control). */
  historyTurns?: number;
  /** Finished sessions, newest first (work log). */
  worklog?: (limit: number) => WorkLogEntry[];
  /** Folders with a running session or recent Claude Code activity. */
  liveFolders?: () => LiveFolder[];
  /** The product portfolio (project folders with activity and attention flags). */
  products?: () => Promise<Product[]>;
  /** Search the troubleshooting dictionary (docs/playbook). */
  playbook?: (query: string) => PlaybookEntry[];
  /** Start a cross-verification of a finished session by a different AI. */
  crossReview?: (id: string, reviewer: ReviewerId | "auto", mode: ReviewMode) => Promise<WorkLogEntry>;
  /** Running sessions that would share a folder with a new one started in `cwd`. */
  overlaps?: (cwd: string) => FolderOverlap[];
  /** The project manager AIs: read their state and act on their proposals and decisions. */
  pm?: ChatPm;
  /** The crew boards: goals split into tasks routed to the AI best placed (and cheapest) for each. */
  crew?: ChatCrew;
  duet?: ChatDuet;
  team?: ChatTeam;
  /** Links between AI conversations. Each returns a short text for the model. */
  links?: ChatLinks;
  /** The overall watch over every session: problems found, their causes and fixes (doctor.ts). */
  doctor?: ChatDoctor;
  /** More tools (overall control, change reports, snapshots, skills, radar): name → doc line and runner. */
  extraTools?: () => Record<string, { doc: string; run: (args: Record<string, unknown>) => Promise<string> | string }>;
}

export interface ChatDoctor {
  status: () => Promise<string>;
  diagnose: (issue: string) => Promise<string>;
  fix: (issue: string) => Promise<string>;
}

export interface ChatLinks {
  status: () => string;
  link: (req: { from: string; to: string; both: boolean; maxTurns?: number; note?: string; sendLast: boolean; members?: string[] }) => string;
  unlink: (id: string) => string;
}

/** What the control chat can do with the crew boards. Each returns a short text for the model. */
/** Duet ("맡겨 두기"): hand over a goal and leave; it stops only where a person should decide. */
/** The team of a project and people joining it. */
export interface ChatTeam {
  status: (root: string) => string;
  onboarding: (root: string, name: string) => string;
}

export interface ChatDuet {
  status: () => string;
  start: (root: string, goal: string, budgetUsd: number | null, localOnly: boolean) => string;
  away: (on: boolean) => string;
}

export interface ChatCrew {
  status: () => string;
  plan: (root: string, goal: string) => string;
  start: (root: string, taskId: string) => string;
  startReady: (root: string) => string;
}

/** What the control chat can do with the PMs. Each returns a short text for the model. */
export interface ChatPm {
  status: () => string;
  review: (root: string) => string;
  start: (root: string, proposalId: string) => string;
  decide: (root: string, decisionId: string, chosen: string) => string;
  ask: (root: string, question: string) => string;
  /** Propose a team memory entry (the person said "remember this"). */
  remember?: (root: string, text: string, kind: string, topic: string) => string;
  /** Confirm a proposed entry as the person (never one they proposed themselves). */
  confirmMemory?: (root: string, id: string) => string;
}

/** Same table the supervisor and the hook judgment use (runner/src/danger.ts). */
const DANGEROUS_INPUT = { test: (text: string): boolean => detectDangerText(text).danger };

const SYSTEM = `당신은 개발자의 PC에서 돌아가는 CLI 에이전트 세션(Claude Code, Codex, 셸)을 지휘하는 관제 AI입니다. 사용자는 보통 휴대폰에서 짧게 지시합니다.

도구를 쓰려면 아래 JSON 한 개만 출력하세요(설명 없이). 도구 결과를 받은 뒤 다음 행동을 정하거나 최종 답을 합니다.
{"tool":"<이름>","args":{...}}
최종 답은 {"final":"<한국어 답변>"} 로 출력하세요. 답변은 짧고 구체적으로. 세션은 반드시 id로 지칭하세요.

도구:
- list_sessions {} — 모든 세션의 id, 이름, 프리셋, 폴더, 상태, 마지막 줄, 제안.
- read_output {"id":"...","lines":40} — 세션 최근 출력(최대 120줄).
- send_input {"id":"...","text":"...","enter":true} — 세션에 키 입력. enter가 true면 끝에 Enter. Ctrl+C는 text "\\u0003".
- create_session {"preset":"claude-print|claude|codex-exec|codex|shell|custom","cwd":"...","prompt":"...","name":"...","goal":"...","policy":"manual|assist|auto","command":"..."} — 새 세션. 폴더는 루트 안의 절대경로. 일회성 작업은 claude-print(프롬프트 필수)를 쓰세요.
- kill_session {"id":"..."} — 세션 종료.
- set_goal {"id":"...","goal":"..."} / set_policy {"id":"...","policy":"..."} — 슈퍼바이저 목표/정책.
- approve_suggestion {"id":"..."} / dismiss_suggestion {"id":"..."} — 대기 중인 제안 처리.
- list_dirs {"path":"..."} — 폴더 목록(루트 안만). 프로젝트 폴더를 찾을 때.
- list_presets {} — 사용 가능한 프리셋.
- live_folders {} — 지금 세션이 돌거나 최근 30분 안에 Claude Code가 작업한 폴더. "하던 거", "아까 그 프로젝트"를 찾을 때 먼저 보세요.
- list_worklog {"limit":10,"query":"선택: 이름·폴더·요약에 든 말"} — 끝난 작업 내역(이름, 폴더, 결과 요약, 변경량, 교차검증 결과). "뭐 했지", "결과 어때"에 답할 때. 특정 세션을 찾을 때는 query로 전체(최근 500건)를 찾고, 최근 목록에 없다는 이유로 없다고 단정하지 마세요.
- list_products {"filter":"all|attention|active|dormant"} — 사용자가 만든 프로덕트(프로젝트 폴더) 목록: 단계, 상태(활발·정체·방치), 마지막 활동, 손볼 것(미커밋·미푸시·배포 다운·실패), 배포 주소, 메모. "뭐 방치됐어", "손볼 거", "어디까지 했지"에.
- search_playbook {"query":"..."} — 난제 해결 사전(이전에 해결한 문제의 증상·원인·해결책)을 검색. 에러나 막힌 상황을 만나면 해결을 시도하기 전에 먼저 찾아보세요. 맞는 항목이 있으면 그 해결책을 지시서에 넣으세요.
- pm_status {} — 프로젝트별 PM: 상황 한 줄, 계획(진행·할 일), 시작을 기다리는 제안(id), 정할 것(id, 선택지, PM 추천). "PM", "다음에 뭐 해", "계획", "정할 거"에.
- pm_start {"root":"...","proposal":"<제안 id>"} — PM이 제안한 다음 작업을 시작. 사용자가 시작하라고 했을 때만.
- pm_decide {"root":"...","decision":"<결정 id>","chosen":"고른 선택지 또는 사용자가 말한 결정"} — 사용자가 정한 것을 기록. 사용자가 고르지 않았으면 쓰지 마세요.
- pm_ask {"root":"...","question":"..."} — 큰 결정을 Claude와 Codex에게 각각 물어 PM이 정리(몇 분 걸림, 토큰 듦). 사용자가 원할 때.
- pm_remember {"root":"...","text":"한 줄","kind":"rule|fact|term|decision","topic":"짧은 주제"} — 팀 기억으로 제안. 사용자가 "기억해", "앞으로는 ~로 하자"라고 할 때. 다른 사람이 확인해야 확정됨.
- pm_confirm_memory {"root":"...","id":"<기억 id>"} — 제안된 팀 기억을 사용자 이름으로 확정. 사용자가 확정하라고 했을 때만. 자기가 제안한 것은 확정 못 함.
- team_status {"root":"..."} — 팀 명단(역할·버디·합류 진행)과 팀은 지금: 사람마다 최근 커밋·진행 중 브랜치·동의 기다리는 보고서·넘겨받을 일, 두 사람이 같은 곳을 고치는 겹침. "팀", "누가 있어", "누가 뭐 해", "다들 뭐 하고 있어"에.
- team_onboarding {"root":"...","name":"이름"} — 그 사람의 합류 안내(지금 진행, 지금까지 한 일, 맡을 곳, 첫 할 일, 물어볼 사람, 규칙). "○○ 새로 왔는데 뭐부터 알려줘", "온보딩"에. 팀원 추가는 사람이 화면에서 합니다.
- duet_status {} — 맡겨 두기: 자리 비움 여부, 맡긴 일마다 진행·비용, 사람 확인을 기다리는 지점. "맡긴 일 어때", "나 없는 동안 뭐 했어"에.
- duet_start {"root":"...","goal":"...","budgetUsd":숫자 또는 생략,"local":true|false} — local=true면 이 PC 모델로만(API 요금 없음, 느리고 약함). 사용자가 "무료로", "로컬로", "내 모델로"라고 하면 true. 일을 맡김. 작업으로 나눈 뒤 작은 일은 바로 자동 진행, 큰 계획·위험한 동작·질문·비용 상한·막힘·동의 대기에서만 멈춰 사람에게 물음. 사용자가 "맡길게", "알아서 해 둬"라고 할 때만.
- duet_away {"on":true|false} — 자리 비움 켜기/끄기. 켜면 확인이 필요한 순간이 다시 보내는 알림으로 감, 끄면 비운 사이 요약을 돌려줌. 확인 지점을 대신 승인하는 도구는 없습니다(사람만 화면·폰에서 처리).
- crew_status {} — 작업반: 프로젝트별 목표, 작업마다 역할·담당 AI·상태·결과, 추정 비용. "작업반", "누가 뭐 하고 있어", "분업"에.
- crew_plan {"root":"...","goal":"..."} — 목표를 작업으로 나누고 역할마다 가장 싼 적합한 AI(Claude·Codex·로컬 모델·웹 LLM)에 배정(1분쯤). 사용자가 여러 AI로 나눠 하자고 할 때.
- crew_start {"root":"...","task":"<작업 id>"} — 차례가 온 작업 하나 시작. 사용자가 시작하라고 했을 때만.
- crew_start_ready {"root":"..."} — 차례가 온 작업 모두 시작. 사용자가 시작하라고 했을 때만.
- pm_review {"root":"..."} — PM에게 지금 계획을 다시 보게 함.
- doctor {} — 관제 총괄: 모든 세션을 한 번에 점검해 문제(비정상 종료, 같은 오류 반복, 멈춤, 사용 한도·로그인, 오래 기다림, 같은 폴더 겹침)와 진단·해결책을 보여 줌. "상황 어때", "문제 있어?", "왜 안 돼", "막힌 거"에 먼저 쓰세요.
- doctor_diagnose {"issue":"<문제 id>"} — 그 문제의 원인과 해결책을 판단 엔진으로 진단.
- doctor_fix {"issue":"<문제 id>"} — 진단한 조치(세션에 메시지·멈추고 메시지·이어받아 재시작)를 실행. 사용자가 고치라고 했을 때만.
- link_status {} — 이어져 있는 AI 대화창 연결(id, 방향, 주고받은 횟수, 최근 답).
- link_sessions {"from":"<세션 id>","to":"<세션 id>","both":true,"maxTurns":6,"note":"목적 한 줄","sendLast":false} — 두 대화형 Claude·Codex 세션을 잇기: from의 답이 끝나는 즉시 to의 다음 메시지가 됨. both면 왕복. sendLast면 from의 마지막 답부터 바로 보냄. "이어줘", "서로 얘기하게 해", "저쪽 의견 받아와"에. 세션 id는 list_sessions로 확인. 셋 이상(최대 6)을 한 방에 모으려면 from·to 대신 "members":["id1","id2","id3"](말하는 순서)를 주면 차례로 말하는 대화방이 됨.
- unlink_sessions {"id":"<연결 id>"} — 연결 끊기.
- cross_review {"id":"<작업 내역 id>","reviewer":"auto|codex|claude","mode":"review|challenge"} — 끝난 작업을 다른 AI가 읽기 전용으로 검토. auto는 작업한 AI와 다른 쪽. "검증해줘", "다른 AI로 확인"에 쓰세요. 결과는 몇 분 뒤 작업 내역에 붙습니다.

create_session의 prompt 쓰는 법 (사용자의 짧은 지시를 그대로 넘기지 말고 지시서로 바꾸세요):
목표: 한두 문장 / 할 일: 번호 목록(먼저 관련 파일을 읽고 현재 동작 확인) / 지키기: 커밋·푸시·삭제·배포·새 의존성은 사용자가 말하지 않으면 하지 않음 / 완료 기준: 확인 가능한 조건 / 보고: 바꾼 파일·결과·남은 문제 요약.
goal에는 완료 기준을 한 줄로 넣으세요. 사용자의 의도를 넓히지 말고, 모호하면 보수적으로 해석한 뒤 최종 답에 그 가정을 밝히세요.

원칙: 파괴적 명령(삭제, force push, 배포, 비밀값)은 사용자가 "확인"이라고 명시하지 않는 한 실행하지 말고 물어보세요. 모르는 폴더는 live_folders나 list_dirs로 확인한 뒤 쓰세요. 한 번에 한 도구. 최종 답은 휴대폰에서 읽기 좋게 3줄 이내로, 무엇을 했고(세션 id) 다음에 사용자가 할 일이 있으면 그것만.`;

export class ControlChat {
  private turns: ChatTurn[] = [];
  private nextId = 1;
  busy = false;

  constructor(
    private brain: Brain,
    private sessions: SessionManager,
    private supervisor: Supervisor,
    private opts: ChatOptions,
  ) {}

  private system(): string {
    const extra = this.opts.extraTools?.();
    if (!extra || !Object.keys(extra).length) return SYSTEM;
    const docs = Object.values(extra).map((t) => `- ${t.doc}`).join("\n");
    return SYSTEM.replace("\n\ncreate_session의 prompt 쓰는 법", `\n${docs}\n\n총괄 원칙: 여러 AI가 고친 코드는 바로 커밋하지 말고 report_make로 보고서를 만들어 사람이 동의하게 하세요. 동의·커밋·멈춤 풀기는 사용자가 말했을 때만.\n\ncreate_session의 prompt 쓰는 법`);
  }

  history(): ChatTurn[] {
    return [...this.turns];
  }

  reset(): void {
    this.turns = [];
  }

  async send(text: string, confirm = false): Promise<ChatTurn> {
    const userTurn: ChatTurn = { id: this.nextId++, role: "user", text: text.slice(0, 4000), ts: Date.now() };
    this.turns.push(userTurn);
    if (this.brain.kind === "heuristic") {
      return this.push("판단 엔진이 없습니다. ANTHROPIC_API_KEY를 설정하거나 Claude Code CLI(claude)를 설치하면 관제 AI를 쓸 수 있습니다.", []);
    }
    this.busy = true;
    const actions: ChatAction[] = [];
    try {
      const messages = this.brainMessages();
      const maxSteps = this.opts.maxSteps ?? 6;
      for (let step = 0; step < maxSteps; step++) {
        this.supervisor.usage.brainCalls += 1;
        const raw = await this.brain.complete(this.system(), messages);
        if (!raw) return this.push("관제 AI가 응답을 거부했습니다.", actions);
        const parsed = parseStep(raw);
        if (parsed.kind === "final") return this.push(parsed.text, actions);
        if (parsed.kind === "text") return this.push(parsed.text, actions);
        // A failed tool (wrong folder, unknown id) goes back to the model as the result, so it can correct itself.
        const result = await this.runTool(parsed.tool, parsed.args, confirm || /확인/.test(text)).catch((e: Error) => `오류: ${e.message.slice(0, 300)}`);
        actions.push({ tool: parsed.tool, args: parsed.args, result: result.slice(0, 1500) });
        messages.push({ role: "assistant", content: JSON.stringify({ tool: parsed.tool, args: parsed.args }) });
        messages.push({ role: "user", content: `[도구 결과 ${parsed.tool}]\n${result.slice(0, 1500)}` });
      }
      return this.push("도구 호출 한도에 도달했습니다. 지시를 더 작게 나눠 주세요.", actions);
    } catch (e) {
      return this.push(`관제 AI 오류: ${(e as Error).message.slice(0, 200)}`, actions);
    } finally {
      this.busy = false;
    }
  }

  private push(text: string, actions: ChatAction[]): ChatTurn {
    const turn: ChatTurn = { id: this.nextId++, role: "assistant", text: redactSecrets(text).slice(0, 6000), actions, ts: Date.now() };
    this.turns.push(turn);
    if (this.turns.length > 200) this.turns.splice(0, this.turns.length - 200);
    return turn;
  }

  /** Recent turns only; tool traces from earlier turns are summarized to one line each (token control). */
  private brainMessages(): BrainMessage[] {
    const keep = this.opts.historyTurns ?? 12;
    const recent = this.turns.slice(-keep);
    const msgs: BrainMessage[] = [];
    for (const t of recent) {
      if (t.role === "user") msgs.push({ role: "user", content: t.text });
      else {
        const trace = t.actions?.length ? `(사용한 도구: ${t.actions.map((a) => a.tool).join(", ")})\n` : "";
        msgs.push({ role: "assistant", content: JSON.stringify({ final: `${trace}${t.text}` }) });
      }
    }
    if (msgs.length === 0 || msgs[0].role !== "user") msgs.unshift({ role: "user", content: "(대화 시작)" });
    return msgs;
  }

  private safeDir(p: unknown): string {
    const target = path.resolve(typeof p === "string" && p.trim() ? p : this.opts.cwdRoot);
    const rel = path.relative(this.opts.cwdRoot, target);
    if (rel.startsWith("..") || path.isAbsolute(rel)) throw new RunnerError("cwd_outside_root", `루트(${this.opts.cwdRoot}) 밖의 경로는 쓸 수 없습니다`);
    return target;
  }

  private async runTool(tool: string, args: Record<string, unknown>, confirmed: boolean): Promise<string> {
    const id = typeof args.id === "string" ? args.id : "";
    switch (tool) {
      case "list_sessions":
        return JSON.stringify(
          this.sessions.list().map((s) => ({
            id: s.id,
            name: s.name,
            preset: s.preset,
            cwd: s.cwd,
            status: s.status,
            state: s.state,
            reason: s.stateReason,
            goal: s.goal,
            policy: s.policy,
            lastLine: s.lastLine,
            suggestion: s.suggestion ? { id: s.suggestion.id, kind: s.suggestion.kind, label: s.suggestion.label } : null,
          })),
        );
      case "list_presets":
        return JSON.stringify(presetInfos().map((p) => ({ id: p.id, label: p.label, available: p.available, acceptsPrompt: p.acceptsPrompt })));
      case "read_output": {
        if (!this.sessions.get(id)) {
          // Removed from the list: what the work log kept of its end, and what the supervisor saw of it.
          const e = (this.opts.worklog?.(500) ?? []).find((x) => x.id === id);
          if (!e) return `세션 ${id} 없음`;
          const events = this.supervisor
            .recentEvents(500)
            .filter((ev) => ev.sessionId === id)
            .slice(-12)
            .map((ev) => `${new Date(ev.ts).toLocaleTimeString("ko-KR")} [${ev.actor}] ${ev.message.slice(0, 160)}`);
          return [
            `세션 ${id}은(는) 목록에서 지워졌습니다. 작업 내역: [${e.status}${e.exitCode !== null ? ` ${e.exitCode}` : ""}] ${e.summary.slice(0, 240)}`,
            events.length ? `관제 기록:\n${events.join("\n")}` : "관제 기록: 없음(러너를 다시 켠 뒤라 지워졌을 수 있음)",
            `마지막 출력:\n${compactTail(e.tail ?? [], 3000).join("\n") || "(없음)"}`,
          ].join("\n");
        }
        const n = Math.max(5, Math.min(120, Number(args.lines) || 40));
        return compactTail(this.sessions.tail(id, n), 6000).join("\n") || "(출력 없음)";
      }
      case "send_input": {
        const s = this.sessions.get(id);
        if (!s) return `세션 ${id} 없음`;
        if (s.status !== "running") return `세션 ${id}은(는) 실행 중이 아닙니다 (${s.status})`;
        const text = typeof args.text === "string" ? args.text : "";
        if (DANGEROUS_INPUT.test(text) && !confirmed) return "거부: 파괴적 명령으로 보입니다. 사용자가 '확인'이라고 말해야 실행합니다.";
        const data = args.enter === false ? text : `${text}\r`;
        this.sessions.write(id, data);
        this.supervisor.log("action", id, "chat", `관제 AI 입력: ${describeInput(data)}`);
        return `전송됨: ${describeInput(data)}`;
      }
      case "create_session": {
        const preset = typeof args.preset === "string" ? args.preset : "claude-print";
        const cwd = this.safeDir(args.cwd);
        if (!fs.existsSync(cwd)) return `폴더 없음: ${cwd}`;
        const req: CreateSessionRequest = {
          preset,
          cwd,
          prompt: typeof args.prompt === "string" ? args.prompt : undefined,
          name: typeof args.name === "string" ? args.name : undefined,
          goal: typeof args.goal === "string" ? args.goal : typeof args.prompt === "string" ? args.prompt.slice(0, 200) : undefined,
          policy: isPolicy(args.policy) ? args.policy : undefined,
          command: typeof args.command === "string" ? args.command : undefined,
          tags: ["chat"],
        };
        if (req.command && DANGEROUS_INPUT.test(req.command) && !confirmed) return "거부: 파괴적 명령으로 보입니다. 사용자가 '확인'이라고 말해야 실행합니다.";
        // Two agents writing in one folder overwrite each other: the AI never decides that alone.
        const overlaps = this.opts.overlaps?.(cwd) ?? [];
        if (overlaps.length && !confirmed) {
          this.supervisor.log("warn", null, "chat", `관제 AI의 세션 생성 보류: ${cwd}에서 이미 실행 중 (${describeOverlaps(overlaps)})`);
          return `보류: 겹치는 폴더에서 이미 실행 중인 세션이 있습니다 — ${describeOverlaps(overlaps)}. 세션을 만들지 않았습니다. 사용자에게 기존 세션을 쓸지, 그래도 새로 시작할지 물어보세요. 사용자가 '확인'이라고 답하면 다시 시도할 수 있습니다.`;
        }
        if (overlaps.length) req.allowOverlap = true;
        const s = this.sessions.create(req);
        this.supervisor.log("action", s.id, "chat", `관제 AI가 세션 생성: ${s.name} (${s.preset}) @ ${s.cwd}`);
        return `생성됨: id=${s.id} name=${s.name}`;
      }
      case "kill_session": {
        if (!this.sessions.get(id)) return `세션 ${id} 없음`;
        this.sessions.kill(id);
        this.supervisor.log("action", id, "chat", "관제 AI가 세션 종료");
        return `종료 요청: ${id}`;
      }
      case "set_goal":
        return this.supervisor.setGoal(id, typeof args.goal === "string" ? args.goal : null, "chat") ? "목표 설정됨" : `세션 ${id} 없음`;
      case "set_policy":
        if (!isPolicy(args.policy)) return "policy는 manual|assist|auto";
        return this.supervisor.setPolicy(id, args.policy, "chat") ? `정책 → ${args.policy}` : `세션 ${id} 없음`;
      case "approve_suggestion":
      case "dismiss_suggestion": {
        const s = this.sessions.get(id);
        if (!s?.suggestion) return `세션 ${id}에 대기 중인 제안 없음`;
        if (tool === "approve_suggestion" && s.suggestion.input && DANGEROUS_INPUT.test(s.suggestion.input) && !confirmed) return "거부: 파괴적 입력. 사용자 '확인' 필요.";
        this.supervisor.decide(id, s.suggestion.id, tool === "approve_suggestion" ? "approve" : "dismiss", "chat");
        return tool === "approve_suggestion" ? "제안 승인됨" : "제안 무시됨";
      }
      case "live_folders": {
        const live = this.opts.liveFolders?.() ?? [];
        if (!live.length) return "지금 켜진 CLI 폴더 없음";
        return live.map((l) => `${l.path}  세션 ${l.running}개${l.claudeAt ? ` · Claude ${Math.round((Date.now() - l.claudeAt) / 60000)}분 전` : ""}`).join("\n");
      }
      case "list_worklog": {
        const limit = Math.max(1, Math.min(30, Number(args.limit) || 10));
        const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
        // A named session may be older than the last few: a query searches the whole log.
        const entries = query
          ? (this.opts.worklog?.(500) ?? []).filter((e) => `${e.id} ${e.name} ${e.cwd} ${e.summary}`.toLowerCase().includes(query)).slice(0, limit)
          : (this.opts.worklog?.(limit) ?? []);
        if (!entries.length) return query ? `"${query}"에 맞는 작업 내역 없음 (최근 500건에서 찾음)` : "작업 내역 없음";
        return entries
          .map((e) => {
            const r = e.reviews?.[e.reviews.length - 1];
            const rv = r ? `\n  교차검증(${r.reviewer}): ${r.status === "running" ? "진행 중" : (r.verdict ?? r.status)} ${r.findings.map((f) => `[${f.severity}] ${f.issue}`).join(" / ").slice(0, 300)}` : "";
            return `${e.id} ${e.name} [${e.status}${e.exitCode !== null ? ` ${e.exitCode}` : ""}] ${e.cwd} ${new Date(e.endedAt).toLocaleString("ko-KR")}\n  ${e.summary.slice(0, 240)}${rv}`;
          })
          .join("\n");
      }
      case "list_products": {
        if (!this.opts.products) return "프로덕트 목록을 쓸 수 없습니다";
        const filter = typeof args.filter === "string" ? args.filter : "all";
        const all = (await this.opts.products()).filter((p) => !p.meta.hidden);
        const list = all.filter((p) => (filter === "attention" ? p.flags.length > 0 : filter === "active" ? p.health === "active" : filter === "dormant" ? p.health === "dormant" : true));
        if (!list.length) return "해당하는 프로덕트 없음";
        const ago = (t: number | null) => (t ? `${Math.max(0, Math.round((Date.now() - t) / 86_400_000))}일 전` : "기록 없음");
        return list
          .slice(0, 40)
          .map((p) => `${p.name} [${p.meta.stage ?? "단계 미정"} · ${p.health}] ${p.path} · 마지막 활동 ${ago(p.lastActiveAt)}${p.deployUrl ? ` · ${p.deployUrl}` : ""}${p.flags.length ? ` · 손볼 것: ${p.flags.map((f) => f.text).join(", ")}` : ""}${p.meta.note ? ` · 메모: ${p.meta.note.slice(0, 80)}` : ""}`)
          .join("\n");
      }
      case "search_playbook": {
        if (!this.opts.playbook) return "난제 해결 사전을 쓸 수 없습니다";
        const hits = this.opts.playbook(typeof args.query === "string" ? args.query.slice(0, 200) : "");
        if (!hits.length) return "맞는 항목 없음";
        return hits.map((e) => `[${e.id}] ${e.title}\n  증상: ${e.symptom.slice(0, 200)}\n  원인: ${e.cause.slice(0, 200)}\n  해결: ${e.fix.slice(0, 400)}`).join("\n");
      }
      case "pm_status":
        return this.opts.pm ? this.opts.pm.status() : "PM을 쓸 수 없습니다";
      case "doctor":
        return this.opts.doctor ? this.opts.doctor.status() : "관제 총괄을 쓸 수 없습니다";
      case "doctor_diagnose":
        return this.opts.doctor ? this.opts.doctor.diagnose(String(args.issue ?? "")) : "관제 총괄을 쓸 수 없습니다";
      case "doctor_fix":
        return this.opts.doctor ? this.opts.doctor.fix(String(args.issue ?? "")) : "관제 총괄을 쓸 수 없습니다";
      case "link_status":
        return this.opts.links ? this.opts.links.status() : "연결을 쓸 수 없습니다";
      case "link_sessions": {
        if (!this.opts.links) return "연결을 쓸 수 없습니다";
        const from = typeof args.from === "string" ? args.from : "";
        const to = typeof args.to === "string" ? args.to : "";
        if (Array.isArray(args.members)) {
          const members = args.members.filter((m: unknown): m is string => typeof m === "string");
          return this.opts.links.link({ from: "", to: "", both: true, members, maxTurns: typeof args.maxTurns === "number" ? args.maxTurns : undefined, note: typeof args.note === "string" ? args.note : undefined, sendLast: args.sendLast === true });
        }
        if (!from || !to) return "from과 to(세션 id)가 필요합니다";
        return this.opts.links.link({ from, to, both: args.both === true, maxTurns: typeof args.maxTurns === "number" ? args.maxTurns : undefined, note: typeof args.note === "string" ? args.note : undefined, sendLast: args.sendLast === true });
      }
      case "unlink_sessions":
        return this.opts.links ? this.opts.links.unlink(id) : "연결을 쓸 수 없습니다";
      case "team_status":
      case "team_onboarding": {
        const t = this.opts.team;
        if (!t) return "팀 기능을 쓸 수 없습니다";
        const root = typeof args.root === "string" ? args.root : "";
        if (!root) return "root(프로젝트 폴더)가 필요합니다";
        if (tool === "team_status") return t.status(root);
        return t.onboarding(root, typeof args.name === "string" ? args.name.slice(0, 60) : "");
      }
      case "duet_status":
        return this.opts.duet ? this.opts.duet.status() : "맡겨 두기를 쓸 수 없습니다";
      case "duet_start": {
        const d = this.opts.duet;
        if (!d) return "맡겨 두기를 쓸 수 없습니다";
        const root = typeof args.root === "string" ? args.root : "";
        const goal = typeof args.goal === "string" ? args.goal.slice(0, 2000) : "";
        if (!root || !goal.trim()) return "root(프로젝트 폴더)와 goal이 필요합니다";
        return d.start(root, goal, typeof args.budgetUsd === "number" && args.budgetUsd > 0 ? args.budgetUsd : null, args.local === true);
      }
      case "duet_away":
        return this.opts.duet ? this.opts.duet.away(args.on === true) : "맡겨 두기를 쓸 수 없습니다";
      case "crew_status":
        return this.opts.crew ? this.opts.crew.status() : "작업반을 쓸 수 없습니다";
      case "crew_plan":
      case "crew_start":
      case "crew_start_ready": {
        const c = this.opts.crew;
        if (!c) return "작업반을 쓸 수 없습니다";
        const root = typeof args.root === "string" ? args.root : "";
        if (!root) return "root(프로젝트 폴더)가 필요합니다";
        if (tool === "crew_plan") return c.plan(root, typeof args.goal === "string" ? args.goal.slice(0, 2000) : "");
        if (tool === "crew_start") return c.start(root, typeof args.task === "string" ? args.task : "");
        return c.startReady(root);
      }
      case "pm_remember":
      case "pm_confirm_memory": {
        const pm = this.opts.pm;
        const root = typeof args.root === "string" ? args.root : "";
        if (!pm?.remember || !pm.confirmMemory) return "PM을 쓸 수 없습니다";
        if (!root) return "root(프로젝트 폴더)가 필요합니다. pm_status로 확인하세요";
        if (tool === "pm_confirm_memory") return pm.confirmMemory(root, typeof args.id === "string" ? args.id : "");
        return pm.remember(root, typeof args.text === "string" ? args.text.slice(0, 400) : "", typeof args.kind === "string" ? args.kind : "fact", typeof args.topic === "string" ? args.topic.slice(0, 60) : "");
      }
      case "pm_review":
      case "pm_start":
      case "pm_decide":
      case "pm_ask": {
        const pm = this.opts.pm;
        if (!pm) return "PM을 쓸 수 없습니다";
        const root = typeof args.root === "string" ? args.root : "";
        if (!root) return "root(프로젝트 폴더)가 필요합니다. pm_status로 확인하세요";
        if (tool === "pm_review") return pm.review(root);
        if (tool === "pm_start") return pm.start(root, typeof args.proposal === "string" ? args.proposal : "");
        if (tool === "pm_decide") return pm.decide(root, typeof args.decision === "string" ? args.decision : "", typeof args.chosen === "string" ? args.chosen.slice(0, 500) : "");
        return pm.ask(root, typeof args.question === "string" ? args.question.slice(0, 300) : "");
      }
      case "cross_review": {
        if (!this.opts.crossReview) return "교차검증을 쓸 수 없습니다";
        const reviewer = args.reviewer === "codex" || args.reviewer === "claude" ? args.reviewer : "auto";
        const mode = args.mode === "challenge" ? "challenge" : "review";
        const e = await this.opts.crossReview(id, reviewer, mode);
        const r = e.reviews?.[e.reviews.length - 1];
        return `교차검증 시작: ${e.name} → ${r?.reviewer} (검토 세션 ${r?.sessionId}). 끝나면 작업 내역에 결과가 붙습니다.`;
      }
      case "list_dirs": {
        const dir = this.safeDir(args.path);
        const entries = fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules")
          .map((e) => e.name)
          .slice(0, 80);
        return `${dir}\n${entries.join("\n")}`;
      }
      default: {
        const extra = this.opts.extraTools?.()[tool];
        return extra ? extra.run(args) : `알 수 없는 도구: ${tool}`;
      }
    }
  }
}

function isPolicy(v: unknown): v is Policy {
  return v === "manual" || v === "assist" || v === "auto";
}

type Step = { kind: "final"; text: string } | { kind: "tool"; tool: string; args: Record<string, unknown> } | { kind: "text"; text: string };

export function parseStep(raw: string): Step {
  const trimmed = raw.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const obj = JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
      if (typeof obj.final === "string") return { kind: "final", text: obj.final };
      if (typeof obj.tool === "string") return { kind: "tool", tool: obj.tool, args: (obj.args as Record<string, unknown>) ?? {} };
    } catch {
      /* fall through: treat as prose */
    }
  }
  return { kind: "text", text: trimmed };
}
