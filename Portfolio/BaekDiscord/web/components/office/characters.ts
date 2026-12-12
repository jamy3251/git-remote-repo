/**
 * Which 3D model and color each kind of AI uses in the office.
 *
 * Custom characters: drop `<kind>.glb` into `web/public/office/characters/` (for example
 * `claude.glb`, `codex.glb`, `boss.glb`). A missing file falls back to the shared robot
 * (`/office/models/robot.glb`, Kenney Mini Characters, CC0) tinted with the kind's color.
 * See web/components/office/README.md for the size, facing and animation names expected.
 */
import type { OfficeKind } from "./behavior";

export interface CharacterLook {
  /** Shown in the side panel and list. */
  label: string;
  /** Accent for the floor ring, name tag bar and the robot tint. */
  tint: string;
  /** Custom model, tried first. */
  url: string;
  /** Tint the fallback robot (custom models keep their own colors). */
  tintModel: boolean;
}

export const FALLBACK_MODEL = "/office/models/robot.glb";
export const CUSTOM_DIR = "/office/characters";

/**
 * Animation clip names the office plays. The first name that exists in the model is used;
 * if none exist the character stands still (it still moves around).
 */
export const CLIPS = {
  idle: ["idle", "Idle"],
  walk: ["walk", "Walk", "run"],
  sit: ["sit", "Sit", "idle"],
  write: ["interact-right", "interact", "Interact", "idle"],
  drop: ["pick-up", "interact-left", "interact-right", "idle"],
  yes: ["emote-yes", "idle"],
  no: ["emote-no", "idle"],
} as const;
export type ClipRole = keyof typeof CLIPS;

const LOOKS: Record<OfficeKind, Omit<CharacterLook, "url">> = {
  claude: { label: "Claude", tint: "#e8915a", tintModel: true },
  codex: { label: "Codex", tint: "#4ade80", tintModel: true },
  local: { label: "로컬 모델", tint: "#9aa3b2", tintModel: true },
  web: { label: "웹 AI", tint: "#b58cff", tintModel: true },
  shell: { label: "셸", tint: "#c9ced6", tintModel: true },
  custom: { label: "기타 AI", tint: "#5fc4d8", tintModel: true },
  boss: { label: "총괄 AI", tint: "#7c9cff", tintModel: true },
};

export function lookOf(kind: OfficeKind): CharacterLook {
  return { ...LOOKS[kind], url: `${CUSTOM_DIR}/${kind}.glb` };
}

export const KINDS = Object.keys(LOOKS) as OfficeKind[];
