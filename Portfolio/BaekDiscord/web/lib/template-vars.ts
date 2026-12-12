/**
 * Template blanks in the browser: `{{이름}}` or `{{이름|기본값}}`, built-ins 오늘 and 폴더.
 * Same rules as runner/src/teamwork.ts fillTemplate (the runner lists the blanks as TaskTemplate.vars).
 */
const VAR_RE = /\{\{\s*([\p{L}\p{N}_ -]{1,30}?)\s*(?:\|([^}]{0,200}))?\}\}/gu;

export function fillTemplate(text: string, values: Record<string, string>, ctx: { folder?: string; now?: number } = {}): string {
  const folder = ctx.folder ? (ctx.folder.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "") : "";
  const builtin: Record<string, string> = { 오늘: new Date(ctx.now ?? Date.now()).toISOString().slice(0, 10), 폴더: folder };
  return text.replace(VAR_RE, (all, raw: string, d: string | undefined) => {
    const name = raw.trim();
    const v = values[name]?.trim() || builtin[name] || d?.trim();
    return v ? v : all;
  });
}

/** Blanks still unfilled in a text (to warn before starting). */
export function openBlanks(text: string): string[] {
  return [...new Set([...text.matchAll(VAR_RE)].map((m) => m[1].trim()))];
}
