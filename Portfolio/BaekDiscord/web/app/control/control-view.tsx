"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { PlaybookInput, Policy } from "@/lib/runner/protocol";
import { useRunner, type RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { useAttention } from "@/lib/runner/use-attention";
import { metricItems } from "@/lib/runner/metrics";
import { NotifyBar } from "@/components/control/notify-bar";
import { MessengerBar } from "@/components/control/messenger-bar";
import { HandoffView } from "@/components/control/handoff-view";
import { QueueBar } from "@/components/control/queue-bar";
import { LinksBar } from "@/components/control/links-bar";
import { TakeoverView } from "@/components/control/takeover-view";
import { DebateView } from "@/components/control/debate-view";
import { DoctorBar } from "@/components/control/doctor-bar";
import { AgentsPanel } from "@/components/control/agents-panel";
import { IssueWatchPanel } from "@/components/control/issue-watch-panel";
import { PmView } from "@/components/control/pm-view";
import { CatchupBar } from "@/components/control/catchup-bar";
import { CrewView } from "@/components/control/crew-view";
import { RunnerSettingsBar } from "@/components/runner-settings-bar";
import { RemotePanel } from "@/components/control/remote-panel";
import { TunnelBanner } from "@/components/control/tunnel-banner";
import { DemoBanner } from "@/components/control/demo-banner";
import { NewTaskForm, type TaskDraft } from "@/components/control/new-task-form";
import { SessionCard } from "@/components/control/session-card";
import { OverlapDialog } from "@/components/control/overlap-dialog";
import { RoomView } from "@/components/control/room-view";
import { WorkLogView, type DraftRequest } from "@/components/control/worklog-view";
import { TerminalScreen } from "@/components/control/terminal-screen";
import { EventLog } from "@/components/control/event-log";
import { AppPanel } from "@/components/control/app-panel";
import { PlaybookView } from "@/components/control/playbook-view";
import { ControlCenter } from "@/components/control/control-center";
import { ReportsView } from "@/components/control/reports-view";
import { SkillsView } from "@/components/control/skills-view";
import { UsageView } from "@/components/control/usage-view";
import { KnowledgeView } from "@/components/control/knowledge-view";
import { MinutesView } from "@/components/control/minutes-view";
import { PreviewView } from "@/components/control/preview-view";
import { InboxView } from "@/components/control/inbox-view";
import { DuetView } from "@/components/control/duet-view";
import { StoryView } from "@/components/control/story-view";
import { TeamView } from "@/components/control/team-view";
import { InviteView } from "@/components/control/invite-view";
import { CharterView } from "@/components/control/charter-view";
import { AgendaView } from "@/components/control/agenda-view";
import { SyncView } from "@/components/control/sync-view";
import { StructureView } from "@/components/control/structure-view";
import { SideworkView } from "@/components/control/sidework-view";
import { NodesView } from "@/components/control/nodes-view";
import { TroubleView } from "@/components/control/trouble-view";
import { ShelvesView } from "@/components/control/shelves-view";
import { AccessView } from "@/components/control/access-view";
import { ActivityView } from "@/components/control/activity-view";
import { IdentityView } from "@/components/control/identity-view";
import { KmapSection } from "@/components/control/kmap-section";
import { LibraryView } from "@/components/control/library-view";
import { GitView } from "@/components/control/git-view";
import { NewsView } from "@/components/control/news-view";
import { ResearchView } from "@/components/control/research-view";
import { AsksBar } from "@/components/control/asks-panel";
import { WebAiRelay } from "@/components/control/webai-relay";
import { ProductsView, type ProductDraft } from "@/components/products/products-view";
import { needsAttention, policyLabel, policyOptions } from "@/components/control/labels";

type Filter = "all" | "running" | "attention";
/**
 * One flow, the same on a phone and a PC: decide what to build, hand it to the AIs, watch them, check what they
 * changed, keep what was learned. Each step opens on its one main tool; the rest sit under it as "when you need to…".
 * Settings are not a step.
 */
type Tab = "plan" | "assign" | "watch" | "review" | "record" | "settings";
const STEPS: Array<{ id: Exclude<Tab, "settings">; n: number; label: string; lead: string; next?: { tab: Tab; label: string } }> = [
  { id: "plan", n: 1, label: "정하기", lead: "무엇을 왜 만드는지 한 장으로 정합니다. 모든 AI가 이 글을 먼저 읽고, 벗어나면 사람에게 묻습니다.", next: { tab: "assign", label: "정한 대로 맡기기" } },
  { id: "assign", n: 2, label: "맡기기", lead: "관제 AI에게 말로 시키면 알맞은 AI를 골라 세션을 띄웁니다.", next: { tab: "watch", label: "맡긴 일 지켜보기" } },
  { id: "watch", n: 3, label: "지켜보기", lead: "지금 도는 AI와 사람을 기다리는 곳만 봅니다. 막히면 여기서 답합니다.", next: { tab: "review", label: "끝난 일 확인하기" } },
  { id: "review", n: 4, label: "확인하기", lead: "AI가 바꾼 것을 읽고 동의한 것만 합칩니다.", next: { tab: "record", label: "한 일 남기기" } },
  { id: "record", n: 5, label: "남기기", lead: "끝난 세션과 인계 기록이 쌓입니다. 다음 사람과 다음 AI가 여기서 이어받습니다.", next: { tab: "plan", label: "다음 방향 정하기" } },
];
/** Where each tool lives in the flow, and the situation it is for, in the words a person would use. */
type Place = { tab: Tab; when: string };
type Section = "webai" | "invite" | "charter" | "agenda" | "sync" | "structure" | "sidework" | "nodes" | "trouble" | "shelves" | "duet" | "inbox" | "team" | "access" | "git" | "news" | "library" | "kmap" | "activity" | "identity" | "story" | "research" | "control" | "usage" | "reports" | "knowledge" | "minutes" | "preview" | "skills" | "new" | "takeover" | "agents" | "issues" | "log" | "playbook" | "products" | "pm" | "remote" | "notify" | "supervisor" | "connection" | "events" | "app";

const PLACE: Record<Section, Place> = {
  // 1 정하기
  charter: { tab: "plan", when: "무엇을 왜 만드는지 정하기" },
  agenda: { tab: "plan", when: "방향이 갈려서 같이 고를 때" },
  sync: { tab: "plan", when: "서로 생각이 같은지 맞춰 볼 때" },
  research: { tab: "plan", when: "정하기 전에 근거를 모을 때" },
  pm: { tab: "plan", when: "프로젝트 방향과 팀이 기억할 것을 적어 둘 때" },
  invite: { tab: "plan", when: "친구를 불러 같이 정할 때" },
  team: { tab: "plan", when: "새 팀원이 들어왔을 때" },
  // 2 맡기기
  new: { tab: "assign", when: "폴더·AI·권한을 직접 골라 시작할 때" },
  duet: { tab: "assign", when: "밤새 맡기고 자리를 비울 때" },
  takeover: { tab: "assign", when: "다른 AI가 하던 대화를 이어서 시킬 때" },
  webai: { tab: "assign", when: "claude.ai·ChatGPT 웹 채팅에 시킬 때" },
  issues: { tab: "assign", when: "GitHub 이슈를 그대로 맡길 때" },
  sidework: { tab: "assign", when: "남는 토큰으로 빈 곳을 조사시킬 때" },
  nodes: { tab: "assign", when: "쉬는 PC·공기계에 시험·빌드를 맡길 때" },
  // 3 지켜보기
  control: { tab: "watch", when: "전부 멈추거나 비용 한도를 정할 때" },
  usage: { tab: "watch", when: "토큰이 얼마나 남았는지 볼 때" },
  events: { tab: "watch", when: "러너가 무엇을 했는지 하나하나 볼 때" },
  // 4 확인하기
  inbox: { tab: "review", when: "AI가 남긴 변경에 동의하기" },
  reports: { tab: "review", when: "여러 AI가 고친 것을 한 보고서로 읽을 때" },
  preview: { tab: "review", when: "바뀐 화면을 PC·폰으로 찍어 볼 때" },
  git: { tab: "review", when: "이 줄은 왜 바뀌었나, 브랜치·CI를 볼 때" },
  identity: { tab: "review", when: "누가(사람·AI) 쓴 커밋인지 확인할 때" },
  // 5 남기기
  log: { tab: "record", when: "끝난 세션과 인계 기록" },
  playbook: { tab: "record", when: "푼 문제를 다음에 또 쓰게 적어 둘 때" },
  trouble: { tab: "record", when: "아직 못 푼 문제를 같이 기록할 때" },
  minutes: { tab: "record", when: "토론·대화에서 결정과 할 일을 뽑을 때" },
  knowledge: { tab: "record", when: "예전에 정한 것을 물어볼 때" },
  library: { tab: "record", when: "hwp·pdf·노션 같은 자료를 넣어 둘 때" },
  shelves: { tab: "record", when: "문서가 낡았거나 겹치는지 볼 때" },
  kmap: { tab: "record", when: "문서 없는 코드를 찾을 때" },
  structure: { tab: "record", when: "브랜치마다 폴더 구조가 다를 때" },
  skills: { tab: "record", when: "잘 된 방법을 스킬로 나눌 때" },
  story: { tab: "record", when: "그동안 누가 무엇을 해 왔는지 볼 때" },
  activity: { tab: "record", when: "오늘 한 일과 내 작업 방식을 돌아볼 때" },
  // 설정
  remote: { tab: "settings", when: "폰이나 밖에서 들어오기" },
  notify: { tab: "settings", when: "알림 받을 곳" },
  supervisor: { tab: "settings", when: "관제 AI가 얼마나 스스로 답할지" },
  access: { tab: "settings", when: "사람마다 접속 권한과 공유 링크" },
  agents: { tab: "settings", when: "밖의 AI가 DevHub를 쓰게 하기" },
  products: { tab: "settings", when: "이 PC의 프로젝트 목록" },
  news: { tab: "settings", when: "내 프로젝트에 맞춘 소식" },
  connection: { tab: "settings", when: "러너 주소와 토큰" },
  app: { tab: "settings", when: "홈 화면에 앱으로 추가" },
};

const DESKTOP = "(min-width: 1024px)";

function useIsDesktop(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia(DESKTOP);
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    () => window.matchMedia(DESKTOP).matches,
    () => true,
  );
}

