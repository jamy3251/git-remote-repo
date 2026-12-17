import fs from "node:fs";
import path from "node:path";
import { git } from "./snapshot.js";

/**
 * What the project's documents say that is no longer there: files, links, headings, npm scripts and
 * environment variables. Read by machine, no AI. Each finding is a candidate, because a document may
 * also describe the past or a plan, so records of the past (change logs, dated notes) are left out.
 */
export interface DocFinding {
  file: string;
  line: number;
  kind: "link" | "anchor" | "path" | "script" | "env";
  what: string;
  text: string;
  /** A file of the same name elsewhere: it probably moved there. */
  maybe: string | null;
}
export interface DocCheck {
  at: number;
  docs: number;
  /** Documents left out because they record the past. */
  skipped: number;
  findings: DocFinding[];
  total: number;
}

const MAX_DOCS = 400;
const MAX_FINDINGS = 300;
const MAX_CODE = 4000;
const HISTORY_RE = /(^|\/)(changelog|history|decisions?|todos?|handoff)[^/]*\.md$|(^|\/)(\.devhub|archive|handoffs|minutes|research|designs)\/|\d{4}-\d{2}-\d{2}[^/]*\.md$/i;
const CODE_RE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|dart|cs|cpp|c|h|rb|php|sh|ps1|bat|cmd|ya?ml|toml|json|gradle|env[\w.]*|example)$|(^|\/)(Dockerfile|\.env[\w.]*)$/i;
const PATH_RE = /^(?:\.{1,2}\/)?[\w@.()[\]가-힣-]+(?:\/[\w@.()[\]가-힣-]+)+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|dart|cs|cpp|h|css|html|md|json|ya?ml|toml|sh|ps1|bat|cmd|sql)$/;
/** A line that says a thing is gone, planned or an example is not a mistake. */
const NOT_NOW_RE = /지웠|지움|삭제|없앴|없어|옮겼|예전|예정|만들 |새 파일|나중|removed|deleted|deprecated|planned|e\.g\.|예:|예시|\(new\)/i;

/** The id GitHub gives a heading. */
export function anchorOf(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}
export function anchorsIn(md: string): Set<string> {
  const out = new Set<string>();
  let code = false;
  for (const line of md.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) code = !code;
    const h = !code && /^#{1,6}\s+(.+?)\s*#*$/.exec(line);
    if (h) {
      const a = anchorOf(h[1]);
      let n = a;
      for (let i = 1; out.has(n); i++) n = `${a}-${i}`;
      out.add(n);
    }
    for (const m of line.matchAll(/\b(?:id|name)="([^"]+)"/g)) out.add(m[1].toLowerCase());
  }
  return out;
}

const read = (f: string): string => {
  try {
    return fs.statSync(f).size > 1_000_000 ? "" : fs.readFileSync(f, "utf8");
  } catch {
    return "";
  }
};

export function checkDocs(root: string, now = Date.now()): DocCheck {
  const ls = git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  const listed = ls.ok ? ls.out.split("\0").filter(Boolean) : [];
  // Git lists a file that was deleted but not committed yet.
  const files = [...new Set(listed)].filter((f) => fs.existsSync(path.join(root, f)));
  const all = files.filter((f) => /\.(md|markdown)$/i.test(f));
  const docs = all.filter((f) => !HISTORY_RE.test(f)).slice(0, MAX_DOCS);
  const byName = new Map<string, string[]>();
  for (const f of files) {
    const n = f.split("/").pop()!.toLowerCase();
    byName.set(n, [...(byName.get(n) ?? []), f]);
  }
  const scripts = new Set<string>();
  for (const f of files.filter((x) => /(^|\/)package\.json$/.test(x)))
    try {
      for (const s of Object.keys((JSON.parse(read(path.join(root, f))) as { scripts?: object }).scripts ?? {})) scripts.add(s);
    } catch {
      /* not JSON */
    }
  const names = new Set<string>();
  for (const f of files.filter((x) => CODE_RE.test(x)).slice(0, MAX_CODE)) for (const m of read(path.join(root, f)).matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g)) names.add(m[0]);
  // Only names that look like this project's own settings: another tool's variables are not ours to check.
  const prefixes = new Map<string, number>();
  for (const n of names) prefixes.set(n.split("_")[0], (prefixes.get(n.split("_")[0]) ?? 0) + 1);

  const anchors = new Map<string, Set<string>>();
  const findings: DocFinding[] = [];
  for (const doc of docs) {
    const md = read(path.join(root, doc));
    const dir = path.dirname(path.join(root, doc));
    let code = false;
    const seen = new Set<string>();
    md.split(/\r?\n/).forEach((line, i) => {
      if (/^\s*(```|~~~)/.test(line)) {
        code = !code;
        return;
      }
      const add = (kind: DocFinding["kind"], what: string) => {
        if (seen.has(kind + what) || NOT_NOW_RE.test(line)) return;
        seen.add(kind + what);
        const same = kind === "path" || kind === "link" ? (byName.get(what.split("#")[0].split("/").pop()!.toLowerCase()) ?? []) : [];
        findings.push({ file: doc, line: i + 1, kind, what: what.slice(0, 200), text: line.trim().slice(0, 240), maybe: same.length === 1 ? same[0] : null });
      };
      for (const m of line.matchAll(/\bnpm run (?:-s |--silent )?([a-z][\w:.-]*)/gi)) if (scripts.size && !scripts.has(m[1].replace(/[.:]+$/, ""))) add("script", m[1]);
      if (code) return;
      const bare = line.replace(/`[^`]*`/g, "");
      for (const m of bare.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
        if (/^([a-z][a-z0-9+.-]*:|\/)/i.test(m[1])) continue;
        let target = m[1];
        try {
          target = decodeURIComponent(target);
        } catch {
          /* keep as written */
        }
        const [p, hash] = target.split("#");
        const file = p ? path.resolve(dir, p.split("?")[0]) : path.join(root, doc);
        if (!fs.existsSync(file)) add("link", target);
        else if (hash && /\.(md|markdown)$/i.test(file)) {
          if (!anchors.has(file)) anchors.set(file, anchorsIn(read(file)));
          if (!anchors.get(file)!.has(hash.toLowerCase())) add("anchor", target);
        }
      }
      for (const m of line.matchAll(/`([^`]+)`/g)) {
        const t = m[1].trim();
        const p = t.replace(/:\d+(?:[-:]\d+)?$/, "");
        // Dot folders (.devhub, .data, .claude) hold files that appear only when the program runs.
        if (PATH_RE.test(p) && !/(^|\/)\.(?!\.?\/|github\/)[^/]+\//.test(p)) {
          const tail = p.replace(/^(\.{1,2}\/)+/, "");
          const there = fs.existsSync(path.resolve(dir, p)) || fs.existsSync(path.resolve(root, tail)) || (byName.get(tail.split("/").pop()!.toLowerCase()) ?? []).some((f) => f.endsWith(`/${tail}`));
          if (!there) add("path", p);
        }
        for (const e of t.matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g)) if (!names.has(e[0]) && !t.includes(`${e[0]}*`) && (prefixes.get(e[0].split("_")[0]) ?? 0) >= 3) add("env", e[0]);
      }
    });
  }
  return { at: now, docs: docs.length, skipped: all.length - docs.length, findings: findings.slice(0, MAX_FINDINGS), total: findings.length };
}
