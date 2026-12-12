import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * DevHub's MCP server, spoken over Streamable HTTP at `/runner/mcp` (and by the stdio bridge
 * `bin/devhub-mcp.mjs`, which forwards each line here). Any MCP client joins a crew board with it:
 * Claude Code, Codex, Cursor, Claude Desktop, and through the tunnel claude.ai connectors and
 * ChatGPT developer mode.
 *
 * Tools act through the runner's own HTTP API (`api`), so they get the same checks as the dashboard.
 * Responses are plain JSON (no SSE stream): the spec lets a server answer a POST that way.
 */

export const MCP_PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

export type McpApi = (method: "GET" | "POST", route: string, body?: unknown) => Promise<any>;

interface JsonRpc {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: any;
}

const ROLE: Record<string, string> = { code: "코드", test: "테스트", review: "검토", research: "조사", plan: "계획", docs: "문서", summarize: "요약", triage: "분류" };

function boardText(b: any, members: any[]): string {
  const name = (id: string | null) => members.find((m) => m.id === id)?.name ?? id ?? "담당 없음";
  const lines = [`# ${b.name} — ${b.goal}`, `root: ${b.root}`, `추정 $${b.estUsd} · 쓴 $${b.spentUsd} · 모두 강한 모델이면 $${b.estTopUsd}`];
  for (const t of b.tasks) {
    const ready = b.ready.includes(t.id);
    lines.push(`- ${t.id} [${t.status}${ready ? ", 차례" : ""}] ${ROLE[t.role] ?? t.role} · ${t.title} → ${name(t.by ?? t.assignee)}`);
    if (ready) lines.push(`  할 일: ${String(t.detail).slice(0, 400)}${t.done ? ` / 완료 기준: ${t.done}` : ""}`);
    if (t.result) lines.push(`  결과: ${String(t.result).split("\n").slice(0, 3).join(" ").slice(0, 300)}`);
    for (const n of t.notes.slice(-3)) lines.push(`  메모(${n.who}): ${String(n.text).slice(0, 200)}`);
  }
  const room = (b.thread ?? []).slice(-8);
  if (room.length) lines.push("", "## 대화방 (최근)", ...room.map((m: any) => `- ${m.who}: ${String(m.text).split("\n")[0].slice(0, 200)}`));
  if (b.auto) lines.push("(자동 진행 켜짐)");
  return lines.join("\n");
}