export function ControlView() {
  const runner = useRunner();
  const attention = useAttention(runner);
  const desktop = useIsDesktop();
  const fromUrl = typeof window !== "undefined" && !!new URLSearchParams(window.location.search).get("cwd");
  const [tab, setTab] = useState<Tab>(fromUrl ? "assign" : "assign");
  const [section, setSection] = useState<Section | null>(fromUrl ? "new" : null);
  const [termId, setTermId] = useState<string | null>(null);
  // `/control?cwd=...` (from the products page) opens the new-task form on that folder.
  const [draft, setDraft] = useState<TaskDraft | null>(() => {
    const cwd = new URLSearchParams(window.location.search).get("cwd");
    return cwd ? { cwd, prompt: "", nonce: Date.now() } : null;
  });
  const [playbookDraft, setPlaybookDraft] = useState<PlaybookInput | null>(null);
  const termSession = termId ? runner.sessions.find((s) => s.id === termId) : undefined;

  const openSection = (s: Section) => {
    setTab(PLACE[s].tab);
    setSection(s);
    // Asked for from elsewhere (a bar, a link): bring it into view, not just open it below the fold.
    setTimeout(() => document.getElementById(`section-${s}`)?.scrollIntoView({ block: "start" }), 50);
  };
  const fromProduct = (d: ProductDraft) => {
    setDraft({ ...d, nonce: Date.now() });
    openSection("new");
  };
  const reuse = (d: DraftRequest) => {
    setDraft({ ...d, nonce: Date.now() });
    openSection("new");
  };
  const toPlaybook = (d: PlaybookInput) => {
    setPlaybookDraft(d);
    openSection("playbook");
  };

  const sections: Array<{ id: Section; title: string; hint: string; body: React.ReactNode }> = [
    { id: "invite", title: "친구 초대 · 우리 방", hint: "링크 하나로 들어와 같이 대화하고 투표, 친구의 AI도 함께", body: <InviteView runner={runner} /> },
    { id: "charter", title: "기획 기준", hint: "대주제 · 확정 기획 · 기술 스택 공지 · 맡은 사람 · 기준에서 벗어난 작업에 답하기", body: <CharterView runner={runner} /> },
    { id: "agenda", title: "안건과 투표", hint: "방향이 갈리면 선택지마다 장단점을 놓고 투표, 결과는 기획 기준으로", body: <AgendaView runner={runner} /> },
    { id: "sync", title: "생각 맞추기", hint: "같은 질문에 각자 답하고 비교 · 시키는 방향 비교 · 기준에서 나온 제안", body: <SyncView runner={runner} /> },
    { id: "duet", title: "듀엣 · 맡겨 두기", hint: "크든 작든 맡기고 자리를 비우면 계속 진행, 중요한 순간에만 확인을 기다림", body: <DuetView runner={runner} onOpenInbox={() => openSection("inbox")} /> },
    { id: "inbox", title: "결재함", hint: "AI가 남긴 변경 · 한꺼번에 동의 · 확인 안 한 알림 · 성적표", body: <InboxView runner={runner} onOpenReports={() => openSection("reports")} /> },
    { id: "research", title: "목적 맞춤 조사", hint: "목적을 적으면 질문을 나눠 학술·GitHub·웹·내 프로젝트에서 근거를 모아 정리", body: <ResearchView runner={runner} /> },
    { id: "team", title: "팀과 합류 안내", hint: "사람을 추가하면 관제 AI가 지금 진행·지금까지 한 일·코드 지도·첫 할 일·버디를 정리, 결재함에 검토자 추천", body: <TeamView runner={runner} /> },
    { id: "access", title: "계정과 공유", hint: "사람마다 단계 있는 접속 토큰 · 한 일은 그 사람 이름으로 · 만료되는 읽기 전용 링크", body: <AccessView runner={runner} /> },
    { id: "git", title: "깃", hint: "이 줄은 왜 · 브랜치 정리 · 릴리스 노트 초안 · CI 결과", body: <GitView runner={runner} /> },
    { id: "news", title: "오늘 볼 소식", hint: "내 프로젝트 의존성으로 고른 테크 소식 · 보안 공지 · 쓰는 라이브러리 새 판", body: <NewsView runner={runner} /> },
    { id: "story", title: "이야기와 기여 나무", hint: "분야·폴더별 내 기여, 함께한 사람과 AI, 시기별 이야기", body: <StoryView runner={runner} /> },
    {
      id: "control",
      title: "총괄 통제",
      hint: "사람이 할 일 · 전체 멈춤 · 비용 한도 · 막힘 레이더",
      body: <ControlCenter runner={runner} onPlaybook={toPlaybook} onTask={(prompt, cwd) => reuse({ cwd, prompt })} onReports={() => openSection("reports")} onGo={(s) => openSection(s)} />,
    },
    { id: "usage", title: "토큰·사용량", hint: "이 PC의 모든 Claude Code·Codex 사용량 · 한도 · 프로젝트 예산 · 절약 모드", body: <UsageView runner={runner} /> },
    { id: "reports", title: "변경 보고서", hint: "여러 AI가 고친 것을 팀이 읽고 동의한 뒤 커밋", body: <ReportsView runner={runner} /> },
    { id: "preview", title: "프리뷰", hint: "프로젝트를 띄워 PC·폰 화면을 찍고 보고서에 붙임", body: <PreviewView runner={runner} /> },
    { id: "identity", title: "신원 확인", hint: "지금 접속한 사람 · 이 PC의 서명 키 · 커밋마다 누구의 PC에서 누가(사람·AI) 쓴 변경인지, 서명 뒤 바뀌지 않았는지", body: <IdentityView runner={runner} /> },
    { id: "library", title: "자료실", hint: "hwp·pdf·docx·pptx·xlsx·자막·영상·노션을 읽어 두고 자료마다 볼 사람 정하기", body: <LibraryView runner={runner} /> },
    { id: "shelves", title: "서가", hint: "문서·결정·회의록·자료·노트를 한 분류표로 · 낡은 글 · 겹치는 글 · 문서와 코드 대조", body: <ShelvesView runner={runner} /> },
    { id: "trouble", title: "트러블슈팅 노트", hint: "팀이 겪은 증상 · 해 본 것 · 원인 · 해결, 사람과 AI의 댓글", body: <TroubleView runner={runner} /> },
    { id: "structure", title: "구조 맞추기", hint: "브랜치마다 다른 폴더 구조 비교 · 옮기기 계획 · 모든 AI가 읽는 안내 파일", body: <StructureView runner={runner} /> },
    { id: "sidework", title: "남는 토큰 보조 업무", hint: "한도가 남고 아무도 안 쓸 때 빈 곳을 찾아 읽기 전용으로 조사", body: <SideworkView runner={runner} /> },
    { id: "nodes", title: "남는 기기", hint: "쉬는 PC와 공기계가 시험·빌드·로컬 모델 일을 가져가 돌림", body: <NodesView runner={runner} /> },
    { id: "kmap", title: "지식 지도", hint: "문서·결정·사람·코드 폴더가 어떻게 이어지나 · 문서 없는 코드 · 낡을 수 있는 문서", body: <KmapSection runner={runner} /> },
    { id: "activity", title: "활동 기록과 나를 배우는 에이전트", hint: "누가 언제 무엇을 했나 · 오늘 일지 · 사용 분석과 패치노트로 만든 내 작업 방식 메모", body: <ActivityView runner={runner} /> },
    { id: "knowledge", title: "프로젝트 지식", hint: "예전에 정한 것 묻기 · 안내 페이지", body: <KnowledgeView runner={runner} /> },
    { id: "minutes", title: "회의록", hint: "토론·작업반 대화·붙여 넣은 글 → 결정·할 일·남은 질문", body: <MinutesView runner={runner} /> },
    { id: "skills", title: "스킬 공유", hint: "사람과 AI가 함께 고치는 SKILL.md", body: <SkillsView runner={runner} /> },
    { id: "new", title: "새 작업", hint: "세션 하나를 세부 설정으로 시작", body: <NewTaskForm runner={runner} draft={draft} collapsible={false} onStarted={() => setTab("watch")} /> },
    { id: "takeover", title: "이어받기", hint: "다른 AI가 하던 대화·기억 그대로", body: <TakeoverView runner={runner} onStarted={() => setTab("watch")} /> },
    { id: "webai", title: "웹 AI와 붙여 넣기로", hint: "커넥터 없이 claude.ai·ChatGPT·Gemini와 묶음을 주고받아 고친 파일·인계 기록·부탁을 읽어 들임", body: <WebAiRelay runner={runner} onReports={() => openSection("reports")} /> },
    {
      id: "log",
      title: "작업 내역",
      hint: "끝난 세션·인계 기록",
      body: (
        <div className="space-y-3">
          <WorkLogView runner={runner} onDraft={reuse} onPlaybook={toPlaybook} />
          <HandoffView runner={runner} onDraft={reuse} />
        </div>
      ),
    },
    { id: "playbook", title: "난제 해결 사전", hint: "겪은 문제와 푼 방법", body: <PlaybookView key={playbookDraft ? "draft" : "list"} runner={runner} draft={playbookDraft} onDraftConsumed={() => setPlaybookDraft(null)} /> },
    { id: "products", title: "제품", hint: "이 PC의 프로젝트", body: <ProductsView runner={runner} onDraft={fromProduct} /> },
    { id: "pm", title: "방향과 팀 기억", hint: "프로젝트 PM", body: <PmView runner={runner} /> },
    { id: "issues", title: "이슈 맡기기", hint: "라벨 붙은 GitHub 이슈를 승인하면 시작", body: <IssueWatchPanel runner={runner} /> },
    { id: "agents", title: "에이전트 연결", hint: "Pickle 같은 외부 AI가 DevHub를 손발로", body: <AgentsPanel runner={runner} /> },
    { id: "remote", title: "원격 접속", hint: "폰 연결 QR · 웹 AI 연결", body: <RemotePanel tunnel={runner.tunnel} runner={runner} /> },
    {
      id: "notify",
      title: "알림",
      hint: "브라우저 알림 · 메신저",
      body: (
        <div className="space-y-3">
          <NotifyBar attention={attention} />
          <MessengerBar runner={runner} />
        </div>
      ),
    },
    { id: "supervisor", title: "관제 AI", hint: "슈퍼바이저 · 판단 엔진", body: <SupervisorBar runner={runner} /> },
    { id: "connection", title: "러너 연결", hint: "주소 · 토큰", body: <RunnerSettingsBar settings={runner.settings} status={runner.status} nextRetryAt={runner.nextRetryAt} rttMs={runner.rttMs} onSave={runner.updateSettings} onConnect={runner.connect} error={runner.lastError} /> },
    { id: "events", title: "이벤트 기록", hint: "러너가 한 일", body: <EventLog events={runner.events} sessions={runner.sessions} /> },
    { id: "app", title: "앱 설치", hint: "홈 화면에 추가", body: <AppPanel /> },
  ];
  const byId = new Map(sections.map((x) => [x.id, x]));
  /** One tool, folded, under the step it belongs to: titled by when you would reach for it. */
  const tool = (id: Section) => {
    const x = byId.get(id)!;
    return (
      <section key={id} id={`section-${id}`} className="card scroll-mt-3">
        <button className="flex min-h-12 w-full items-center gap-2 px-3 text-left" aria-expanded={section === id} onClick={() => setSection(section === id ? null : id)}>
          <span className="min-w-0 flex-1">
            <span className="block text-sm">{PLACE[id].when}</span>
            <span className="block truncate text-xs text-muted">{x.title}</span>
          </span>
          <span className="shrink-0 text-xs text-muted">{section === id ? "접기" : "열기"}</span>
        </button>
        {section === id && <div className="border-t border-border p-3">{x.body}</div>}
      </section>
    );
  };
  /** The step's main tool, open without a click. */
  const main = (id: Section) => (
    <section id={`section-${id}`} className="card scroll-mt-3 p-3">
      {byId.get(id)!.body}
    </section>
  );
  const others = (t: Tab, skip: Section[] = []) => {
    const list = (Object.keys(PLACE) as Section[]).filter((id) => PLACE[id].tab === t && !skip.includes(id) && byId.has(id));
    return list.length ? (
      <div className="space-y-2">
        <h3 className="px-1 pt-2 text-xs font-medium text-muted">필요할 때</h3>
        {list.map(tool)}
      </div>
    ) : null;
  };
  const step = STEPS.find((x) => x.id === tab);
  const stepHead = step && (
    <div className="px-1">
      <h2 className="text-base font-semibold">
        <span className="mr-1.5 text-muted">{step.n}</span>
        {step.label}
      </h2>
      <p className="text-xs text-muted">{step.lead}</p>
    </div>
  );
  const stepNext = step?.next && (
    <button className="btn mt-2 min-h-11 w-full justify-between" onClick={() => setTab(step.next!.tab)}>
      <span className="text-xs text-muted">다음</span>
      <span>{step.next.label}</span>
    </button>
  );
  const page = (body: React.ReactNode) => (
    <div className="h-full space-y-3 overflow-y-auto px-3 py-3">
      {stepHead}
      {body}
      {stepNext}
    </div>
  );

  const content = (
    <>
      {tab === "plan" &&
        page(
          <>
            {main("charter")}
            {others("plan", ["charter"])}
          </>,
        )}
      {tab === "assign" && (
        <div className="flex h-full flex-col">
          <AsksBar runner={runner} onOpen={() => openSection("control")} />
          <div className="min-h-0 flex-1">
            <RoomView runner={runner} onOpenTerminal={setTermId} onOpenLog={() => openSection("log")} />
          </div>
          <details className="border-t border-border">
            <summary className="flex min-h-11 cursor-pointer items-center px-3 text-xs text-muted">말 대신 다른 방법으로 맡기기 · 밤새 맡기기 · 다른 AI가 하던 일 이어받기</summary>
            <div className="max-h-[50vh] space-y-2 overflow-y-auto px-3 pb-3">{others("assign")}</div>
          </details>
        </div>
      )}
      {tab === "watch" &&
        page(
          <>
            <DoctorBar runner={runner} onOpenTerminal={setTermId} />
            <CatchupBar runner={runner} />
            <QueueBar runner={runner} />
            <SessionsSection runner={runner} />
            <LinksBar runner={runner} onOpenTerminal={setTermId} />
            <DebateView runner={runner} />
            <CrewView runner={runner} />
            <Link href="/control/office" className="card flex min-h-10 items-center gap-2 px-3 py-2.5 text-sm hover:bg-surface-2">
              <span className="font-medium">AI 사무실</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted">AI들이 하는 일을 3D 사무실로 보기</span>
            </Link>
            {others("watch")}
          </>,
        )}
      {tab === "review" &&
        page(
          <>
            {main("inbox")}
            {others("review", ["inbox"])}
          </>,
        )}
      {tab === "record" &&
        page(
          <>
            {main("log")}
            {others("record", ["log"])}
          </>,
        )}
      {tab === "settings" && (
        <div className="h-full space-y-2 overflow-y-auto px-3 py-3">
          <h2 className="px-1 text-base font-semibold">설정</h2>
          {(Object.keys(PLACE) as Section[]).filter((id) => PLACE[id].tab === "settings").map(tool)}
        </div>
      )}
    </>
  );

  return (
    <>
      <Shell runner={runner} tab={tab} setTab={setTab} desktop={desktop}>
        {content}
      </Shell>
      {termSession ? <TerminalScreen session={termSession} runner={runner} onClose={() => setTermId(null)} /> : null}
      <OverlapDialog runner={runner} onOpenSession={() => setTab("watch")} />
    </>
  );
}

