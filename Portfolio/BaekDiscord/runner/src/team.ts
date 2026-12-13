import fs from "node:fs";
import path from "node:path";
import type { ChangeReport, CrewBoard, DuetCheckpoint, DuetErrand, InboxItem, MemoryEntry, OnboardingPack, StoryChapter, StoryNode, StoryReport, TeamArea, TeamMember } from "./protocol.js";
import type { Brain } from "./supervisor/brain.js";
import { RunnerError } from "./errors.js";
import { redactSecrets } from "./security.js";
import { writeJsonAtomic } from "./store/files.js";
import type { GovernancePolicy } from "./governance.js";

/**
 * The team of a project and bringing a new person in. Members live in `.devhub/team.json` (shared through git,
 * so every runner sees the same team). For a person who joins, the control AI puts together what they need on
 * day one from what DevHub already keeps: where the work stands now, what was done so far, a map of the code
 * with who knows each part, the rules, a buddy and first tasks that fit their role. The same map tells each
 * change report who should review it.
 */

export const TEAM_FILE = path.join(".devhub", "team.json");
export const ONBOARD_DIR = path.join(".devhub", "onboarding");

export function readTeam(root: string): TeamMember[] {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, TEAM_FILE), "utf8")) as { members?: unknown };
    return Array.isArray(raw.members) ? raw.members.filter((m): m is TeamMember => !!m && typeof m === "object" && typeof (m as TeamMember).name === "string") : [];
  } catch {
    return [];
  }
}

function writeTeam(root: string, members: TeamMember[]): void {
  writeJsonAtomic(path.join(root, TEAM_FILE), { members });
}

export function slugOf(name: string): string {
  const s = name
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return s.slice(0, 40) || "member";
}

const list = (v: unknown, n = 12, len = 40) =>
  (Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,\n]/) : [])
    .map((x) => String(x).trim().slice(0, len))
    .filter(Boolean)
    .slice(0, n);

export interface AddMember {
  name: string;
  role?: string;
  skills?: unknown;
  aliases?: unknown;
  focus?: string;
  hoursPerWeek?: number | null;
  buddy?: string | null;
}

export function addMember(root: string, input: AddMember, by: string, now = Date.now()): TeamMember {
  const name = input.name?.trim().slice(0, 60);
  if (!name) throw new RunnerError("bad_request", "이름을 쓰세요");
  const members = readTeam(root);
  const id = slugOf(name);
  const old = members.find((m) => m.id === id);
  const m: TeamMember = {
    id,
    name,
    aliases: [...new Set([name, ...list(input.aliases)])],
    role: (input.role ?? old?.role ?? "").trim().slice(0, 60),
    skills: input.skills !== undefined ? list(input.skills) : (old?.skills ?? []),
    focus: (input.focus ?? old?.focus ?? "").trim().slice(0, 500),
    hoursPerWeek: typeof input.hoursPerWeek === "number" && input.hoursPerWeek > 0 ? Math.min(80, Math.round(input.hoursPerWeek)) : (old?.hoursPerWeek ?? null),
    buddy: input.buddy?.trim().slice(0, 60) || old?.buddy || null,
    joinedAt: old?.joinedAt ?? now,
    addedBy: old?.addedBy ?? by,
    manual: old?.manual ?? {},
  };
  writeTeam(root, [...members.filter((x) => x.id !== id), m]);
  return m;
}

export function removeMember(root: string, id: string): void {
  const members = readTeam(root);
  if (!members.some((m) => m.id === id)) throw new RunnerError("not_found", "그 팀원이 없습니다");
  writeTeam(
    root,
    members.filter((m) => m.id !== id),
  );
}

/** A step only the person can confirm (read the guide, talked with the buddy). */
export function markStep(root: string, id: string, step: string, done: boolean, now = Date.now()): TeamMember {
  const members = readTeam(root);
  const m = members.find((x) => x.id === id);
  if (!m) throw new RunnerError("not_found", "그 팀원이 없습니다");
  if (!MANUAL_STEPS.includes(step)) throw new RunnerError("bad_request", "직접 표시하는 단계가 아닙니다");
  m.manual = { ...m.manual, [step]: done ? now : null };
  writeTeam(root, members);
  return m;
}

