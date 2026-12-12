/**
 * Plans: the one place the pricing page, the landing page and (later) the runner's limits read from.
 * Proposed prices before launch (docs/business/bm-pricing.md has the reasoning and sources).
 *
 * Rules that come from what users of other tools were angry about:
 * - What runs on your PC is never locked. Paid plans add what needs our servers or a team.
 * - We do not resell Claude or Codex tokens. Your own subscription runs your agents.
 * - Every limit is a number, shown with what is left. No overage without a cap you set.
 */

export type PlanId = "free" | "plus" | "ultra" | "corp";

export interface Plan {
  id: PlanId;
  name: string;
  who: string;
  /** KRW per month (per user for corp), billed monthly; null = quote. */
  monthly: number | null;
  /** KRW per month when paid yearly. */
  yearly: number | null;
  unit: string;
  /** Shown next to the yearly price (e.g. minimum seats). */
  note?: string;
  pitch: string;
  limits: Array<{ label: string; value: string }>;
  adds: string[];
  cta: string;
}

export const PLANS: Plan[] = [
  {
    id: "free",
    name: "무료",
    who: "혼자 쓰는 개발자, 학생",
    monthly: 0,
    yearly: 0,
    unit: "",
    pitch: "내 PC에서 도는 것은 전부 무료입니다. 핵심 러너는 소스를 공개합니다.",
    limits: [
      { label: "연결 PC", value: "1대" },
      { label: "에이전트 세션", value: "제한 없음(PC 사양만큼)" },
      { label: "관제 AI", value: "내 Claude Code·API 키 사용" },
      { label: "폰 접속", value: "내 터널(ngrok)" },
      { label: "보관", value: "내 PC에 무기한" },
    ],
    adds: [
      "세션 관제·폰 답장·텔레그램/디스코드 알림",
      "변경 보고서·결재함·저장소 규칙(보호 경로·동의 수)",
      "토큰·사용량 장부(Claude·Codex 합산, 주간 한도·예산)",
      "프로젝트 지식·회의록·프리뷰·이야기와 기여 나무",
      "목적 맞춤 조사(빠르게, 깊게는 내 Claude Code로)",
    ],
    cta: "내려받기",
  },
  {
    id: "plus",
    name: "Plus",
    who: "여러 PC와 폰으로 일하는 개인",
    monthly: 9900,
    yearly: 7900,
    unit: "월",
    pitch: "설정 없이 어디서나 닿고, 알림이 반드시 옵니다.",
    limits: [
      { label: "연결 PC", value: "3대를 한 화면에" },
      { label: "고정 주소 폰 접속", value: "포함(터널 설정 불필요)" },
      { label: "관제 AI 크레딧", value: "월 3,000원어치, API 정가 그대로 차감" },
      { label: "암호화 백업", value: "5GB(보고서·지식·이야기)" },
      { label: "조사 다시 보기", value: "주 1회 자동, 새 자료만 알림" },
    ],
    adds: ["카카오톡 알림(관리형)과 꼭 닿는 알림 재전송", "기여 나무·이야기 공개 링크(포트폴리오용)", "PC를 바꿔도 이어지는 설정·스킬"],
    cta: "14일 써 보기",
  },
  {
    id: "ultra",
    name: "Ultra",
    who: "AI 에이전트로 밤새 일을 돌리는 1인 회사·파워 유저",
    monthly: 29000,
    yearly: 23000,
    unit: "월",
    pitch: "사람이 자는 동안 일은 쌓이고, 아침엔 결재만 합니다.",
    limits: [
      { label: "연결 PC", value: "제한 없음" },
      { label: "관제 AI 크레딧", value: "월 12,000원어치, 상한은 직접 지정" },
      { label: "암호화 백업", value: "50GB, 90일 버전" },
      { label: "깊은 조사", value: "호스팅 웹 검색 월 40회(내 Claude 없어도)" },
      { label: "예약·대기열", value: "제한 없음" },
    ],
    adds: ["밤샘 대기열과 PC 사이 작업 나누기", "모델 바꾸면 얼마 아끼는지 주간 절약 보고서", "AI 성적표 1년 추이, 순찰 자동 조치 규칙", "우선 지원"],
    cta: "14일 써 보기",
  },
  {
    id: "corp",
    name: "Corporation",
    who: "AI 에이전트를 함께 쓰는 개발팀·기업",
    monthly: 19000,
    yearly: 15000,
    unit: "사용자·월",
    note: "3명부터",
    pitch: "누가 맡긴 AI가 무엇을 바꿨고, 누가 동의했고, 얼마 썼는지 팀 전체가 봅니다.",
    limits: [
      { label: "팀 결재함", value: "팀원 러너의 보고서를 한곳에서 검토·동의" },
      { label: "역할·권한", value: "관리자·검토자·작성자, 저장소별" },
      { label: "감사 기록", value: "1년 보관, CSV·API 내보내기" },
      { label: "예산", value: "사람·프로젝트·도구별 월 예산과 멈춤" },
      { label: "로그인", value: "Google·GitHub, SSO(SAML)·SCIM은 Enterprise" },
    ],
    adds: ["팀 규칙 템플릿 일괄 적용(보호 경로, AI 책임자 자기 동의 금지)", "팀 성적표·이야기(분기 회고)", "세금계산서·연간 계약", "Enterprise: 구축형·망분리 설치, 사내 LLM 연결, SLA (견적)"],
    cta: "팀으로 써 보기",
  },
];

export const PLAN_FAQ: Array<{ q: string; a: string }> = [
  { q: "Claude나 Codex 요금도 여기서 내나요?", a: "아닙니다. 에이전트는 각자의 Claude·Codex 구독이나 API 키로 돕니다. DevHub는 토큰을 되팔지 않습니다. 관제 AI 크레딧은 내 키가 없을 때만 쓰고, API 정가를 그대로 차감하며 남은 양을 항상 보여 줍니다." },
  { q: "한도를 넘으면 어떻게 되나요?", a: "크레딧이 떨어지면 관제 AI는 규칙 기반 판단으로 바뀌고 일은 계속됩니다. 초과 과금은 직접 상한을 정했을 때만, 그 상한까지만 생깁니다." },
  { q: "요금제를 내리면 데이터는요?", a: "내 PC에 있는 기록은 그대로입니다. 백업과 팀 기능만 멈추고, 백업은 90일 동안 내려받을 수 있습니다." },
  { q: "코드가 DevHub 서버로 가나요?", a: "무료와 Plus·Ultra의 관제는 내 PC에서 돕니다. 서버로 가는 것은 알림 문구, 암호화된 백업, 팀 결재에 필요한 보고서뿐이고 코드 본문은 보고서에 넣은 캡처 범위만 갑니다. 구축형은 서버도 사내에 둡니다." },
  { q: "회사가 사라지면요?", a: "핵심 러너는 소스를 공개하고, 모든 기록은 저장소 안 파일(.devhub)과 git에 있습니다. 서비스가 멈춰도 로컬 관제는 그대로 씁니다." },
];

export const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;