/** Changes the AIs left for a person, so step 4 shows when there is something to check. */
function useInboxCount(runner: RunnerApi): number {
  const { settings, status, worklog, info } = runner;
  const [n, setN] = useState(0);
  useEffect(() => {
    if (status !== "open" || info?.demo) return;
    let stale = false;
    const load = () =>
      runnerFetch<{ items: unknown[] }>(settings, "/inbox")
        .then((r) => !stale && setN(r.items.length))
        .catch(() => undefined);
    void load();
    const t = setInterval(load, 60_000);
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [settings, status, info?.demo, worklog.length]);
  return n;
}

function Shell({ runner, tab, setTab, desktop, children }: { runner: RunnerApi; tab: Tab; setTab: (t: Tab) => void; desktop: boolean; children: React.ReactNode }) {
  const attention = runner.sessions.filter((s) => s.status === "running" && needsAttention(s)).length;
  const running = runner.sessions.filter((s) => s.status === "running").length;
  const conn =
    runner.status === "open"
      ? { text: "연결됨", cls: "bg-ok" }
      : runner.status === "connecting"
        ? { text: "연결 중", cls: "bg-warn animate-pulse" }
        : runner.status === "reconnecting"
          ? { text: "다시 연결 중", cls: "bg-warn animate-pulse" }
          : runner.status === "unauthorized"
            ? { text: "토큰 오류", cls: "bg-danger" }
            : { text: "끊김", cls: "bg-danger" };
  const waiting = useInboxCount(runner);
  const badges: Partial<Record<Tab, { badge?: number; warn?: boolean }>> = { watch: { badge: attention || running || undefined, warn: attention > 0 }, review: { badge: waiting || undefined, warn: waiting > 0 } };
  const tabs: Array<{ id: Tab; label: string; n?: number; badge?: number; warn?: boolean }> = STEPS.map((x) => ({ id: x.id, label: x.label, n: x.n, ...badges[x.id] }));
  const gear = (
    <button className={`btn min-h-9 px-2 text-xs ${tab === "settings" ? "border-accent" : ""}`} onClick={() => setTab("settings")} aria-current={tab === "settings" ? "page" : undefined}>
      설정
    </button>
  );
  const header = (
    <header className="flex items-center gap-2 border-b border-border px-4 py-2.5">
      <span className="text-base font-semibold">DevHub</span>
      <span className="ml-auto flex items-center gap-1.5 text-xs text-muted">
        <span className={`inline-block h-2 w-2 rounded-full ${conn.cls}`} />
        {conn.text}
        {runner.status === "open" && running > 0 && <span>· 실행 {running}</span>}
      </span>
      {runner.status !== "open" && runner.status !== "connecting" && (
        <button className="btn min-h-9 px-2 text-xs" onClick={runner.connect}>
          {runner.status === "reconnecting" ? "지금 연결" : "다시 연결"}
        </button>
      )}
      {gear}
    </header>
  );
  const tabButton = (t: (typeof tabs)[number], vertical: boolean) => (
    <button
      key={t.id}
      className={`relative flex min-h-14 items-center justify-center gap-1.5 text-[14px] ${vertical ? "justify-start rounded-md px-3" : "flex-col"} ${tab === t.id ? "text-foreground" : "text-muted"} ${vertical && tab === t.id ? "bg-surface-2" : ""}`}
      onClick={() => setTab(t.id)}
      aria-current={tab === t.id ? "page" : undefined}
    >
      {!vertical && tab === t.id && <span className="absolute inset-x-8 top-0 h-0.5 rounded-full bg-accent" />}
      <span className="font-medium">
        {vertical && t.n ? <span className="mr-1.5 text-xs text-muted">{t.n}</span> : null}
        {t.label}
      </span>
      {t.badge ? <span className={`min-w-4 rounded-full px-1 text-center text-[10px] leading-4 ${vertical ? "" : "absolute right-[30%] top-2"} ${t.warn ? "bg-warn text-black" : "bg-surface-2 text-muted"}`}>{t.badge}</span> : null}
    </button>
  );

  if (desktop) {
    return (
      <div className="card grid h-[calc(100vh-6rem)] min-h-[560px] grid-cols-[11rem_minmax(0,1fr)] overflow-hidden">
        <nav className="flex flex-col gap-1 border-r border-border p-2" aria-label="관제 메뉴">
          <span className="px-3 py-2 text-base font-semibold">DevHub</span>
          {tabs.map((t) => tabButton(t, true))}
          <button className={`mt-auto flex min-h-11 items-center rounded-md px-3 text-sm ${tab === "settings" ? "bg-surface-2 text-foreground" : "text-muted"}`} onClick={() => setTab("settings")} aria-current={tab === "settings" ? "page" : undefined}>
            설정
          </button>
          <span className="flex items-center gap-1.5 px-3 py-2 text-xs text-muted">
            <span className={`inline-block h-2 w-2 rounded-full ${conn.cls}`} />
            {conn.text}
          </span>
        </nav>
        <div className="flex min-h-0 flex-col">
          <DemoBanner demo={runner.info?.demo} />
          <TunnelBanner tunnel={runner.tunnel} runner={runner} />
          <div className="min-h-0 flex-1">{children}</div>
        </div>
      </div>
    );
  }
  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-background" style={{ paddingTop: "env(safe-area-inset-top)" }}>
      {header}
      <DemoBanner demo={runner.info?.demo} />
      <TunnelBanner tunnel={runner.tunnel} runner={runner} />
      <div className="min-h-0 flex-1">{children}</div>
      <nav className="grid grid-cols-5 border-t border-border bg-surface" style={{ paddingBottom: "env(safe-area-inset-bottom)" }} aria-label="관제 메뉴">
        {tabs.map((t) => tabButton(t, false))}
      </nav>
    </div>
  );
}