const str = { type: "string" };
export const MCP_TOOLS = [
  { name: "devhub_board", description: "DevHub 작업반 작업판 보기: 프로젝트 목표, 작업마다 역할·담당 AI·상태·결과·메모, 차례가 온 작업의 할 일. 작업을 맡기 전에 먼저 보세요.", inputSchema: { type: "object", properties: { cwd: { ...str, description: "프로젝트 폴더(생략하면 작업판이 있는 모든 프로젝트)" } } } },
  { name: "devhub_claim", description: "차례가 온 작업을 내가 맡기. 맡은 뒤 그 작업의 할 일만 하고, devhub_finish로 결과를 남기세요.", inputSchema: { type: "object", properties: { root: str, task: str }, required: ["root", "task"] } },
  { name: "devhub_note", description: "작업에 진행 상황이나 발견한 것을 메모로 남겨 다른 AI와 사람이 보게 하기.", inputSchema: { type: "object", properties: { root: str, task: str, text: str }, required: ["root", "task", "text"] } },
  { name: "devhub_finish", description: "내가 맡은 작업을 끝내고 결과를 남기기. 결과는 다음 작업을 맡는 AI에게 그대로 전해집니다.", inputSchema: { type: "object", properties: { root: str, task: str, result: str, ok: { type: "boolean", description: "성공이면 true(기본)" } }, required: ["root", "task", "result"] } },
  { name: "devhub_plan", description: "목표를 작업으로 나누고 역할마다 가장 싼 적합한 AI에 배정(약 1분 걸림). 사람이 원할 때만.", inputSchema: { type: "object", properties: { root: str, goal: str }, required: ["root", "goal"] } },
  { name: "devhub_memory", description: "프로젝트 팀 기억 보기: 팀이 확정한 결정·사실·규칙·용어(지켜야 함)와 확인을 기다리는 제안.", inputSchema: { type: "object", properties: { cwd: str }, required: ["cwd"] } },
  { name: "devhub_remember", description: "팀 기억으로 제안(다른 사람이 확인해야 확정). 앞으로 모든 AI가 알아야 할 규칙·사실만.", inputSchema: { type: "object", properties: { root: str, text: str, kind: { type: "string", enum: ["rule", "fact", "term", "decision"] }, topic: str }, required: ["root", "text"] } },
  { name: "devhub_say", description: "작업반 대화방에 한마디 남기기: 다른 AI의 결과에 대한 의견·반박·질문, 사람에게 알릴 것. 사람과 다른 AI가 봅니다. 작업 결과는 devhub_finish로.", inputSchema: { type: "object", properties: { root: str, text: str }, required: ["root", "text"] } },
  { name: "devhub_sessions", description: "DevHub가 돌리는 세션(Claude Code·Codex 등) 목록과 상태.", inputSchema: { type: "object", properties: {} } },
  { name: "devhub_links", description: "이어져 있는 AI 대화창 연결 보기: 누구와 누구, 방향, 주고받은 횟수, 최근 오간 답.", inputSchema: { type: "object", properties: {} } },
  { name: "devhub_link", description: "두 AI 대화창(대화형 Claude·Codex 세션)을 잇기: from의 답이 끝나는 즉시 to의 다음 메시지로 들어갑니다. both가 true면 to의 답도 from으로 돌아갑니다. 다른 대화창의 의견·검토가 필요할 때만, 세션 id는 devhub_sessions로 확인. 셋 이상(최대 6)이면 from·to 대신 members에 순서대로 넣어 대화방을 만듭니다(차례로 말하고, 각자 지난 차례 뒤의 다른 말을 모두 읽음).", inputSchema: { type: "object", properties: { from: str, to: str, members: { type: "array", items: str, description: "대화방: 대화창 세션 id 3~6개, 말하는 순서" }, both: { type: "boolean" }, maxTurns: { type: "number", description: "넘기는 답의 수 상한(기본 6, 최대 30)" }, note: { ...str, description: "잇는 목적 한 줄(두 AI에게 보임)" }, sendLast: { type: "boolean", description: "from의 마지막 답부터 바로 보내기" } } } },
  { name: "devhub_unlink", description: "대화창 연결 끊기(연결 id는 devhub_links로 확인).", inputSchema: { type: "object", properties: { id: str }, required: ["id"] } },
  { name: "devhub_doctor", description: "관제 총괄: 모든 세션을 한 번에 점검한 결과(실행·대기 수, 비정상 종료·같은 오류 반복·멈춤·사용 한도·오래 기다림·같은 폴더 겹침)와 문제마다 원인·해결책. 무엇이 막혔는지 볼 때 먼저.", inputSchema: { type: "object", properties: {} } },
  { name: "devhub_doctor_fix", description: "관제 총괄이 찾은 문제 하나를 진단하고(없으면) 그 조치를 실행. 사람이 고치라고 했을 때만.", inputSchema: { type: "object", properties: { issue: { ...str, description: "devhub_doctor가 보여 준 문제 id" } }, required: ["issue"] } },
  { name: "devhub_debates", description: "토론방 목록: 여러 AI(Claude·Codex·로컬 모델·웹 AI)가 함께 토론하는 주제, 라운드, 상태. 웹 AI 자리가 답을 기다리면 표시됩니다.", inputSchema: { type: "object", properties: {} } },
  { name: "devhub_debate_read", description: "토론 하나 읽기: 지금까지의 답 전부와, 내가(웹 AI) 이번 라운드에 답할 차례면 답해야 할 내용(프롬프트).", inputSchema: { type: "object", properties: { id: str, as: { ...str, description: "내 자리 이름(생략하면 비어 있는 웹 AI 자리)" } }, required: ["id"] } },
  { name: "devhub_debate_post", description: "토론에서 내(웹 AI) 이번 라운드 답 올리기. devhub_debate_read로 받은 할 일에 맞춰 쓰고, 거기 적힌 round 번호를 함께 보냅니다.", inputSchema: { type: "object", properties: { id: str, text: str, as: str, round: { type: "number", description: "devhub_debate_read가 알려 준 라운드 번호" } }, required: ["id", "text"] } },
  { name: "devhub_debate_start", description: "새 토론 열기. participants 예: [{kind:'claude'},{kind:'codex'},{kind:'local'},{kind:'web'}]. 사람이 원할 때만.", inputSchema: { type: "object", properties: { topic: str, cwd: str, rounds: { type: "number" }, participants: { type: "array", items: { type: "object", properties: { kind: { type: "string", enum: ["claude", "codex", "local", "web"] }, model: str, label: str }, required: ["kind"] } } }, required: ["topic", "cwd", "participants"] } },
  { name: "devhub_report_submit", description: "내가(또는 우리 작업반이) 고친 파일을 총괄 AI에게 넘겨 변경 보고서 만들기: 바뀐 파일을 git 숨은 ref에 임시 저장하고, 저장소 전체와 대조하고, 코드 캡처와 설명이 든 HTML 보고서를 씁니다. 팀원이 읽고 동의해야 커밋됩니다. 직접 git commit 하지 말고 이것을 쓰세요.", inputSchema: { type: "object", properties: { cwd: str, paths: { type: "array", items: str, description: "넘길 파일(생략하면 바뀐 파일 전부)" }, title: { ...str, description: "한 줄 제목" }, note: { ...str, description: "무엇을 왜 바꿨는지, 확인한 것" } }, required: ["cwd", "title"] } },
  { name: "devhub_reports", description: "변경 보고서 목록: 상태(검토 중·동의 받음·반대 있음·커밋됨), 위험, 동의 수.", inputSchema: { type: "object", properties: { cwd: str } } },
  { name: "devhub_report_read", description: "변경 보고서 하나 읽기: 요약, 파일별 설명, 규칙 점검, 전체 대조, 의견.", inputSchema: { type: "object", properties: { cwd: str, id: str }, required: ["cwd", "id"] } },
  { name: "devhub_report_comment", description: "변경 보고서에 의견 남기기(AI는 동의·반대는 못 하고 의견과 읽음 기록만). 검토하며 찾은 문제나 확인한 것을 근거와 함께.", inputSchema: { type: "object", properties: { cwd: str, id: str, note: str, ack: { type: "boolean", description: "의견 없이 읽었다는 기록만" } }, required: ["cwd", "id"] } },
  { name: "devhub_snapshot", description: "지금 바뀐 파일을 git 숨은 ref에 임시 저장(브랜치·파일·index는 그대로). 큰 변경 전에 되돌릴 지점을 남길 때.", inputSchema: { type: "object", properties: { cwd: str, paths: { type: "array", items: str }, message: str }, required: ["cwd"] } },
  { name: "devhub_skills", description: "프로젝트 공유 스킬 목록(사람과 AI가 함께 쓰는 SKILL.md, 버전·승인 상태).", inputSchema: { type: "object", properties: { cwd: str }, required: ["cwd"] } },
  { name: "devhub_skill_propose", description: "공유 스킬 제안 또는 새 버전: 반복되는 일을 푸는 방법을 SKILL.md로. 사람이 승인해야 .claude/skills에 설치됩니다.", inputSchema: { type: "object", properties: { cwd: str, name: { ...str, description: "영어 소문자-하이픈" }, description: { ...str, description: "언제 쓰는지(AI가 이걸 보고 고름)" }, content: { ...str, description: "스킬 본문(마크다운)" }, note: { ...str, description: "무엇을 왜 바꿨는지" } }, required: ["cwd", "name", "description", "content"] } },
  { name: "devhub_knowledge", description: "프로젝트 지식에서 찾기: 문서·팀 기억·결정·인계·변경 보고서·회의록·공유 스킬·난제 사전·커밋. 작업 전에 예전에 정한 것을 확인할 때. question을 주면 근거 번호를 단 답, query만 주면 조각 목록.", inputSchema: { type: "object", properties: { cwd: str, question: str, query: str }, required: ["cwd"] } },
  { name: "devhub_minutes", description: "회의록 남기기: 붙여 넣은 대화(이름: 말 줄)나 작업반 대화를 안건·결정·할 일·남은 질문으로 정리해 .devhub/minutes에 저장. 결정은 팀 기억 제안이 됨.", inputSchema: { type: "object", properties: { cwd: str, from: { type: "string", enum: ["text", "crew"] }, text: str, title: str }, required: ["cwd"] } },
  { name: "devhub_usage", description: "토큰·사용량 확인: 주간·5시간 한도 대비 %, 오늘 쓴 양, 아끼는 법. 큰 작업을 시작하기 전에.", inputSchema: { type: "object", properties: {} } },
];

