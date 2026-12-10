import type { AgentState, SessionMode, SessionStatus, Suggestion } from "../protocol.js";
import { detectDangerText } from "../danger.js";

export type PromptKind = "yes_no" | "enter" | "menu" | "question" | "shell_prompt" | "trust";

export interface Judgment {
  state: AgentState;
  reason: string;
  /** `setup`: what a CLI asks before it starts (folder trust, an update), which a person decides. */
  prompt: { kind: PromptKind; options?: string[]; setup?: SetupPrompt } | null;
  /** The recent output mentions something destructive; never auto-approve. */
  danger: boolean;
  dangerReason: string | null;
}

export interface HeuristicInput {
  tail: string[];
  lastOutputAt: number | null;
  createdAt: number;
  now: number;
  status: SessionStatus;
  exitCode: number | null;
  mode: SessionMode;
  preset: string;
}

/** Output has gone quiet for this long with no prompt → idle. */
const IDLE_AFTER_MS = 45_000;
/** Output within this window → still working. */
const WORKING_WITHIN_MS = 8_000;

const YES_NO = /\((?:y\/n|y\/N|Y\/n|yes\/no)\)\s*:?\s*$|\[(?:y\/n|y\/N|Y\/n)\]\s*:?\s*$|\?\s*\((?:y|yes)\/(?:n|no)\)\s*$/i;
const ENTER = /press\s+(?:enter|any key|return)|enter\s+to\s+(?:continue|confirm|select)|\(esc to cancel\)|continue\?\s*$/i;
const MENU_ITEM = /^\s*(?:[❯>›]\s*)?\d+[.)]\s+\S/;
const CLAUDE_PERMISSION = /do you want to (?:proceed|make this edit|run this command|allow|create|continue)|allow (?:this|the) (?:tool|command|edit)|yes,? (?:and )?don'?t ask again/i;
const QUESTION_TAIL = /\?\s*$|:\s*$|›\s*$|❯\s*$/;
const SHELL_PROMPT = /^(?:PS\s+)?[A-Za-z]:\\.*>\s*$|^[^\n]*\$\s*$|^[^\n]*#\s*$|^>\s*$/;
const ERROR_LINE = /\b(?:error|exception|traceback|fatal|panic|failed|FAILED|npm ERR!|EACCES|ENOENT|segmentation fault)\b/i;
const CLAUDE_IDLE_BOX = /^[╭│╰].*$/;
/**
 * Claude Code's first-run check in a folder it has not seen. Its default choice is "No, exit", so an
 * automatic Enter ends the session. Trusting a folder is the person's call: never answered for them.
 */
const CLAUDE_TRUST = /project you created or one you trust|do you trust the files in this folder|yes,? i trust this folder/i;
export const TRUST_REASON = "폴더 신뢰 확인 필요";

export interface SetupPrompt {
  label: string;
  rationale: string;
}

/**
 * Start-up questions of the CLIs whose answer is the person's: trusting a folder, installing an update.
 * The highlighted default is often the risky one (Claude's trust check defaults to "exit", Codex's
 * update prompt to "Update now", which runs a global npm install), so Enter is never sent for them.
 */