function SupervisorBar({ runner }: { runner: RunnerApi }) {
  const { supervisor, status } = runner;
  const usage = supervisor?.usage;
  return (
    <section className="card flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2 text-sm">
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          className="h-4 w-4 accent-accent"
          checked={supervisor?.enabled ?? false}
          disabled={!supervisor || status !== "open"}
          onChange={(e) => runner.setSupervisor({ enabled: e.target.checked })}
        />
        <span className="font-medium">슈퍼바이저</span>
      </label>
      <label className="flex items-center gap-2 text-xs text-muted">
        기본 정책
        <select
          className="input min-h-9 w-auto"
          value={supervisor?.defaultPolicy ?? "assist"}
          disabled={!supervisor || status !== "open"}
          onChange={(e) => runner.setSupervisor({ defaultPolicy: e.target.value as Policy })}
        >
          {policyOptions.map((p) => (
            <option key={p} value={p}>
              {policyLabel[p]}
            </option>
          ))}
        </select>
      </label>
      <span className="text-xs text-muted">
        판단 엔진 <span className="text-foreground">{supervisor?.brain ?? "-"}</span>
        {supervisor?.brainModel ? <span className="font-mono"> · {supervisor.brainModel}</span> : null}
      </span>
      {usage && (
        <span className="text-xs text-muted sm:ml-auto">
          호출 {usage.brainCalls}
          {usage.brainErrors ? <span className="text-danger"> (오류 {usage.brainErrors})</span> : null} · 입력 {usage.inputTokens.toLocaleString()} · 출력 {usage.outputTokens.toLocaleString()} 토큰
        </span>
      )}
      {supervisor?.metrics && (
        <div className="flex w-full flex-wrap gap-x-4 gap-y-1 border-t border-border pt-2 text-xs text-muted">
          {metricItems(supervisor.metrics).map((m) => (
            <span key={m.label} title={m.hint}>
              {m.label} <span className={m.warn ? "text-warn" : "text-foreground"}>{m.value}</span>
            </span>
          ))}
          {supervisor.metrics.writeError ? <span className="text-danger">판단 기록 저장 실패 · 이벤트 로그 확인</span> : null}
        </div>
      )}
    </section>
  );
}

