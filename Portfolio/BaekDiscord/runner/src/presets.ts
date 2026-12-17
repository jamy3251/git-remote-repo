import { spawnSync } from "node:child_process";
import type { PresetInfo, SessionMode } from "./protocol.js";
import { isWindows } from "./config.js";

export interface Preset {
  id: string;
  label: string;
  description: string;
  mode: SessionMode;
  /** Shell command line. Empty string = custom (client supplies). */
  command: string;
  /** Binary probed for availability. */
  binary: string | null;
  acceptsPrompt: boolean;
  /** Used by the runner itself (cross-verification); hidden from the new-task picker. */
  internal?: boolean;
  /** Runs Claude Code against this PC's own model (Ollama's Anthropic-compatible API): no API charges. */
  local?: boolean;
}

export const PRESETS: Preset[] = [
  {
    id: "claude",
    label: "Claude Code (대화형)",
    description: "인터랙티브 Claude Code 세션. 터미널 타일에서 직접 입력합니다.",
    mode: "pty",
    command: "claude",
    binary: "claude",
    acceptsPrompt: false,
  },
  {
    id: "claude-continue",
    label: "Claude Code (이전 대화 이어서)",
    description: "claude --continue: 이 폴더에서 마지막으로 하던 Claude Code 대화를 이어서 엽니다. PC에서 하던 걸 폰에서 이어받을 때.",
    mode: "pty",
    command: "claude --continue",
    binary: "claude",
    acceptsPrompt: false,
  },
  {
    id: "claude-print",
    label: "Claude Code (프롬프트 1회)",
    description: "claude -p 로 프롬프트를 한 번 실행하고 종료합니다. 작업 폴더 안 파일 편집은 허용, 셸 명령은 막힙니다.",
    mode: "pipe",
    command: "claude -p --permission-mode acceptEdits --output-format text",
    binary: "claude",
    acceptsPrompt: true,
  },
  {
    id: "codex",
    label: "Codex CLI (대화형)",
    description: "인터랙티브 OpenAI Codex 세션.",
    mode: "pty",
    command: "codex",
    binary: "codex",
    acceptsPrompt: false,
  },
  {
    id: "codex-exec",
    label: "Codex CLI (프롬프트 1회)",
    description: "codex exec 로 프롬프트를 한 번 실행하고 종료합니다.",
    mode: "pipe",
    command: "codex exec -",
    binary: "codex",
    acceptsPrompt: true,
  },
  {
    id: "claude-review",
    label: "Claude 교차검증 (읽기 전용)",
    description: "다른 AI가 한 작업을 Claude가 계획 모드(파일 수정 불가)로 검토합니다.",
    mode: "pipe",
    command: "claude -p --permission-mode plan --output-format text",
    binary: "claude",
    acceptsPrompt: true,
    internal: true,
  },
  {
    // `codex exec` runs in a read-only sandbox by default: a crew task that must change files gets the
    // workspace (still no network, nothing outside the folder).
    id: "codex-write",
    label: "Codex (작업 폴더 쓰기)",
    description: "codex exec --sandbox workspace-write. 작업반의 코드·테스트·문서 작업에 씁니다.",
    mode: "pipe",
    command: "codex exec --sandbox workspace-write --skip-git-repo-check --color never -",
    binary: "codex",
    acceptsPrompt: true,
    internal: true,
  },
  {
    // Plan mode switches Claude to its planning model and ignores --model: read-only work on a chosen
    // (cheap) model blocks the editing tools instead.
    id: "claude-read",
    label: "Claude 읽기 전용 (모델 지정)",
    description: "편집·셸 도구를 막은 claude -p. 작업반의 조사·검토를 싼 모델로 돌릴 때 씁니다.",
    mode: "pipe",
    command: 'claude -p --permission-mode default --disallowedTools "Edit Write NotebookEdit Bash" --output-format text',
    binary: "claude",
    acceptsPrompt: true,
    internal: true,
  },
  {
    // Claude Code as the agent, this PC's model as the brain (Ollama 0.14+ speaks the Anthropic API).
    id: "claude-local",
    label: "Claude Code + 이 PC 모델 (무료)",
    description: "Claude Code 도구(파일 읽기·편집)를 그대로 쓰고, 생각은 이 PC의 로컬 모델(Ollama)이 합니다. API 요금이 나가지 않습니다. 셸 명령은 막힙니다.",
    mode: "pipe",
    command: "claude -p --permission-mode acceptEdits --output-format text",
    binary: "claude",
    acceptsPrompt: true,
    local: true,
  },
  {
    id: "claude-local-read",
    label: "Claude Code + 이 PC 모델 (읽기 전용)",
    description: "편집·셸 도구를 막고 로컬 모델로 조사·검토만 합니다.",
    mode: "pipe",
    command: 'claude -p --permission-mode default --disallowedTools "Edit Write NotebookEdit Bash" --output-format text',
    binary: "claude",
    acceptsPrompt: true,
    internal: true,
    local: true,
  },
  {
    id: "codex-review",
    label: "Codex 교차검증 (읽기 전용)",
    description: "다른 AI가 한 작업을 Codex가 읽기 전용 샌드박스로 검토합니다.",
    mode: "pipe",
    command: "codex exec --sandbox read-only --skip-git-repo-check --color never -",
    binary: "codex",
    acceptsPrompt: true,
    internal: true,
  },
  {
    id: "shell",
    label: isWindows ? "PowerShell" : "Shell",
    description: "일반 셸 세션.",
    mode: "pty",
    command: isWindows ? "powershell.exe -NoLogo" : process.env.SHELL ?? "/bin/bash",
    binary: null,
    acceptsPrompt: false,
  },
  {
    id: "custom",
    label: "사용자 지정 명령",
    description: "임의 명령을 PTY로 실행합니다 (예: npm run dev).",
    mode: "pty",
    command: "",
    binary: null,
    acceptsPrompt: false,
  },
];