export const MANUAL_STEPS = ["guide", "buddy"];

/* ---------- Who knows which part ---------- */

/** Words in a role or skill that point at a field (fields come from story.ts FIELD_RULES). */
const ROLE_FIELDS: Array<{ re: RegExp; fields: RegExp }> = [
  { re: /프론트|front|웹|web|화면|ui|ux|react|next|css|디자인|design/i, fields: /웹|화면|UI|디자인|프런트|프론트/i },
  { re: /백엔드|back|서버|server|api|db|데이터베이스|node|러너|runner/i, fields: /서버|러너|API|데이터|저장|프로토콜/i },
  { re: /모바일|mobile|android|ios|앱|flutter|kotlin|swift/i, fields: /앱|안드로이드|모바일/i },
  { re: /테스트|test|qa|품질/i, fields: /테스트|시험/i },
  { re: /인프라|infra|devops|배포|deploy|ci|docker/i, fields: /배포|설정|CI|인프라|빌드/i },
  { re: /ai|ml|모델|llm|데이터 ?과학|data/i, fields: /AI|관제|모델|조사|지식/i },
  { re: /기획|pm|product|문서|docs|writer/i, fields: /문서|기획|설계/i },
];

function wantsField(member: Pick<TeamMember, "role" | "skills" | "focus">, field: string, module: string): boolean {
  const text = [member.role, ...member.skills, member.focus].join(" ");
  if (!text.trim()) return false;
  if (ROLE_FIELDS.some((r) => r.re.test(text) && r.fields.test(field))) return true;
  // A word of the focus or skills that names the folder itself ("결제", "runner", "office").
  const words = text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
  const mod = module.toLowerCase();
  return words.some((w) => mod.includes(w));
}

const isTeam = (who: string, team: TeamMember[]) => team.find((m) => m.aliases.some((a) => a.toLowerCase() === who.toLowerCase()));

/** The project's folders with who did the most there: team members first, then anyone else (people, not AIs). */
export function areasOf(tree: StoryNode, team: TeamMember[], member: Pick<TeamMember, "role" | "skills" | "focus"> | null = null): TeamArea[] {
  const out: TeamArea[] = [];
  for (const field of tree.children) {
    for (const mod of field.children.filter((c) => c.kind === "module")) {
      const people = mod.shares.filter((s) => s.kind === "person").sort((a, b) => b.added + b.removed - (a.added + a.removed) || b.commits - a.commits);
      const named = people.map((p) => ({ ...p, member: isTeam(p.who, team) }));
      const owner = named.find((p) => p.member) ?? named[0] ?? null;
      const files = [...mod.children]
        .filter((f) => f.kind === "file")
        .sort((a, b) => (b.last ?? 0) - (a.last ?? 0) || b.lines - a.lines)
        .slice(0, 5)
        .map((f) => `${mod.label}/${f.label}`);
      out.push({
        field: field.label,
        module: mod.label,
        owner: owner ? (owner.member?.name ?? owner.who) : null,
        people: named.slice(0, 4).map((p) => p.member?.name ?? p.who),
        commits: mod.commits,
        lines: mod.lines,
        last: mod.last,
        withAi: mod.shares.filter((s) => s.kind === "ai").reduce((n, s) => n + s.commits, 0),
        match: member ? wantsField(member, field.label, mod.label) : false,
        files,
      });
    }
  }
  return out.sort((a, b) => Number(b.match) - Number(a.match) || (b.last ?? 0) - (a.last ?? 0));
}

