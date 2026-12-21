"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { PlaybookInput, Policy } from "@/lib/runner/protocol";
import { useRunner, type RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { useAttention } from "@/lib/runner/use-attention";
import { attentionCount } from "@/lib/runner/connection";
import { latest } from "@/lib/runner/icon-badge";
import { useIconBadge, useLooking } from "@/lib/runner/use-icon-badge";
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
import { NewRoom, ProjectRoom, roomBusy, roomWaiting, useCrew } from "@/components/control/room-view";
import { Feed, useAlerts } from "@/components/control/feed";
import { OutsideSessions, useOutside } from "@/components/control/outside-sessions";
import { TogetherView } from "../together/together-view";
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
import { WebWork } from "@/components/control/web-code";
import { ProductsView, type ProductDraft } from "@/components/products/products-view";
import { needsAttention, policyLabel, policyOptions } from "@/components/control/labels";

type Filter = "all" | "running" | "attention";
/**
 * Laid out like a chat app. On the left, places to talk (the control AI, one room per project) and four pages that
 * fill by themselves as work moves: what we build, what runs now, what waits for you, what was done. Anything else
 * is picked from "+" (or "/" typed in a composer) and opens beside the conversation. Nothing is a list to browse.
 */
type Page = "charter" | "work" | "review" | "record" | "settings";
type View = { kind: "chat"; room: string } | { kind: "page"; page: Page };
type Section = "tell" | "debate" | "crew" | "webai" | "invite" | "charter" | "agenda" | "sync" | "structure" | "sidework" | "nodes" | "trouble" | "shelves" | "duet" | "inbox" | "team" | "access" | "git" | "news" | "library" | "kmap" | "activity" | "identity" | "story" | "research" | "control" | "usage" | "reports" | "knowledge" | "minutes" | "preview" | "skills" | "new" | "takeover" | "agents" | "issues" | "log" | "playbook" | "products" | "pm" | "remote" | "notify" | "supervisor" | "connection" | "events" | "app";

/** These are pages, not things to open beside the conversation. */
const PAGE_OF: Partial<Record<Section, Page>> = { charter: "charter", inbox: "review", log: "record" };

const PAGES: Array<{ id: Exclude<Page, "settings">; label: string; lead: string }> = [
  { id: "charter", label: "기획 기준", lead: "무엇을 왜 만드는지. 모든 AI가 이 글을 먼저 읽고, 벗어나면 사람에게 묻습니다." },
  { id: "work", label: "작업 중", lead: "지금 도는 AI와 사람을 기다리는 곳. 끝나면 확인할 것으로 넘어갑니다." },
  { id: "review", label: "확인할 것", lead: "AI가 바꾼 것. 동의한 것만 합칩니다." },
  { id: "record", label: "기록", lead: "끝난 세션과 인계 기록. 다음 사람과 다음 AI가 여기서 이어받습니다." },
];

/** What "+" offers, by the moment it belongs to. Each says what you do, not what the feature is called. */
const ACTIONS: Array<{ group: string; items: Array<{ id: Section; label: string; hint: string }> }> = [
  {
    group: "같이 정하기",
    items: [
      { id: "agenda", label: "투표 올리기", hint: "방향이 갈릴 때 선택지마다 장단점을 놓고" },
      { id: "debate", label: "AI끼리 토론시키기", hint: "Claude·Codex·로컬 모델의 의견을 듣고 결론을 안건으로" },
      { id: "research", label: "근거 조사시키기", hint: "학술·GitHub·웹·내 프로젝트에서" },
      { id: "sync", label: "생각 맞춰 보기", hint: "같은 질문에 각자 답하고 비교" },
      { id: "invite", label: "친구 초대하기", hint: "링크 하나로 우리 방에, 친구의 AI도 함께" },
      { id: "team", label: "새 팀원 맞이하기", hint: "지금 진행·첫 할 일·버디를 정리" },
      { id: "pm", label: "방향·팀 기억 적기", hint: "프로젝트 PM" },
    ],
  },
  {
    group: "맡기기",
    items: [
      { id: "tell", label: "모든 AI에게 한 번에 말하기", hint: "켜져 있는 Claude·Codex 전부에게 같은 말을, 답은 한곳에" },
      { id: "crew", label: "여러 AI에게 나눠 맡기기", hint: "목표를 나눠 역할마다 맞는 AI가" },
      { id: "duet", label: "맡겨 두고 자리 비우기", hint: "중요한 순간에만 확인을 기다림" },
      { id: "new", label: "직접 골라 세션 시작", hint: "폴더·AI·권한을 고름" },
      { id: "takeover", label: "하던 대화 이어받기", hint: "Claude Code·Codex·웹 AI(claude.ai·ChatGPT) 대화의 흐름 그대로" },
      { id: "webai", label: "웹 AI와 같이 일하기", hint: "claude.ai·ChatGPT에 코드를 열고 고침 받기, 커넥터 없으면 붙여 넣기" },
      { id: "issues", label: "GitHub 이슈 맡기기", hint: "라벨 붙은 이슈를 승인하면 시작" },
      { id: "nodes", label: "쉬는 기기에 맡기기", hint: "다른 PC·공기계가 시험·빌드" },
      { id: "sidework", label: "남는 토큰으로 조사", hint: "한도가 남을 때 읽기 전용으로" },
    ],
  },
  {
    group: "살피기",
    items: [
      { id: "reports", label: "변경 보고서 읽기", hint: "여러 AI가 고친 것을 한 번에" },
      { id: "preview", label: "화면 찍어 보기", hint: "PC·폰 크기로" },
      { id: "git", label: "깃·CI 보기", hint: "이 줄은 왜 · 브랜치 · 릴리스 노트" },
      { id: "identity", label: "누가 쓴 변경인지", hint: "사람·AI · 서명" },
      { id: "control", label: "전부 멈추기·비용 한도", hint: "총괄 통제 · 막힘 레이더" },
      { id: "usage", label: "토큰 남은 양", hint: "이 PC의 Claude Code·Codex" },
      { id: "events", label: "러너가 한 일", hint: "이벤트 하나하나" },
    ],
  },
  {
    group: "남기기·찾기",
    items: [
      { id: "knowledge", label: "예전에 정한 것 묻기", hint: "프로젝트 지식" },
      { id: "minutes", label: "회의록 만들기", hint: "대화에서 결정·할 일·남은 질문" },
      { id: "playbook", label: "푼 문제 적어 두기", hint: "난제 해결 사전" },
      { id: "trouble", label: "못 푼 문제 같이 적기", hint: "트러블슈팅 노트" },
      { id: "library", label: "자료 넣기", hint: "hwp·pdf·docx·노션" },
      { id: "shelves", label: "문서 정리 상태", hint: "낡은 글 · 겹치는 글 · 문서와 코드 대조" },
      { id: "kmap", label: "지식 지도", hint: "문서 없는 코드 · 낡을 수 있는 문서" },
      { id: "structure", label: "폴더 구조 맞추기", hint: "브랜치마다 다른 구조" },
      { id: "skills", label: "스킬 나누기", hint: "SKILL.md" },
      { id: "story", label: "기여 나무 보기", hint: "누가 무엇을 해 왔나" },
      { id: "activity", label: "오늘 한 일 돌아보기", hint: "활동 기록 · 내 작업 방식" },
      { id: "news", label: "오늘 볼 소식", hint: "내 의존성의 보안 공지 · 새 판" },
    ],
  },
];

const SETTINGS: Array<{ id: Section; label: string }> = [
  { id: "remote", label: "폰·밖에서 들어오기" },
  { id: "notify", label: "알림" },
  { id: "supervisor", label: "관제 AI" },
  { id: "access", label: "계정과 공유" },
  { id: "agents", label: "밖의 AI 연결" },
  { id: "products", label: "이 PC의 프로젝트" },
  { id: "connection", label: "러너 연결" },
  { id: "app", label: "앱 설치" },
];

const LABEL: Partial<Record<Section, string>> = Object.fromEntries([...ACTIONS.flatMap((g) => g.items.map((x) => [x.id, x.label])), ...SETTINGS.map((x) => [x.id, x.label])]);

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
  const crew = useCrew(runner);
  const friends = useFriendRooms(runner);
  const alerts = useAlerts(runner).list;
  const waiting = useInboxCount(runner);
  const fromUrl = typeof window !== "undefined" && !!new URLSearchParams(window.location.search).get("cwd");
  const [view, setView] = useState<View>({ kind: "chat", room: "관제" });
  const looking = useLooking();
  const inRoom = (r: FriendRoom) => looking && view.kind === "chat" && view.room === FRIENDS + r.root;
  const outside = useOutside(runner);
  useIconBadge({
    title: "관제 · DevHub",
    count: attentionCount(runner.sessions) + alerts.filter((a) => !a.ackedAt).length + friends.rooms.reduce((n, r) => n + (inRoom(r) ? 0 : friends.unread(r)), 0),
    newsAt: latest(...runner.worklog.map((w) => w.endedAt), ...runner.chat.map((c) => (c.role === "assistant" ? c.ts : 0)), ...alerts.map((a) => a.at), ...friends.rooms.map((r) => (r.last?.kind === "system" ? r.last.at : 0)), ...outside.map((s) => (s.state === "waiting" ? s.since : 0))),
  });
  const [peek, setPeek] = useState<Section | null>(fromUrl ? "new" : null);
  const [menu, setMenu] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [setting, setSetting] = useState<Section>("remote");
  const [termId, setTermId] = useState<string | null>(null);
  // `/control?cwd=...` (from the products page) opens the new-task form on that folder.
  const [draft, setDraft] = useState<TaskDraft | null>(() => {
    const cwd = new URLSearchParams(window.location.search).get("cwd");
    return cwd ? { cwd, prompt: "", nonce: Date.now() } : null;
  });
  const [playbookDraft, setPlaybookDraft] = useState<PlaybookInput | null>(null);
  const termSession = termId ? runner.sessions.find((s) => s.id === termId) : undefined;

  const go = (v: View) => {
    setView(v);
    setDrawer(false);
  };
  const page = (p: Page) => go({ kind: "page", page: p });
  const [tell, setTell] = useState(0);
  const openSection = (s: Section) => {
    setMenu(false);
    if (s === "tell") {
      setTell((n) => n + 1);
      return go({ kind: "chat", room: "관제" });
    }
    const p = PAGE_OF[s];
    if (p) return page(p);
    if (SETTINGS.some((x) => x.id === s)) {
      setSetting(s);
      return page("settings");
    }
    setPeek(s);
  };
  const toWork = () => {
    setPeek(null);
    page("work");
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

  // Ctrl+K anywhere opens the same menu as "+".
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setMenu((m) => !m);
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  const sections: Array<{ id: Section; title: string; hint: string; body: React.ReactNode }> = [
    { id: "invite", title: "친구 초대 · 우리 방", hint: "링크 하나로 들어와 같이 대화하고 투표, 친구의 AI도 함께", body: <InviteView runner={runner} /> },
    { id: "charter", title: "기획 기준", hint: "대주제 · 확정 기획 · 기술 스택 공지 · 맡은 사람 · 기준에서 벗어난 작업에 답하기", body: <CharterView runner={runner} /> },
    { id: "agenda", title: "안건과 투표", hint: "방향이 갈리면 선택지마다 장단점을 놓고 투표, 결과는 기획 기준으로", body: <AgendaView runner={runner} /> },
    { id: "sync", title: "생각 맞추기", hint: "같은 질문에 각자 답하고 비교 · 시키는 방향 비교 · 기준에서 나온 제안", body: <SyncView runner={runner} /> },
    { id: "duet", title: "듀엣 · 맡겨 두기", hint: "크든 작든 맡기고 자리를 비우면 계속 진행, 중요한 순간에만 확인을 기다림", body: <DuetView runner={runner} onOpenInbox={() => openSection("inbox")} /> },
    { id: "inbox", title: "결재함", hint: "AI가 남긴 변경 · 한꺼번에 동의 · 확인 안 한 알림 · 성적표", body: <InboxView runner={runner} onOpenReports={() => openSection("reports")} /> },
    { id: "debate", title: "토론방", hint: "CLI·로컬 모델·웹 AI가 함께 토론하고 결론을 안건으로", body: <DebateView runner={runner} onStarted={() => toWork()} startOpen /> },
    { id: "crew", title: "작업반", hint: "목표를 나눠 역할마다 맞는 AI 중 가장 싼 쪽이 맡음", body: <CrewView runner={runner} /> },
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
    { id: "new", title: "새 작업", hint: "세션 하나를 세부 설정으로 시작", body: <NewTaskForm runner={runner} draft={draft} collapsible={false} onStarted={() => toWork()} /> },
    { id: "takeover", title: "이어받기", hint: "다른 AI가 하던 대화·기억 그대로, 웹 대화 가져오기·프로젝트 연결·지식으로", body: <TakeoverView runner={runner} onStarted={() => toWork()} /> },
    { id: "webai", title: "웹 AI와 같이 일하기", hint: "claude.ai·ChatGPT가 연 프로젝트의 코드를 읽고 고침을 냄 · 적용은 사람이", body: <WebWork runner={runner} onReports={() => openSection("reports")} onConnect={() => openSection("remote")} /> },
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

  const running = runner.sessions.filter((s) => s.status === "running").length;
  const stuck = runner.sessions.filter((s) => s.status === "running" && needsAttention(s)).length;
  /** Things that came up by themselves and wait for a person, shown where you already are. */
  const needs = (
    <>
      <AsksBar runner={runner} onOpen={() => openSection("control")} />
      {waiting > 0 && (
        <button className="flex min-h-10 w-full items-center gap-2 border-b border-border bg-accent/5 px-3 text-left text-sm" onClick={() => page("review")}>
          <span className="min-w-0 flex-1">AI가 바꾼 것 {waiting}개가 확인을 기다립니다</span>
          <span className="shrink-0 text-xs text-accent">확인할 것</span>
        </button>
      )}
    </>
  );

  const board = view.kind === "chat" ? (crew.boards.find((b) => b.root === view.room) ?? null) : null;
  const friendRoom = view.kind === "chat" && view.room.startsWith(FRIENDS) ? (friends.rooms.find((r) => FRIENDS + r.root === view.room) ?? null) : null;
  // While the room is open, what is said there is read: leaving it does not mark one's own words as new.
  const openSeq = friendRoom?.last?.seq ?? 0;
  const { see } = friends;
  useEffect(() => {
    if (friendRoom && openSeq && looking) see(friendRoom);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSeq, friendRoom?.root, looking]);
  const title =
    view.kind === "chat" ? (view.room === "관제" ? "관제" : view.room === "+" ? "새 방" : friendRoom ? `우리 방 · ${friendRoom.project}` : (board?.name ?? "방")) : view.page === "settings" ? "설정" : PAGES.find((p) => p.id === view.page)!.label;

  const pageBody = (p: Page) => {
    const lead = PAGES.find((x) => x.id === p)?.lead;
    const wrap = (body: React.ReactNode, wide = false) => (
      <div className="h-full overflow-y-auto">
        <div className={`mx-auto space-y-3 px-4 py-5 ${wide ? "max-w-6xl" : "max-w-3xl"}`}>
          {lead && <p className="text-sm text-muted">{lead}</p>}
          {body}
        </div>
      </div>
    );
    if (p === "charter") return wrap(byId.get("charter")!.body);
    if (p === "review") return wrap(byId.get("inbox")!.body);
    if (p === "record") return wrap(byId.get("log")!.body);
    if (p === "work")
      return wrap(
        <>
          {waiting > 0 && (
            <button className="card flex min-h-11 w-full items-center gap-2 border-accent px-3 text-left text-sm" onClick={() => page("review")}>
              <span className="min-w-0 flex-1">끝난 일 {waiting}개가 확인을 기다립니다</span>
              <span className="shrink-0 text-xs text-accent">확인할 것으로</span>
            </button>
          )}
          <DoctorBar runner={runner} onOpenTerminal={setTermId} />
          <CatchupBar runner={runner} />
          <QueueBar runner={runner} />
          <SessionsSection runner={runner} />
          <OutsideSessions runner={runner} list={outside} onAll={() => openSection("takeover")} />
          <LinksBar runner={runner} onOpenTerminal={setTermId} />
          <DebateView runner={runner} liveOnly />
          <CrewView runner={runner} liveOnly />
          <Link href="/control/office" className="card flex min-h-10 items-center gap-2 px-3 py-2.5 text-sm hover:bg-surface-2">
            <span className="font-medium">AI 사무실</span>
            <span className="min-w-0 flex-1 truncate text-xs text-muted">AI들이 하는 일을 3D 사무실로 보기</span>
          </Link>
        </>,
        true,
      );
    // Settings: a list on the left and the chosen one on the right, like any app's settings.
    return (
      <div className="grid h-full min-h-0 md:grid-cols-[13rem_minmax(0,1fr)]">
        <nav className="flex gap-1 overflow-x-auto border-b border-border p-2 md:flex-col md:overflow-visible md:border-b-0 md:border-r" aria-label="설정">
          {SETTINGS.map((x) => (
            <button key={x.id} className={`shrink-0 rounded-md px-3 py-2 text-left text-sm ${setting === x.id ? "bg-surface-2 text-foreground" : "text-muted hover:text-foreground"}`} onClick={() => setSetting(x.id)}>
              {x.label}
            </button>
          ))}
        </nav>
        <div className="min-h-0 overflow-y-auto p-4">
          <div className="mx-auto max-w-3xl">{byId.get(setting)?.body}</div>
        </div>
      </div>
    );
  };

  const main =
    view.kind === "page" ? (
      pageBody(view.page)
    ) : view.room === "관제" ? (
      <Feed runner={runner} onOpenTerminal={setTermId} onOpenLog={() => page("record")} onCommand={() => setMenu(true)} top={needs} tell={tell} className="h-full" />
    ) : friendRoom ? (
      <TogetherView key={friendRoom.root} embed={{ settings: runner.settings, project: friendRoom.root }} />
    ) : view.room === "+" ? (
      <NewRoom runner={runner} folders={crew.folders} onMade={(root) => (crew.refresh(), go({ kind: "chat", room: root }))} />
    ) : board ? (
      <ProjectRoom key={board.root} b={board} members={crew.members} runner={runner} onChanged={crew.refresh} onCommand={() => setMenu(true)} />
    ) : (
      <p className="p-6 text-center text-sm text-muted">{crew.open ? "이 방을 읽는 중…" : "러너에 연결되면 대화방이 보입니다."}</p>
    );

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

  const item = (key: string, label: React.ReactNode, active: boolean, onClick: () => void, extra?: { badge?: number; warn?: boolean; busy?: boolean; hash?: boolean }) => (
    <button key={key} className={`flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm ${active ? "bg-surface-2 text-foreground" : "text-muted hover:bg-surface-2/60 hover:text-foreground"}`} onClick={onClick} aria-current={active ? "page" : undefined}>
      {extra?.hash && <span className="w-3 text-center text-muted">#</span>}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {extra?.busy && <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />}
      {extra?.badge ? <span className={`min-w-4 rounded-full px-1 text-center text-[10px] leading-4 ${extra.warn ? "bg-warn text-black" : "bg-surface-2 text-muted"}`}>{extra.badge}</span> : null}
    </button>
  );
  const isChat = (room: string) => view.kind === "chat" && view.room === room;
  const isPage = (p: Page) => view.kind === "page" && view.page === p;
  const pageExtra: Partial<Record<Page, { badge?: number; warn?: boolean }>> = { work: { badge: stuck || running || undefined, warn: stuck > 0 }, review: { badge: waiting || undefined, warn: waiting > 0 } };

  const sidebar = (
    <nav className="flex h-full min-h-0 flex-col gap-0.5 overflow-y-auto bg-surface p-2" aria-label="관제 메뉴">
      <div className="flex items-center gap-2 px-2 pb-2 pt-1">
        <span className="text-base font-semibold">DevHub</span>
        <span className="ml-auto flex items-center gap-1.5 text-xs text-muted" title={conn.text}>
          <span className={`inline-block h-2 w-2 rounded-full ${conn.cls}`} />
          {runner.status !== "open" ? conn.text : null}
        </span>
      </div>
      {runner.status !== "open" && runner.status !== "connecting" && (
        <button className="btn mx-1 mb-1 min-h-9 text-xs" onClick={runner.connect}>
          {runner.status === "reconnecting" ? "지금 연결" : "다시 연결"}
        </button>
      )}
      <p className="px-2 pb-1 pt-2 text-[11px] font-medium text-muted">대화</p>
      {item("관제", "관제", isChat("관제"), () => go({ kind: "chat", room: "관제" }), { hash: true, badge: stuck || undefined, warn: stuck > 0 })}
      {friends.rooms.map((r) => item(FRIENDS + r.root, `우리 방 · ${r.project}`, isChat(FRIENDS + r.root), () => (friends.see(r), go({ kind: "chat", room: FRIENDS + r.root })), { hash: true, badge: isChat(FRIENDS + r.root) ? undefined : friends.unread(r) || undefined, warn: true }))}
      {crew.boards.map((b) => item(b.root, b.name, isChat(b.root), () => go({ kind: "chat", room: b.root }), { hash: true, badge: roomWaiting(b) || undefined, warn: true, busy: roomBusy(b) }))}
      {crew.open && item("+", <span className="text-xs">+ 프로젝트 방 열기</span>, isChat("+"), () => go({ kind: "chat", room: "+" }))}
      <p className="px-2 pb-1 pt-4 text-[11px] font-medium text-muted">페이지</p>
      {PAGES.map((p) => item(p.id, p.label, isPage(p.id), () => page(p.id), pageExtra[p.id]))}
      <div className="mt-auto space-y-0.5 pt-4">
        {item("menu", "+ 다른 방법 고르기", false, () => setMenu(true))}
        {item("settings", "설정", isPage("settings"), () => page("settings"))}
      </div>
    </nav>
  );

  const peekPanel = peek && byId.get(peek) && (
    <aside className={desktop ? "flex min-h-0 w-[30rem] shrink-0 flex-col border-l border-border" : "fixed inset-0 z-50 flex flex-col bg-background"} style={desktop ? undefined : { paddingTop: "env(safe-area-inset-top)" }} aria-label={LABEL[peek] ?? byId.get(peek)!.title}>
      <header className="flex min-h-12 items-center gap-2 border-b border-border px-3">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{LABEL[peek] ?? byId.get(peek)!.title}</span>
        <button className="btn min-h-9 px-3 text-xs" onClick={() => setPeek(null)}>
          닫기
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">{byId.get(peek)!.body}</div>
    </aside>
  );

  const head = (
    <header className="flex min-h-12 items-center gap-2 border-b border-border px-3">
      {!desktop && (
        <button className="btn min-h-9 px-3 text-xs" onClick={() => setDrawer(true)} aria-label="대화와 페이지">
          목록
        </button>
      )}
      <span className="min-w-0 flex-1 truncate text-sm font-semibold">
        {view.kind === "chat" && view.room !== "+" && <span className="mr-1 text-muted">#</span>}
        {title}
      </span>
      {!desktop && pageExtra.review?.badge && view.kind === "chat" ? (
        <button className="rounded-full bg-warn px-2 text-[11px] leading-5 text-black" onClick={() => page("review")}>
          확인 {waiting}
        </button>
      ) : null}
      <button className="btn min-h-9 px-3 text-xs" onClick={() => setMenu(true)} title="다른 방법 고르기 (Ctrl+K)">
        +
      </button>
    </header>
  );

  const center = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {head}
      <DemoBanner demo={runner.info?.demo} />
      <TunnelBanner tunnel={runner.tunnel} runner={runner} />
      <div className="min-h-0 flex-1">{main}</div>
    </div>
  );

  return (
    <>
      {desktop ? (
        <div className="card flex h-[calc(100vh-6rem)] min-h-[560px] overflow-hidden">
          <div className="w-60 shrink-0 border-r border-border">{sidebar}</div>
          {center}
          {peekPanel}
        </div>
      ) : (
        <div className="fixed inset-0 z-40 flex flex-col bg-background" style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}>
          {center}
          {drawer && (
            <div className="fixed inset-0 z-50 flex" onClick={() => setDrawer(false)}>
              <div className="h-full w-72 max-w-[85vw] border-r border-border" style={{ paddingTop: "env(safe-area-inset-top)" }} onClick={(e) => e.stopPropagation()}>
                {sidebar}
              </div>
              <div className="flex-1 bg-black/50" />
            </div>
          )}
          {peekPanel}
        </div>
      )}
      {menu && <ActionMenu onPick={openSection} onClose={() => setMenu(false)} />}
      {termSession ? <TerminalScreen session={termSession} runner={runner} onClose={() => setTermId(null)} /> : null}
      <OverlapDialog runner={runner} onOpenSession={toWork} />
    </>
  );
}

/** "+": pick one way to act, by what you want to do. Type to narrow it down. */
function ActionMenu({ onPick, onClose }: { onPick: (s: Section) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const flat = useMemo(() => {
    const k = q.trim().toLowerCase();
    return ACTIONS.flatMap((g) => g.items.map((x) => ({ ...x, group: g.group }))).filter((x) => !k || `${x.label} ${x.hint} ${x.group}`.toLowerCase().includes(k));
  }, [q]);
  const pick = (s: Section | undefined) => s && onPick(s);
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50 sm:items-start sm:pt-[12vh]" onClick={onClose}>
      <div className="flex max-h-[80vh] w-full flex-col overflow-hidden rounded-t-xl border border-border bg-surface shadow-xl sm:max-w-lg sm:rounded-xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="다른 방법 고르기">
        <input
          autoFocus
          className="w-full border-b border-border bg-transparent px-4 py-3 text-[15px] outline-none placeholder:text-muted"
          placeholder="무엇을 할까요? (예: 투표, 토론, 이어받기)"
          value={q}
          onChange={(e) => (setQ(e.target.value), setAt(0))}
          onKeyDown={(e) => {
            if (e.key === "Escape") return onClose();
            if (e.key === "ArrowDown") setAt((n) => Math.min(n + 1, flat.length - 1));
            else if (e.key === "ArrowUp") setAt((n) => Math.max(n - 1, 0));
            else if (e.key === "Enter" && !e.nativeEvent.isComposing) pick(flat[at]?.id);
            else return;
            e.preventDefault();
          }}
        />
        <div className="min-h-0 flex-1 overflow-y-auto py-1" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
          {flat.length === 0 && <p className="px-4 py-6 text-center text-sm text-muted">맞는 것이 없습니다. 관제에 말로 시켜 보세요.</p>}
          {flat.map((x, i) => (
            <div key={x.id}>
              {(i === 0 || flat[i - 1].group !== x.group) && <p className="px-4 pb-1 pt-3 text-[11px] font-medium text-muted">{x.group}</p>}
              <button className={`flex w-full items-baseline gap-3 px-4 py-2 text-left ${i === at ? "bg-surface-2" : "hover:bg-surface-2/60"}`} onMouseEnter={() => setAt(i)} onClick={() => pick(x.id)}>
                <span className="shrink-0 text-sm">{x.label}</span>
                <span className="min-w-0 truncate text-xs text-muted">{x.hint}</span>
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

const FRIENDS = "friends:";
type FriendRoom = { root: string; project: string; guests: string[]; said: number[]; last: { seq: number; at: number; who: string; kind: string; text: string } | null };
const SEEN_KEY = "devhub.roomSeen";

/** Rooms a friend can still come into: they show as channels by themselves once someone is invited. */
function useFriendRooms(runner: RunnerApi) {
  const { settings, status, info, rev } = runner;
  const [rooms, setRooms] = useState<FriendRoom[]>([]);
  const [seen, setSeen] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(window.localStorage.getItem(SEEN_KEY) ?? "{}") as Record<string, number>;
    } catch {
      return {};
    }
  });
  useEffect(() => {
    if (status !== "open" || info?.demo) return;
    let stale = false;
    const read = () =>
      runnerFetch<{ rooms: FriendRoom[] }>(settings, "/rooms")
        .then((r) => !stale && setRooms(r.rooms))
        .catch(() => undefined);
    void read();
    const t = setInterval(read, 20_000);
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [settings, status, info?.demo, rev.rooms]);
  const see = (r: FriendRoom) => {
    if (!r.last) return;
    const next = { ...seen, [r.root]: r.last.seq };
    setSeen(next);
    try {
      window.localStorage.setItem(SEEN_KEY, JSON.stringify(next));
    } catch {
      /* private window */
    }
  };
  /** How many times a friend (or an AI there) spoke since this room was last open here. */
  const unread = (r: FriendRoom) => r.said.filter((seq) => seq > (seen[r.root] ?? 0)).length;
  return { rooms, see, unread };
}

/** Changes the AIs left for a person, so "확인할 것" shows when there is something to check. */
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