/** Found stays found; "not installed" is asked again after a minute, so a tool installed while the runner runs shows up. */
const availabilityCache = new Map<string, { ok: boolean; at: number }>();
const MISS_MS = 60_000;
let pathReadAt = 0;

/**
 * Windows: an installer (winget, msi) adds its folder to the PATH in the registry, but a process that is already
 * running keeps the PATH it started with. Read the saved PATH again and add the folders this process lacks.
 */
export function refreshWindowsPath(now = Date.now()): boolean {
  if (!isWindows || now - pathReadAt < 30_000) return false;
  pathReadAt = now;
  const read = (key: string) => {
    const r = spawnSync("reg", ["query", key, "/v", "Path"], { windowsHide: true, encoding: "utf8" });
    const m = /Path\s+REG_(?:EXPAND_)?SZ\s+(.*)/i.exec(r.stdout ?? "");
    return m ? m[1].trim().replace(/%([^%]+)%/g, (all, v: string) => process.env[v] ?? all) : "";
  };
  const saved = [read("HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment"), read("HKCU\\Environment")].join(";").split(";").map((d) => d.trim()).filter(Boolean);
  const have = new Set((process.env.PATH ?? "").split(";").map((d) => d.trim().replace(/\\$/, "").toLowerCase()));
  const add = saved.filter((d) => !have.has(d.replace(/\\$/, "").toLowerCase()));
  if (!add.length) return false;
  process.env.PATH = [process.env.PATH ?? "", ...add].filter(Boolean).join(";");
  return true;
}

export function binaryAvailable(bin: string): boolean {
  const cached = availabilityCache.get(bin);
  if (cached && (cached.ok || Date.now() - cached.at < MISS_MS)) return cached.ok;
  const probe = () => (isWindows ? spawnSync("where", [bin], { windowsHide: true }) : spawnSync("which", [bin])).status === 0;
  let ok = probe();
  if (!ok && refreshWindowsPath()) ok = probe();
  availabilityCache.set(bin, { ok, at: Date.now() });
  return ok;
}

export function presetInfos(): PresetInfo[] {
  return PRESETS.map((p) => ({
    id: p.id,
    label: p.label,
    description: p.description,
    mode: p.mode,
    acceptsPrompt: p.acceptsPrompt,
    internal: p.internal ?? false,
    available: p.binary ? binaryAvailable(p.binary) : true,
  }));
}

export function findPreset(id: string): Preset | undefined {
  return PRESETS.find((p) => p.id === id);
}