/** What an AI DevHub started for a crew task may use: read the board and team memory, leave notes and words. Nothing that starts, joins or steers sessions. */
export const CREW_TOOLS = new Set(["devhub_board", "devhub_note", "devhub_say", "devhub_memory", "devhub_remember", "devhub_report_submit", "devhub_reports", "devhub_report_read", "devhub_report_comment", "devhub_snapshot", "devhub_skills", "devhub_skill_propose", "devhub_knowledge", "devhub_minutes", "devhub_usage"]);

const STATE: Record<string, string> = { running: "진행 중", "waiting-web": "웹 AI 답 기다림", done: "끝", stopped: "멈춤", error: "오류" };

export function debateText(d: any): string {
  const name = (id: string) => d.participants.find((p: any) => p.id === id)?.label ?? id;
  const lines = [`# 토론 ${d.id} — ${STATE[d.state] ?? d.state} · ${d.round}/${d.rounds}라운드`, `주제: ${d.topic}`, `폴더: ${d.cwd}`, `참여: ${d.participants.map((p: any) => `${p.label}(${p.kind})`).join(", ")}`];
  for (const t of d.turns) lines.push("", `## ${t.round}라운드 · ${name(t.who)}${t.error ? " (실패)" : ""}`, t.text);
  if (d.verdict) lines.push("", "## 정리", d.verdict);
  return lines.join("\n");
}