/** Who should read a change: the people who know the folders it touches, never its author. */
export function reviewersFor(files: string[], areas: TeamArea[], author: string, team: TeamMember[], max = 2): string[] {
  const me = isTeam(author, team)?.name ?? author;
  const score = new Map<string, number>();
  for (const f of files) {
    const p = f.replace(/\\/g, "/");
    // The deepest folder that holds the file.
    const a = areas.filter((x) => p === x.module || p.startsWith(`${x.module}/`)).sort((x, y) => y.module.length - x.module.length)[0];
    if (!a) continue;
    for (const [i, who] of a.people.entries()) {
      if (who === me || !team.some((m) => m.name === who)) continue;
      score.set(who, (score.get(who) ?? 0) + (a.people.length - i));
    }
  }
  return [...score.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([w]) => w);
}

/* ---------- The pack for a person who joins ---------- */

export interface PackFacts {
  root: string;
  member: TeamMember;
  team: TeamMember[];
  story: StoryReport;
  board: CrewBoard | null;
  errands: DuetErrand[];
  checkpoints: DuetCheckpoint[];
  inbox: InboxItem[];
  reports: ChangeReport[];
  memory: MemoryEntry[];
  decisions: string[];
  handoffs: Array<{ title: string; author: string; at: number; to?: string[] }>;
  policy: GovernancePolicy;
  running: Array<{ name: string; goal: string | null; state: string }>;
  /** When the person's first commit landed in this folder, if any. */
  firstCommitAt: number | null;
  now?: number;
}

const DAY = 86_400_000;