const SETUP_PROMPTS: Array<{ re: RegExp } & SetupPrompt> = [
  {
    re: CLAUDE_TRUST,
    label: TRUST_REASON,
    rationale: "Claude Code가 처음 여는 폴더입니다. 기본 선택이 '종료'라 자동으로 Enter를 보내지 않습니다. 터미널을 열어 직접 고르세요.",
  },
  {
    re: /do you trust the contents of this directory/i,
    label: TRUST_REASON,
    rationale: "Codex가 처음 여는 폴더입니다. 신뢰하면 그 폴더의 설정과 hook이 실행됩니다. 터미널을 열어 직접 고르세요.",
  },
  {
    re: /update now \(runs [`'"]?npm install -g|update available!.*\n?.*update now/i,
    label: "CLI 업데이트 확인 필요",
    rationale: "Codex가 업데이트를 묻고 있습니다. 기본 선택이 '지금 업데이트'(전역 npm 설치)라 자동으로 Enter를 보내지 않습니다. 건너뛰려면 2를 고르세요.",
  },
];

function detectDanger(tail: string[]): { danger: boolean; reason: string | null } {
  return detectDangerText(tail.slice(-25).join("\n"));
}

const SCREEN_TOOL: Array<[RegExp, string]> = [
  [/^bash command$/i, "Bash"],
  [/^powershell command$/i, "PowerShell"],
  [/^edit file$/i, "Edit"],
  [/^(create|write) file$/i, "Write"],
  [/^read file$/i, "Read"],
  [/^(web )?fetch$/i, "WebFetch"],
];

/**
 * A Claude Code permission menu read off the screen (a session without hooks): which tool and on
 * what, from the box above "Do you want to proceed?". null when the screen shows no permission menu;
 * tool null when it does but the request cannot be read (then a person decides).
 */
export function screenPermission(tail: string[]): { tool: string | null; target: string } | null {
  const lines = tail.slice(-30).map((l) => l.replace(/[│╭╮╰╯─]/g, "").trim());
  if (!CLAUDE_PERMISSION.test(lines.slice(-14).join("\n"))) return null;
  for (let i = lines.length - 1; i >= 0; i--) {
    const hit = SCREEN_TOOL.find(([re]) => re.test(lines[i]));
    if (!hit) continue;
    const target = lines.slice(i + 1).find((l) => l.length > 0) ?? "";
    if (!target || CLAUDE_PERMISSION.test(target)) return { tool: null, target: "" };
    return { tool: hit[1], target };
  }
  return { tool: null, target: "" };
}

export function detectPrompt(tail: string[]): Judgment["prompt"] {
  const lines = tail.filter((l) => !CLAUDE_IDLE_BOX.test(l) || /\d+[.)]\s/.test(l));
  const last = lines[lines.length - 1] ?? "";
  const recent = lines.slice(-12).join("\n");

  const head = lines.slice(-20).join("\n");
  const setup = SETUP_PROMPTS.find((p) => p.re.test(head));
  if (setup) return { kind: "trust", setup: { label: setup.label, rationale: setup.rationale } };
  if (YES_NO.test(last) || YES_NO.test(recent.split("\n").slice(-2).join(" "))) return { kind: "yes_no" };
  if (ENTER.test(recent)) return { kind: "enter" };

  const menuLines = lines.slice(-10).filter((l) => MENU_ITEM.test(l));
  if (menuLines.length >= 2 && (CLAUDE_PERMISSION.test(recent) || /[❯>›]\s*\d+[.)]/.test(recent))) {
    const options = menuLines.map((l) => l.replace(/^\s*[❯>›]?\s*/, "").trim()).slice(0, 6);
    return { kind: "menu", options };
  }
  if (CLAUDE_PERMISSION.test(recent)) return { kind: "menu", options: ["1. Yes", "2. No"] };
  if (SHELL_PROMPT.test(last)) return { kind: "shell_prompt" };
  if (QUESTION_TAIL.test(last) && last.length < 160) return { kind: "question" };
  return null;
}

export function judgeHeuristically(input: HeuristicInput): Judgment {
  const { danger, reason: dangerReason } = detectDanger(input.tail);

  if (input.status === "killed") return { state: "killed", reason: "사용자가 종료", prompt: null, danger, dangerReason };
  if (input.status === "error") return { state: "error", reason: "프로세스 시작 실패", prompt: null, danger, dangerReason };
  if (input.status === "exited") {
    const ok = input.exitCode === 0 || input.exitCode === null;
    return {
      state: ok ? "done" : "error",
      reason: ok ? "정상 종료" : `종료 코드 ${input.exitCode}`,
      prompt: null,
      danger,
      dangerReason,
    };
  }

  const sinceOutput = input.lastOutputAt ? input.now - input.lastOutputAt : input.now - input.createdAt;
  if (input.lastOutputAt === null && sinceOutput < WORKING_WITHIN_MS) {
    return { state: "starting", reason: "시작 중", prompt: null, danger, dangerReason };
  }

  const prompt = detectPrompt(input.tail);
  const recentlyActive = sinceOutput < WORKING_WITHIN_MS;

  if (prompt?.kind === "trust" && !recentlyActive) {
    const label = prompt.setup?.label ?? TRUST_REASON;
    return { state: "waiting_input", reason: label, prompt, danger: true, dangerReason: label.replace(/ 필요$/, "") };
  }
  if (prompt && prompt.kind !== "shell_prompt" && !recentlyActive) {
    const label =
      prompt.kind === "yes_no" ? "예/아니오 질문" : prompt.kind === "enter" ? "Enter 대기" : prompt.kind === "menu" ? "선택지 대기" : "질문 대기";
    return { state: "waiting_input", reason: label, prompt, danger, dangerReason };
  }
  if (prompt && prompt.kind !== "shell_prompt" && recentlyActive) {
    // A prompt appeared but output is still flowing: wait one more tick before calling it.
    return { state: "working", reason: "출력 중 (프롬프트 감지됨)", prompt, danger, dangerReason };
  }

  if (recentlyActive) return { state: "working", reason: "출력 중", prompt: null, danger, dangerReason };

  const lastFew = input.tail.slice(-5).join("\n");
  if (ERROR_LINE.test(lastFew) && sinceOutput > WORKING_WITHIN_MS) {
    return { state: "error", reason: "최근 출력에 오류", prompt: null, danger, dangerReason };
  }
  if (prompt?.kind === "shell_prompt") return { state: "idle", reason: "셸 프롬프트에서 대기", prompt, danger, dangerReason };
  if (sinceOutput > IDLE_AFTER_MS) return { state: "idle", reason: `${Math.round(sinceOutput / 1000)}초간 출력 없음`, prompt: null, danger, dangerReason };
  return { state: "working", reason: "잠시 출력 없음", prompt: null, danger, dangerReason };
}

/**
 * A safe, rule-based proposal when no LLM brain is available. Only trivially safe inputs are
 * proposed as `respond`; anything ambiguous or dangerous is escalated to a human.
 */
export function heuristicSuggestion(j: Judgment): Omit<Suggestion, "id" | "createdAt"> | null {
  if (j.state !== "waiting_input" || !j.prompt) return null;
  if (j.prompt.kind === "trust") {
    return {
      kind: "escalate",
      label: j.prompt.setup?.label ?? TRUST_REASON,
      rationale: j.prompt.setup?.rationale ?? SETUP_PROMPTS[0].rationale,
      confidence: 0.95,
      source: "heuristic",
    };
  }
  if (j.danger) {
    return {
      kind: "escalate",
      label: "사람 확인 필요",
      rationale: `위험 신호: ${j.dangerReason}. 자동 응답하지 않습니다.`,
      confidence: 0.9,
      source: "heuristic",
    };
  }
  switch (j.prompt.kind) {
    case "enter":
      return { kind: "respond", input: "\r", label: "Enter 보내기", rationale: "계속 진행을 묻는 프롬프트입니다.", confidence: 0.8, source: "heuristic" };
    case "yes_no":
      return { kind: "escalate", label: "예/아니오 결정 필요", rationale: "맥락 없이 예/아니오를 고를 수 없습니다.", confidence: 0.6, source: "heuristic" };
    case "menu":
      return {
        kind: "escalate",
        label: "선택지 결정 필요",
        rationale: `선택지: ${(j.prompt.options ?? []).join(" / ")}`,
        confidence: 0.6,
        source: "heuristic",
      };
    default:
      return { kind: "escalate", label: "답변 필요", rationale: "에이전트가 질문하고 있습니다.", confidence: 0.5, source: "heuristic" };
  }
}

/** Inputs the supervisor may send on its own under the `auto` policy. Everything else needs a human. */
export function isSafeAutoInput(input: string): boolean {
  const t = input.trim().toLowerCase();
  return t === "" || t === "y" || t === "yes" || t === "1" || t === "2" || t === "n" || t === "no" || /^[1-9]$/.test(t);
}