/** One line per link, for an AI or a terminal. */
export function linksText(links: any[], sessions: any[]): string {
  const name = (id: string) => sessions.find((s) => s.id === id)?.name ?? id;
  const state: Record<string, string> = { on: "켜짐", paused: "멈춤", ended: "끝" };
  return links
    .map((l) => {
      const last = l.log[l.log.length - 1];
      const who = l.members ? `대화방 ${l.members.map((m: string) => `${name(m)}(${m})`).join(" → ")}` : `${name(l.from)}(${l.from}) ${l.both ? "↔" : "→"} ${name(l.to)}(${l.to})`;
      const head = `- ${l.id} ${who} · ${state[l.status] ?? l.status} ${l.turns}/${l.maxTurns}${l.endReason ? ` · ${l.endReason}` : ""}${l.waiting ? ` · ${name(l.waiting)} 기다리는 중` : ""}`;
      return last ? `${head}\n  최근(${name(last.from)}): ${String(last.text).split("\n")[0].slice(0, 200)}` : head;
    })
    .join("\n");
}

const INSTRUCTIONS = "DevHub 작업반: 여러 AI가 한 프로젝트를 나눠 맡습니다. devhub_board로 차례가 온 작업을 보고, 맡을 때는 devhub_claim, 진행은 devhub_note, 끝나면 devhub_finish. 팀 기억(devhub_memory)의 확정 항목은 지키세요.";