export function buildPack(f: PackFacts): Omit<OnboardingPack, "guide" | "by"> {
  const now = f.now ?? Date.now();
  const areas = areasOf(f.story.tree, f.team, f.member);
  const mine = (who: string) => f.member.aliases.some((a) => a.toLowerCase() === who.toLowerCase());
  const others = f.team.filter((m) => m.id !== f.member.id);
  // Buddy: the person named, else the team member who knows the person's areas best.
  const matched = areas.filter((a) => a.match);
  const buddyVotes = new Map<string, number>();
  for (const a of matched.length ? matched : areas.slice(0, 5)) if (a.owner && others.some((m) => m.name === a.owner)) buddyVotes.set(a.owner, (buddyVotes.get(a.owner) ?? 0) + a.lines);
  const buddy = f.member.buddy ?? [...buddyVotes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? others[0]?.name ?? null;

  const recent = f.reports.filter((r) => now - r.createdAt < 14 * DAY);
  const progress: OnboardingPack["progress"] = {
    goal: f.board?.goal || null,
    tasks: (f.board?.tasks ?? []).map((t) => ({ title: t.title, status: t.status, who: t.by ?? t.assignee })),
    errands: f.errands.filter((e) => e.state !== "done" && e.state !== "stopped").map((e) => ({ goal: e.goal, state: e.state, done: e.tasks.done, total: e.tasks.total })),
    waiting: f.checkpoints.filter((c) => !c.resolvedAt && c.kind !== "done").map((c) => c.title),
    inbox: f.inbox.length,
    running: f.running,
    recentReports: recent.slice(0, 8).map((r) => ({ title: r.title, author: r.author, status: r.status, at: r.createdAt })),
  };
  const s = f.story.summary;
  const history: OnboardingPack["history"] = {
    // The project's start, not the person's (who may have no commits yet).
    since: f.story.tree.first ?? s.first,
    commits: s.commits,
    people: f.story.people.filter((p) => p.kind === "person").map((p) => p.who).slice(0, 8),
    aiShare: s.commits ? Math.round((s.withAi / s.commits) * 100) : 0,
    chapters: f.story.chapters.slice(-6).map((c: StoryChapter) => ({ title: c.title, from: c.from, to: c.to, text: c.text.slice(0, 400) })),
    decisions: [...f.memory.filter((m) => m.state === "confirmed" && (m.kind === "decision" || m.kind === "rule")).map((m) => `${m.kind === "rule" ? "규칙" : "결정"} · ${m.text}`), ...f.decisions].slice(0, 12),
    openHandoffs: f.handoffs.slice(0, 6).map((h) => ({ title: h.title, author: h.author, at: h.at, forMe: (h.to ?? []).some(mine) })),
  };
  const rules: string[] = [
    `변경은 보고서로 읽고 사람 ${f.policy.requiredApprovals}명이 동의해야 커밋합니다${f.policy.protectedPaths.length ? ` (보호 경로 ${f.policy.protectedPaths.slice(0, 4).join(", ")}는 ${f.policy.protectedApprovals}명)` : ""}.`,
    f.policy.aiOwnerCanApprove ? "AI에게 맡긴 사람도 그 AI의 변경에 동의할 수 있습니다." : "AI에게 맡긴 사람은 그 AI의 변경에 동의할 수 없고, 다른 사람이 동의해야 합니다.",
    ...f.memory.filter((m) => m.state === "confirmed" && m.kind === "rule").map((m) => m.text).slice(0, 8),
  ];

  // First work: small and safe, in the person's areas when there are any.
  const inArea = (files: string[]) => files.some((file) => matched.some((a) => file.replace(/\\/g, "/").startsWith(`${a.module}/`)));
  const first: OnboardingPack["firstTasks"] = [];
  for (const it of f.inbox) {
    const files = it.report.files.map((x) => x.path);
    if (mine(it.report.author)) continue;
    if (it.lane === "quick" || inArea(files)) first.push({ kind: "review", title: `검토해 보기: ${it.report.title}`, why: inArea(files) ? "맡을 영역의 변경이라 코드를 읽으며 익히기 좋습니다" : "작고 안전한 변경이라 검토 흐름을 익히기 좋습니다", ref: it.report.id });
    if (first.length >= 3) break;
  }
  for (const t of f.board?.tasks ?? []) {
    if (t.status !== "todo" || t.risk === "high") continue;
    first.push({ kind: "task", title: t.title, why: `작업판에서 아직 아무도 시작하지 않은 ${t.risk === "low" ? "위험 낮은 " : ""}일입니다`, ref: t.id });
    if (first.length >= 5) break;
  }
  for (const a of matched.slice(0, 2)) first.push({ kind: "read", title: `${a.module} 읽기 (${a.files.slice(0, 2).join(", ") || "최근 파일"})`, why: `${a.owner ? `${a.owner}님이 가장 많이 다룬 곳` : "맡을 영역"}입니다. 모르는 것은 ${a.owner ?? buddy ?? "팀"}에게 물으세요`, ref: a.module });

  const checklist = checklistOf(f);
  return { root: f.root, project: path.basename(f.root), member: f.member, builtAt: now, buddy, progress, history, areas: areas.slice(0, 24), rules, firstTasks: first.slice(0, 6), checklist };
}

/** Steps of joining; most are seen in the records, two the person marks. */
export function checklistOf(f: Pick<PackFacts, "member" | "reports" | "firstCommitAt">): OnboardingPack["checklist"] {
  const mine = (who: string) => f.member.aliases.some((a) => a.toLowerCase() === who.toLowerCase());
  const wrote = f.reports.filter((r) => mine(r.author)).sort((a, b) => a.createdAt - b.createdAt)[0];
  const reviewed = f.reports.flatMap((r) => r.reviews.filter((v) => v.kind === "person" && mine(v.by))).sort((a, b) => a.at - b.at)[0];
  const m = f.member.manual ?? {};
  return [
    { id: "guide", label: "안내와 지도를 읽음", done: m.guide ?? null, manual: true },
    { id: "buddy", label: "버디와 처음 이야기함", done: m.buddy ?? null, manual: true },
    { id: "review", label: "다른 사람의 변경을 처음 검토함", done: reviewed?.at ?? null, manual: false },
    { id: "report", label: "처음으로 AI에게 맡기고 보고서를 받음", done: wrote?.createdAt ?? null, manual: false },
    { id: "commit", label: "첫 커밋이 들어감", done: f.firstCommitAt, manual: false },
  ];
}

export const GUIDE_SYSTEM = `너는 개발팀의 관제 AI다. 새로 합류한 한 사람이 첫날 무엇을 알고 무엇부터 하면 되는지 안내문을 쓴다.
- 주어진 사실(JSON)만 쓴다. 없는 기능·결정·사람을 지어내지 않는다. 모르면 "기록에 없음"이라고 쓴다.
- 읽는 사람(member.name)에게 직접 말한다: "○○님", "~합니다", "~하세요". "~다"로 끝내지 않는다. 이 지시문을 옮겨 쓰지 않는다.
- 각 절은 "- "로 시작하는 줄 2~5개. 파일·폴더·사람 이름은 사실에 있는 그대로 쓴다. 과장·칭찬·이모지 금지.
- 예: "- 지금은 결제 붙이기가 진행 중이고 3개 중 1개가 끝났습니다." "- web/app은 민수님이 가장 잘 압니다. 막히면 먼저 물어보세요."
- 아래 마크다운 형식 그대로.
## 지금 어디까지 왔나
## 지금까지 한 일
## 당신이 맡을 곳
## 첫 주에 할 일
## 물어볼 사람
## 꼭 지킬 것`;

export async function writeGuide(brain: Brain | null, pack: Omit<OnboardingPack, "guide" | "by">): Promise<{ guide: string; by: "ai" | "heuristic" }> {
  const plain = heuristicGuide(pack);
  if (!brain || brain.kind === "heuristic") return { guide: plain, by: "heuristic" };
  const facts = {
    project: pack.project,
    member: { name: pack.member.name, role: pack.member.role, skills: pack.member.skills, focus: pack.member.focus, hoursPerWeek: pack.member.hoursPerWeek },
    buddy: pack.buddy,
    progress: pack.progress,
    history: pack.history,
    areas: pack.areas.slice(0, 12).map((a) => ({ module: a.module, field: a.field, owner: a.owner, people: a.people, match: a.match, files: a.files.slice(0, 3) })),
    rules: pack.rules,
    firstTasks: pack.firstTasks,
  };
  try {
    const text = await brain.complete(GUIDE_SYSTEM, [{ role: "user", content: redactSecrets(JSON.stringify(facts)).slice(0, 24_000) }]);
    const clean = text ? dropEchoes(text) : "";
    if (clean && guideOk(clean)) return { guide: clean, by: "ai" };
  } catch {
    /* plain guide below */
  }
  return { guide: plain, by: "heuristic" };
}

/** Lines where a small model repeats its own instructions back. */
const ECHO = /이모지|과장|칭찬|지어내|지시문|기록에 없는 다른 사람/;
export function dropEchoes(text: string): string {
  return text
    .split("\n")
    .filter((l) => !(l.trim().startsWith("-") && ECHO.test(l)))
    .join("\n")
    .trim();
}

/** The written guide has most sections and speaks to the person (not "~다" prose). */
export function guideOk(text: string): boolean {
  const heads = (text.match(/^## /gm) ?? []).length;
  const lines = text.split("\n").map((l) => l.replace(/^[-*]\s*/, "").trim()).filter((l) => l && !l.startsWith("#"));
  const plain = lines.filter((l) => /(?:다|이다|한다|있다|없다)\.?$/.test(l) && !/니다\.?$/.test(l)).length;
  return heads >= 4 && plain <= Math.floor(lines.length / 3);
}

const day = (t: number | null) => (t ? new Date(t).toISOString().slice(0, 10) : "?");

export function heuristicGuide(p: Omit<OnboardingPack, "guide" | "by">): string {
  const L: string[] = [];
  L.push("## 지금 어디까지 왔나");
  if (p.progress.goal) L.push(`- 작업판 목표: ${p.progress.goal} (${p.progress.tasks.filter((t) => t.status === "done").length}/${p.progress.tasks.length} 끝)`);
  for (const e of p.progress.errands) L.push(`- 맡겨 둔 일: ${e.goal.slice(0, 80)} (${e.done}/${e.total})`);
  if (p.progress.waiting.length) L.push(`- 사람 확인을 기다리는 것 ${p.progress.waiting.length}개: ${p.progress.waiting.slice(0, 3).join(" / ")}`);
  L.push(`- 결재함 ${p.progress.inbox}건, 지금 도는 세션 ${p.progress.running.length}개`);
  L.push("", "## 지금까지 한 일");
  L.push(`- ${day(p.history.since)}부터 커밋 ${p.history.commits}개, 함께한 사람 ${p.history.people.join(", ") || "기록에 없음"}, AI와 함께 쓴 커밋 ${p.history.aiShare}%`);
  for (const c of p.history.chapters.slice(-4)) L.push(`- ${c.title}`);
  for (const d of p.history.decisions.slice(0, 4)) L.push(`- ${d}`);
  L.push("", "## 당신이 맡을 곳");
  const m = p.areas.filter((a) => a.match);
  if (!m.length) L.push("- 역할·관심사에 맞는 폴더를 찾지 못했습니다. 버디와 정하세요");
  for (const a of m.slice(0, 5)) L.push(`- ${a.module} (${a.field}) · 잘 아는 사람 ${a.owner ?? "기록에 없음"} · 먼저 볼 파일 ${a.files.slice(0, 2).join(", ") || "-"}`);
  L.push("", "## 첫 주에 할 일");
  for (const t of p.firstTasks) L.push(`- ${t.title}: ${t.why}`);
  if (!p.firstTasks.length) L.push("- 버디와 첫 작업을 고르세요");
  L.push("", "## 물어볼 사람");
  L.push(`- 버디: ${p.buddy ?? "정해지지 않음"}`);
  for (const a of p.areas.slice(0, 4)) if (a.owner) L.push(`- ${a.module}: ${a.owner}`);
  L.push("", "## 꼭 지킬 것");
  for (const r of p.rules) L.push(`- ${r}`);
  return L.join("\n");
}

export function packMarkdown(p: OnboardingPack): string {
  return [
    `# ${p.member.name}님 합류 안내 · ${p.project}`,
    "",
    `역할 ${p.member.role || "-"} · 버디 ${p.buddy ?? "-"} · 만든 날 ${day(p.builtAt)} · ${p.by === "ai" ? "관제 AI가 기록을 보고 씀" : "기록을 그대로 정리함"}`,
    "",
    p.guide,
    "",
    "## 코드 지도",
    "| 폴더 | 분야 | 잘 아는 사람 | 최근 | 먼저 볼 파일 |",
    "|---|---|---|---|---|",
    ...p.areas.slice(0, 16).map((a) => `| ${a.match ? "**" : ""}${a.module}${a.match ? "**" : ""} | ${a.field} | ${a.people.join(", ") || "-"} | ${day(a.last)} | ${a.files.slice(0, 2).join(", ")} |`),
    "",
    "## 합류 체크리스트",
    ...p.checklist.map((c) => `- [${c.done ? "x" : " "}] ${c.label}`),
    "",
  ].join("\n");
}

export function savePack(root: string, p: OnboardingPack): string {
  const file = path.join(root, ONBOARD_DIR, `${p.member.id}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, packMarkdown(p), "utf8");
  return file;
}

/** One message for the team when someone joins. */
export function joinNotice(p: Pick<OnboardingPack, "project" | "member" | "buddy" | "areas">): string {
  const where = p.areas.filter((a) => a.match).slice(0, 3).map((a) => a.module);
  return `${p.project}: ${p.member.name}님 합류${p.member.role ? ` (${p.member.role})` : ""}. ${where.length ? `맡을 곳 ${where.join(", ")}. ` : ""}버디 ${p.buddy ?? "미정"}.`;
}

/** Fits Discord (2000) and Telegram: whole lines only, then where the full guide is. */
export const PERSONAL_MAX = 1850;

/** The guide for the person themself: what to do first, who to ask, where the rest is. */
export function personalNote(p: OnboardingPack, max = PERSONAL_MAX): string {
  const tail = `전체 안내: 저장소의 .devhub/onboarding/${p.member.id}.md`;
  const lines = [
    `${p.member.name}님, ${p.project}에 오신 걸 환영합니다. 버디는 ${p.buddy ?? "아직 미정"}입니다.`,
    "",
    ...p.guide.split("\n").filter((l, i, a) => l.trim() || (i > 0 && a[i - 1].trim())),
  ];
  if (p.firstTasks.length) lines.push("", "## 첫 할 일", ...p.firstTasks.slice(0, 4).map((t) => `- ${t.title}`));
  const out: string[] = [];
  let len = tail.length + 2;
  for (const l of lines) {
    if (len + l.length + 1 > max) {
      out.push("…");
      break;
    }
    out.push(l);
    len += l.length + 1;
  }
  return [...out, "", tail].join("\n");
}

/* ---------- The desk the runner keeps: members, packs, reviewers ---------- */

export interface TeamDeskDeps {
  brain: Brain | null;
  /** History of the folder seen as this person (story.ts), with its commits. */
  story: (root: string, person: string | null, aliases: string[]) => { report: StoryReport; commits: Array<{ author: string; at: number; coAuthors: Array<{ who: string }> }> };
  board: (root: string) => CrewBoard | null;
  duet: (root: string) => { errands: DuetErrand[]; checkpoints: DuetCheckpoint[] };
  inbox: (root: string) => InboxItem[];
  reports: (root: string) => ChangeReport[];
  memory: (root: string) => MemoryEntry[];
  decisions: (root: string) => string[];
  handoffs: (root: string) => PackFacts["handoffs"];
  policy: (root: string) => GovernancePolicy;
  running: (root: string) => PackFacts["running"];
  notify: (text: string) => void;
  /** Send to the person themself; resolves to the channels it reached (none when no contact is set). */
  tell?: (root: string, member: TeamMember, text: string) => Promise<string[]>;
  log: (level: "info" | "action" | "warn" | "error", text: string) => void;
  now?: () => number;
}

export class TeamDesk {
  private packs = new Map<string, OnboardingPack>();
  private writing = new Set<string>();

  constructor(private d: TeamDeskDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  members(root: string): TeamMember[] {
    return readTeam(root);
  }

  /** The project's map with no one in particular in mind. */
  areas(root: string): TeamArea[] {
    try {
      return areasOf(this.d.story(root, null, []).report.tree, readTeam(root));
    } catch {
      return [];
    }
  }

  /** Who should read a change to these files. Empty when the project has no team list. */
  reviewers(root: string, files: string[], author: string): string[] {
    const team = readTeam(root);
    if (team.length < 2) return [];
    return reviewersFor(files, this.areas(root), author, team);
  }

  /** Add (or update) a person. The pack is written in the background and the team told. */
  add(root: string, input: AddMember, by: string): TeamMember {
    const m = addMember(root, input, by, this.now());
    this.packs.delete(`${root}#${m.id}`);
    this.d.log("action", `팀원 추가: ${m.name} (${path.basename(root)})`);
    void this.write(root, m.id).then(
      async (p) => {
        const sent = await this.sendTo(root, p).catch(() => [] as string[]);
        this.d.notify(joinNotice(p) + (sent.length ? " 안내는 본인에게도 보냈습니다." : ""));
      },
      (e: Error) => this.d.log("warn", `합류 안내 만들기 실패: ${e.message.slice(0, 160)}`),
    );
    return m;
  }

  remove(root: string, id: string): void {
    removeMember(root, id);
    this.packs.delete(`${root}#${id}`);
  }

  step(root: string, id: string, step: string, done: boolean): OnboardingPack {
    markStep(root, id, step, done, this.now());
    const key = `${root}#${id}`;
    const old = this.packs.get(key);
    const fresh = this.pack(root, id, true);
    // Marking a step does not throw away a written guide.
    if (old?.by === "ai") {
      const kept = { ...fresh, guide: old.guide, by: old.by };
      this.packs.set(key, kept);
      return kept;
    }
    return fresh;
  }

  writingFor(root: string, id: string): boolean {
    return this.writing.has(`${root}#${id}`);
  }

  private facts(root: string, m: TeamMember): PackFacts {
    const { report, commits } = this.d.story(root, m.name, m.aliases);
    const mine = (w: string) => m.aliases.some((a) => a.toLowerCase() === w.toLowerCase());
    const firstCommitAt = commits.filter((c) => mine(c.author) || c.coAuthors.some((x) => mine(x.who))).reduce<number | null>((t, c) => (t === null || c.at < t ? c.at : t), null);
    const du = this.d.duet(root);
    return {
      root,
      member: m,
      team: readTeam(root),
      story: report,
      board: this.d.board(root),
      errands: du.errands,
      checkpoints: du.checkpoints,
      inbox: this.d.inbox(root),
      reports: this.d.reports(root),
      memory: this.d.memory(root),
      decisions: this.d.decisions(root),
      handoffs: this.d.handoffs(root),
      policy: this.d.policy(root),
      running: this.d.running(root),
      firstCommitAt,
      now: this.now(),
    };
  }

  /** The pack as the records stand now (no model call). A written guide is kept until rewritten. */
  pack(root: string, id: string, fresh = false): OnboardingPack {
    const m = readTeam(root).find((x) => x.id === id);
    if (!m) throw new RunnerError("not_found", "그 팀원이 없습니다");
    const key = `${root}#${id}`;
    const cached = this.packs.get(key);
    if (cached && !fresh) return cached;
    const base = buildPack(this.facts(root, m));
    const p: OnboardingPack = { ...base, guide: cached?.by === "ai" && !fresh ? cached.guide : heuristicGuide(base), by: cached?.by === "ai" && !fresh ? "ai" : "heuristic" };
    this.packs.set(key, p);
    return p;
  }

  /** Have the control AI write the guide, save it to `.devhub/onboarding/<id>.md`. */
  async write(root: string, id: string): Promise<OnboardingPack> {
    const key = `${root}#${id}`;
    if (this.writing.has(key)) throw new RunnerError("busy", "안내를 쓰는 중입니다");
    this.writing.add(key);
    try {
      const base = this.pack(root, id, true);
      const { guide, by } = await writeGuide(this.d.brain, base);
      const p: OnboardingPack = { ...base, guide, by };
      this.packs.set(key, p);
      savePack(root, p);
      return p;
    } finally {
      this.writing.delete(key);
    }
  }

  /** Send the guide to the person (their own messenger), as it stands now. */
  async send(root: string, id: string): Promise<string[]> {
    return this.sendTo(root, this.pack(root, id));
  }

  private async sendTo(root: string, p: OnboardingPack): Promise<string[]> {
    if (!this.d.tell) return [];
    const sent = await this.d.tell(root, p.member, personalNote(p));
    if (sent.length) this.d.log("action", `합류 안내를 ${p.member.name}님께 보냄 (${sent.join(", ")})`);
    return sent;
  }

  /** Short text for the chat and the phone. */
  summary(root: string): string {
    const team = readTeam(root);
    if (!team.length) return `${path.basename(root)}: 팀 명단이 없습니다. team_add로 사람을 추가하세요`;
    return [
      `${path.basename(root)} 팀 ${team.length}명`,
      ...team.map((m) => {
        const p = this.packs.get(`${root}#${m.id}`);
        const done = p ? p.checklist.filter((c) => c.done).length : null;
        return `- ${m.name}${m.role ? ` (${m.role})` : ""}${m.buddy || p?.buddy ? ` · 버디 ${m.buddy ?? p?.buddy}` : ""}${done !== null ? ` · 합류 ${done}/${p!.checklist.length}` : ""}`;
      }),
    ].join("\n");
  }
}
