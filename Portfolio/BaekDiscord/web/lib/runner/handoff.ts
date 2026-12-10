import type { Handoff, HandoffProject } from "./protocol";

/**
 * Handoff records (docs/handoff.md): what each finished session left for whoever works on the
 * project next. The runner answers over HTTP: GET /runner/handoffs[?cwd=], POST /runner/handoffs/init.
 * Pure helpers here so they can be tested without a browser.
 */

export interface HandoffResponse {
  projects: HandoffProject[];
  /** Conversations that changed files, and how many wrote their own record. */
  conversations?: { sessions: number; wrote: number };
}

/** Last part of a folder path, for either slash. */
export function projectName(root: string): string {
  const parts = root.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? root;
}

/** "기록 12건 · 3명 · 남은 일 5개" for one project. */
export function projectSummary(p: HandoffProject): string {
  if (p.entries.length === 0) return "아직 기록 없음";
  const authors = new Set(p.entries.map((h) => h.author)).size;
  const open = p.entries.reduce((n, h) => n + h.next.length, 0);
  return [`기록 ${p.entries.length}건`, authors > 1 ? `${authors}명` : null, open > 0 ? `남은 일 ${open}개` : null].filter(Boolean).join(" · ");
}

export const HANDOFF_SECTIONS: Array<{ key: "done" | "decisions" | "failed" | "next" | "cautions" | "closed"; label: string }> = [
  { key: "done", label: "한 일" },
  { key: "decisions", label: "결정과 이유" },
  { key: "failed", label: "실패한 시도" },
  { key: "next", label: "남은 일" },
  { key: "cautions", label: "주의" },
  { key: "closed", label: "끝낸 남은 일" },
];

/** What a collapsed row shows under the title: the open work if any, else what was done. */
export function preview(h: Handoff): string {
  if (h.next.length) return h.next.join(" / ");
  return h.done[0] ?? h.decisions[0] ?? "";
}

/** An instruction that picks up what a record left open, with the cautions it carried. */
export function continuePrompt(h: Handoff): string {
  const lines = [`"${h.title}" 작업에서 남은 일을 이어서 한다.`, "", "남은 일:", ...h.next.map((n) => `- ${n}`)];
  if (h.cautions.length) lines.push("", "주의:", ...h.cautions.map((c) => `- ${c}`));
  return lines.join("\n");
}

/** Absolute folder a record's session worked in. */
export function recordFolder(root: string, h: Handoff): string {
  if (!h.folder) return root;
  const sep = root.includes("\\") ? "\\" : "/";
  return `${root.replace(/[\\/]+$/, "")}${sep}${h.folder.split("/").join(sep)}`;
}

export interface AuthorWork {
  author: string;
  /** Open items across this person's records, same text counted once. */
  open: number;
  records: number;
  lastAt: number;
}

/** Open items of one person, newest record first, the same text only once. */
export function openWork(entries: Handoff[], author: string): Array<{ item: string; from: Handoff }> {
  const seen = new Set<string>();
  const out: Array<{ item: string; from: Handoff }> = [];
  for (const h of [...entries].sort((a, b) => b.at - a.at)) {
    if (h.author !== author) continue;
    for (const item of h.next) {
      if (seen.has(item)) continue;
      seen.add(item);
      out.push({ item, from: h });
    }
  }
  return out;
}

/** People who left records in a project, most recently active first. */
export function authorsOf(entries: Handoff[]): AuthorWork[] {
  const by = new Map<string, AuthorWork>();
  for (const h of entries) {
    const a = by.get(h.author) ?? { author: h.author, open: 0, records: 0, lastAt: 0 };
    a.records += 1;
    a.lastAt = Math.max(a.lastAt, h.at);
    by.set(h.author, a);
  }
  for (const a of by.values()) a.open = openWork(entries, a.author).length;
  return [...by.values()].sort((a, b) => b.lastAt - a.lastAt);
}

/**
 * An instruction for taking over everything one person left open (they are away). A later record
 * may already have finished an item, so the instruction starts by checking each one.
 */
export function takeoverPrompt(author: string, entries: Handoff[]): string {
  const work = openWork(entries, author);
  const cautions = [...new Set(entries.filter((h) => h.author === author).flatMap((h) => h.cautions))].slice(0, 12);
  const lines = [
    `${author}이(가) 자리를 비워, 인계 기록에 남긴 일을 이어받는다.`,
    "",
    "할 일:",
    "1. 아래 항목마다 이미 끝났는지 코드와 최근 인계 기록으로 먼저 확인한다. 끝난 항목은 건드리지 않고 보고에만 적는다.",
    "2. 남아 있는 항목을 위에서부터 처리한다. 판단이 필요한 항목은 하지 말고 남은 일로 다시 적는다.",
    "",
    "남긴 일:",
    ...work.map((w) => `- ${w.item} (${w.from.title})`),
  ];
  if (cautions.length) lines.push("", `${author}이(가) 남긴 주의:`, ...cautions.map((c) => `- ${c}`));
  return lines.join("\n");
}