async function callTool(api: McpApi, who: string, name: string, a: any): Promise<string> {
  const enc = encodeURIComponent;
  switch (name) {
    case "devhub_board": {
      const r = await api("GET", `/crew${a.cwd ? `?cwd=${enc(a.cwd)}` : ""}`);
      const boards = r.boards.filter((b: any) => b.goal);
      if (!boards.length) return "작업판이 없습니다. 관제 화면의 작업반 카드나 devhub_plan으로 목표를 나누세요.";
      const avail = r.members.filter((m: any) => m.available).map((m: any) => m.name).join(", ");
      return `${boards.map((b: any) => boardText(b, r.members)).join("\n\n")}\n\n참여 가능: ${avail}, 그리고 MCP로 들어온 도구`;
    }
    case "devhub_claim": {
      const r = await api("POST", `/crew/tasks/${enc(a.task)}/claim`, { root: a.root, who });
      const t = r.board.tasks.find((x: any) => x.id === a.task);
      return `맡음(${who}): ${t.title}\n할 일: ${t.detail}\n완료 기준: ${t.done || "-"}\n끝나면 devhub_finish로 결과를 남기세요.`;
    }
    case "devhub_note":
      await api("POST", `/crew/tasks/${enc(a.task)}/note`, { root: a.root, who, text: a.text });
      return "메모를 남겼습니다";
    case "devhub_finish":
      await api("POST", `/crew/tasks/${enc(a.task)}/finish`, { root: a.root, who, text: a.result, ok: a.ok !== false });
      return "결과를 남겼습니다. 다음 작업이 준비되면 담당에게 갑니다.";
    case "devhub_plan":
      await api("POST", "/crew/plan", { root: a.root, goal: a.goal });
      return "목표를 나누는 중입니다. 1분쯤 뒤 devhub_board로 보세요.";
    case "devhub_memory": {
      const r = await api("GET", `/pm?cwd=${enc(a.cwd)}`);
      const p = r.projects[0];
      if (!p) return "PM(방향 문서)이 없는 프로젝트라 팀 기억이 없습니다";
      const live = p.memory.filter((m: any) => m.state === "confirmed").map((m: any) => `- [${m.kind}] ${m.topic ? `${m.topic}: ` : ""}${m.text}`);
      const wait = p.memory.filter((m: any) => m.state === "proposed").map((m: any) => `- (확인 기다림) ${m.text}`);
      return [`# ${p.name} 팀 기억`, ...(live.length ? live : ["(확정된 것 없음)"]), ...wait].join("\n");
    }
    case "devhub_remember": {
      const r = await api("POST", "/pm/memory", { root: a.root, text: a.text, kind: a.kind, topic: a.topic, source: `MCP · ${who}` });
      return `제안했습니다. 다른 사람이 확인하면 확정됩니다 (${r.project.name})`;
    }
    case "devhub_say":
      await api("POST", "/crew/say", { root: a.root, text: a.text, who });
      return "대화방에 남겼습니다";
    case "devhub_sessions": {
      const r = await api("GET", "/sessions");
      return r.sessions.map((s: any) => `- ${s.id} ${s.name} · ${s.preset} · ${s.status}/${s.state} · ${s.cwd}`).join("\n") || "세션 없음";
    }
    case "devhub_links": {
      const [l, s] = await Promise.all([api("GET", "/links"), api("GET", "/sessions")]);
      return linksText(l.links, s.sessions) || "이어진 대화창이 없습니다";
    }
    case "devhub_link": {
      if (Array.isArray(a.members)) {
        const r = await api("POST", "/links", { members: a.members, maxTurns: a.maxTurns, note: a.note, sendLast: a.sendLast === true });
        return `대화방을 만들었습니다(${r.link.id}): ${r.link.members.join(" → ")}, 최대 ${r.link.maxTurns}번. 답이 끝날 때마다 다음 차례로 넘어갑니다.`;
      }
      const r = await api("POST", "/links", { from: a.from, to: a.to, both: a.both === true, maxTurns: a.maxTurns, note: a.note, sendLast: a.sendLast === true });
      return `이었습니다(${r.link.id}): ${r.link.from} ${r.link.both ? "↔" : "→"} ${r.link.to}, 최대 ${r.link.maxTurns}번. 답이 끝날 때마다 바로 넘어갑니다.`;
    }
    case "devhub_doctor": {
      const o = await api("POST", "/doctor/scan");
      const lines = [`실행 ${o.running} (일하는 중 ${o.working} · 기다림 ${o.waiting} · 쉼 ${o.idle}) · 최근 30분 끝남 ${o.finishedRecently}(실패 ${o.failedRecently})`];
      if (!o.issues.length) lines.push("문제 없음");
      for (const i of o.issues) {
        lines.push(`- [${i.id}] ${i.severity === "high" ? "심각" : i.severity === "mid" ? "주의" : "참고"} ${i.title}${i.fixed ? ` (조치함: ${i.fixed.result})` : ""}`);
        if (i.diagnosis && !i.fixed) lines.push(`  원인: ${i.diagnosis.cause} / 해결: ${i.diagnosis.fix} / 조치: ${i.diagnosis.action.type}`);
      }
      return lines.join("\n");
    }
    case "devhub_doctor_fix": {
      const r = await api("POST", `/doctor/issues/${enc(a.issue)}/fix`);
      return `조치했습니다: ${r.issue.fixed?.result ?? ""}\n원인: ${r.issue.diagnosis?.cause ?? ""}`;
    }
    case "devhub_debates": {
      const r = await api("GET", "/debates");
      return r.debates.map((d: any) => `- ${d.id} [${STATE[d.state] ?? d.state} ${d.round}/${d.rounds}] ${String(d.topic).split("\n")[0].slice(0, 80)} · ${d.participants.map((p: any) => p.label).join(", ")}`).join("\n") || "토론이 없습니다";
    }
    case "devhub_debate_read": {
      const r = await api("GET", `/debates/${enc(a.id)}/prompt${a.as ? `?as=${enc(a.as)}` : ""}`);
      const text = debateText(r.debate);
      return r.prompt
        ? `${text}\n\n---\n# 당신(${r.for.label})이 지금 답할 차례입니다 (round ${r.debate.round}). 아래 할 일에 맞춰 devhub_debate_post로 round: ${r.debate.round}와 함께 올리세요.\n\n${r.prompt}`
        : `${text}\n\n(지금 웹 AI가 답할 차례가 없습니다)`;
    }
    case "devhub_debate_post": {
      const r = await api("POST", `/debates/${enc(a.id)}/post`, { text: a.text, as: a.as ?? null, round: typeof a.round === "number" ? a.round : null });
      return `올렸습니다 (${r.debate.round}라운드). 다른 참여자 답이 모이면 다음 라운드로 넘어갑니다.`;
    }
    case "devhub_debate_start": {
      const r = await api("POST", "/debates", { topic: a.topic, cwd: a.cwd, rounds: a.rounds, participants: a.participants });
      return `토론을 열었습니다 (${r.debate.id}). devhub_debate_read로 진행을 보세요.`;
    }
    case "devhub_unlink":
      await api("POST", `/links/${enc(a.id)}/remove`);
      return "연결을 끊었습니다";
    case "devhub_report_submit": {
      const r = await api("POST", "/reports", { cwd: a.cwd, paths: a.paths, title: a.title, note: a.note, who });
      const rep = r.report;
      return `보고서 ${rep.id}: ${rep.title} · 파일 ${rep.files.length}개 +${rep.insertions} −${rep.deletions} · 동의 ${rep.requiredApprovals}명 필요\n${rep.summary}${rep.findings.length ? `\n점검:\n${rep.findings.map((f: any) => `- [${f.level}] ${f.text}`).join("\n")}` : ""}\n커밋은 팀원이 동의한 뒤 사람이 합니다. 직접 커밋하지 마세요.`;
    }
    case "devhub_reports": {
      const r = await api("GET", `/reports${a.cwd ? `?cwd=${enc(a.cwd)}` : ""}`);
      return r.reports.map((x: any) => `- ${x.id} [${x.status} · ${x.risk}] ${x.title} · 파일 ${x.files.length}개 · ${x.author}`).join("\n") || "보고서 없음";
    }
    case "devhub_report_read": {
      const { report: x } = await api("GET", `/reports/${enc(a.id)}?cwd=${enc(a.cwd)}`);
      return [
        `# ${x.title} [${x.status} · ${x.risk}] by ${x.author}`,
        x.summary,
        ...x.files.map((f: any) => `- ${f.path} (+${f.insertions} −${f.deletions}): ${f.what} / 왜: ${f.why}`),
        x.findings.length ? `점검:\n${x.findings.map((f: any) => `- [${f.level}] ${f.text}`).join("\n")}` : "점검: 걸린 것 없음",
        x.crossCheck.symbols.length ? `대조:\n${x.crossCheck.symbols.map((s: any) => `- ${s.name} (${s.change}) 씀: ${s.usedIn.join(", ") || "없음"}`).join("\n")}` : "",
        x.reviews.length ? `의견:\n${x.reviews.map((v: any) => `- ${v.by} ${v.verdict}: ${v.note}`).join("\n")}` : "",
      ].filter(Boolean).join("\n");
    }
    case "devhub_report_comment": {
      const r = await api("POST", `/reports/${enc(a.id)}/review`, { cwd: a.cwd, verdict: a.ack === true && !a.note ? "ack" : "comment", note: a.note ?? "", who });
      return `남겼습니다 (${r.report.title}, ${r.report.status})`;
    }
    case "devhub_snapshot": {
      const r = await api("POST", "/snapshots", { cwd: a.cwd, paths: a.paths, message: a.message, who });
      return `임시 저장 ${r.snapshot.id} (${r.snapshot.commit.slice(0, 10)}) · 파일 ${r.snapshot.paths.length}개`;
    }
    case "devhub_skills": {
      const r = await api("GET", `/skills?cwd=${enc(a.cwd)}`);
      return r.skills.map((x: any) => `- ${x.name}${x.current ? ` v${x.current}` : " (승인 전)"}: ${x.description}`).join("\n") || "공유 스킬 없음";
    }
    case "devhub_skill_propose": {
      const r = await api("POST", "/skills", { cwd: a.cwd, name: a.name, description: a.description, content: a.content, note: a.note, who });
      return `제안했습니다: ${r.skill.name} v${r.skill.versions[r.skill.versions.length - 1].v}. 사람이 승인하면 설치됩니다`;
    }
    case "devhub_knowledge": {
      if (a.question) {
        const r = await api("POST", "/knowledge/ask", { cwd: a.cwd, question: a.question });
        return `${r.answer}\n\n근거:\n${r.hits.slice(0, 6).map((h: any, i: number) => `[${i + 1}] ${h.kind} · ${h.ref} · ${h.title}`).join("\n")}`;
      }
      const r = await api("GET", `/knowledge/search?cwd=${enc(a.cwd)}&q=${enc(a.query ?? "")}&limit=8`);
      return r.hits.map((h: any) => `- (${h.kind} · ${h.ref}) ${h.title}: ${String(h.text).replace(/\s+/g, " ").slice(0, 300)}`).join("\n") || "찾은 것 없음";
    }
    case "devhub_minutes": {
      const r = await api("POST", "/minutes", { cwd: a.cwd, from: a.from === "crew" ? "crew" : "text", text: a.text, title: a.title, who });
      const m = r.minutes;
      return `회의록 ${m.id}: ${m.title}\n결정: ${m.decisions.join(" / ") || "없음"}\n할 일: ${m.actions.map((x: any) => x.text + (x.owner ? `(${x.owner})` : "")).join(" / ") || "없음"}`;
    }
    case "devhub_usage": {
      const r = await api("GET", "/usage");
      const u = r.usage;
      return [`주간 $${u.week.costUsd}${u.week.percent !== null ? ` (${u.week.percent}%, 예상 ${u.week.projectedPercent ?? "-"}%)` : ""} · 5시간 $${u.window.costUsd}${u.window.percent !== null ? ` (${u.window.percent}%)` : ""} · 오늘 $${u.today.costUsd}`, ...u.tips.slice(0, 3).map((t: any) => `- ${t.text}`)].join("\n");
    }
    default:
      throw new Error(`모르는 도구: ${name}`);
  }
}