function SessionsSection({ runner }: { runner: RunnerApi }) {
  const { sessions, workspaces, status } = runner;
  const [filter, setFilter] = useState<Filter>("all");
  const visible = useMemo(() => {
    const list = sessions.filter((s) => (filter === "running" ? s.status === "running" : filter === "attention" ? needsAttention(s) : true));
    const rank = (x: (typeof list)[number]) => (needsAttention(x) ? 0 : x.status === "running" ? 1 : 2);
    return [...list].sort((a, b) => rank(a) - rank(b) || b.createdAt - a.createdAt);
  }, [sessions, filter]);
  const attentionCount = sessions.filter(needsAttention).length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {(
          [
            ["all", `전체 ${sessions.length}`],
            ["running", `실행 중 ${sessions.filter((s) => s.status === "running").length}`],
            ["attention", `주의 ${attentionCount}`],
          ] as Array<[Filter, string]>
        ).map(([f, label]) => (
          <button key={f} className={`btn min-h-9 ${filter === f ? "border-accent text-foreground" : ""} ${f === "attention" && attentionCount ? "text-warn" : ""}`} onClick={() => setFilter(f)}>
            {label}
          </button>
        ))}
        <button
          className="btn ml-auto min-h-9"
          disabled={!sessions.some((s) => s.status !== "running")}
          onClick={() => runner.remove(sessions.filter((s) => s.status !== "running").map((s) => s.id))}
        >
          끝난 세션 정리
        </button>
      </div>
      {visible.length === 0 ? (
        <div className="card p-8 text-center text-sm text-muted">{status === "open" ? "세션이 없습니다. 새 작업에서 시작하거나, PC에서 dclaude로 Claude Code를 켜면 여기 나타납니다." : "러너에 연결되면 세션이 표시됩니다."}</div>
      ) : (
        <div className="grid gap-3 xl:grid-cols-2">
          {visible.map((s) => (
            <SessionCard key={s.id} session={s} workspace={workspaces[s.id]} runner={runner} />
          ))}
        </div>
      )}
    </div>
  );
}