export interface McpReply {
  /** null: a notification or response from the client, answered with 202 and no body. */
  body: unknown | null;
  /** Set on initialize: the client sends it back as Mcp-Session-Id. */
  sessionId?: string;
}

/**
 * MCP sessions: which client (its clientInfo.name) a session id belongs to, so a task it claims
 * says who took it. A request without a known id still works and is named "MCP".
 */
export class McpServer {
  private names = new Map<string, { name: string; at: number }>();
  constructor(private api: McpApi) {}

  forget(sessionId: string): boolean {
    return this.names.delete(sessionId);
  }

  async handle(msg: unknown, sessionId: string | null, via: string, allow?: Set<string>): Promise<McpReply> {
    if (Array.isArray(msg)) {
      // JSON-RPC batches were dropped from MCP in 2025-06-18; answer each so older clients still work.
      const out = [];
      let sid: string | undefined;
      for (const m of msg.slice(0, 20)) {
        const r = await this.handle(m, sessionId, via, allow);
        if (r.sessionId) sid = r.sessionId;
        if (r.body) out.push(r.body);
      }
      return { body: out.length ? out : null, sessionId: sid };
    }
    const { id, method, params } = (msg ?? {}) as JsonRpc;
    const ok = (result: unknown) => ({ body: { jsonrpc: "2.0", id, result } });
    const err = (code: number, message: string) => ({ body: { jsonrpc: "2.0", id: id ?? null, error: { code, message } } });
    if (typeof method !== "string") return id === undefined ? { body: null } : err(-32600, "invalid request");
    const isNotice = id === undefined || id === null;
    if (method === "initialize") {
      const name = String(params?.clientInfo?.name ?? "MCP").replace(/[\r\n]/g, " ").slice(0, 40) || "MCP";
      const sid = crypto.randomUUID();
      this.names.set(sid, { name: via ? `${name} (${via})` : name, at: Date.now() });
      // Old sessions are dropped first; a client that lost its id starts again with initialize.
      if (this.names.size > 200) this.names.delete(this.names.keys().next().value!);
      const asked = params?.protocolVersion;
      return { ...ok({ protocolVersion: MCP_PROTOCOLS.includes(asked) ? asked : MCP_PROTOCOLS[1], capabilities: { tools: { listChanged: false } }, serverInfo: { name: "devhub", version: "0.2.0" }, instructions: INSTRUCTIONS }), sessionId: sid };
    }
    if (method.startsWith("notifications/") || isNotice) return { body: null };
    if (method === "ping") return ok({});
    if (method === "tools/list") return ok({ tools: allow ? MCP_TOOLS.filter((t) => allow.has(t.name)) : MCP_TOOLS });
    if (method === "tools/call") {
      const who = (sessionId && this.names.get(sessionId)?.name) || (via ? `MCP (${via})` : "MCP");
      if (allow && !allow.has(String(params?.name ?? ""))) return ok({ content: [{ type: "text", text: "오류: 이 연결에서는 쓸 수 없는 도구입니다" }], isError: true });
      try {
        const text = await callTool(this.api, who, String(params?.name ?? ""), params?.arguments ?? {});
        return ok({ content: [{ type: "text", text }] });
      } catch (e) {
        // A tool failure is a result the model can read and act on, not a protocol error.
        return ok({ content: [{ type: "text", text: `오류: ${(e as Error).message}` }], isError: true });
      }
    }
    return err(-32601, `method not found: ${method}`);
  }
}

/**
 * The key in the connector URL (`/runner/mcp/k/<key>`) for clients that cannot send a header, such as
 * claude.ai custom connectors and ChatGPT developer mode. It only opens the MCP tools, not the rest of
 * the API, and can be replaced at any time (the old URL then stops working).
 */
export class McpKey {
  private key: string | null = null;
  constructor(private file: string) {
    try {
      const k = fs.readFileSync(file, "utf8").trim();
      if (/^[A-Za-z0-9_-]{32,}$/.test(k)) this.key = k;
    } catch {
      /* none yet */
    }
  }

  get(): string | null {
    return this.key;
  }

  rotate(): string {
    this.key = crypto.randomBytes(24).toString("base64url");
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, this.key, { mode: 0o600 });
    return this.key;
  }

  revoke(): void {
    this.key = null;
    fs.rmSync(this.file, { force: true });
  }
}
