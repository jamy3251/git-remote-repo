# DevHub 사업 모델과 요금제

2026-12-12 기준 제안. 가격은 출시 전 가설이며, 검증 계획은 맨 아래 적었다. 화면에 쓰는 요금 정보는 `web/lib/plans.ts`에 한 벌만 둔다(요금제 페이지 `/pricing`과 소개 페이지가 같은 데이터를 읽음).

## 1. 시장에서 확인한 것

시장 조사는 2026-12-12에 했다. 회사 공식 페이지를 직접 본 것은 [공식], 언론이나 2차 자료는 [보도]로 표시했다. 숫자는 원문에서 다시 확인한 뒤 써야 한다.

### 비슷한 도구의 요금과 계량

| 분야 | 서비스 | 가격(월) | 계량 방식 | 출처 |
|---|---|---|---|---|
| 코딩 에이전트 | Claude [공식] | Pro $20, Max $100, Ultra $200, Team $25·$125, Enterprise 좌석 $20 + 사용량 | 5시간 창 + 주간 한도 | [claude.com/pricing](https://claude.com/pricing) |
| 코딩 에이전트 | OpenAI Codex [공식] | Plus $20, Pro $100~500, Business $20~25 | 2026-04부터 API 토큰 단위 크레딧 | [learn.chatgpt.com](https://learn.chatgpt.com/docs/pricing) |
| 코딩 에이전트 | GitHub Copilot [공식] | Pro $10, Pro+ $39, Business $19, Enterprise $39 | 2026-06부터 AI Credits(토큰을 API 단가로 차감), 조직 예산 | [GitHub 블로그](https://blog.github.com/news-insights/company-news/github-copilot-is-moving-to-usage-based-billing/) |
| 코딩 에이전트 | Cursor → Grok Build [공식] | Plus $8 ~ Ultra $200, Teams $30~200 | 주간 공동 풀 + 선불 크레딧 | [docs.grok.com](https://docs.grok.com/build/agents-window/help/account-and-billing/pricing) |
| 코드 리뷰 | CodeRabbit [보도] | 개발자당 $24~30, 공개 저장소 무료 | PR을 연 사람 수 | [docs.coderabbit.ai](https://docs.coderabbit.ai/management/plans.md) |
| 코드 리뷰 | Greptile [미확인] | 좌석 $30, 리뷰 50건 포함, 초과 1건 $1 | 리뷰 건수 | [sacra.com](https://sacra.com/c/greptile) |
| 오케스트레이션 | Conductor [보도] | 2026-11 Meta 인수, 클라우드 11-20 종료 | | [TechCrunch](https://techcrunch.com/2026/11/04/meta-acquires-ai-coding-startup-conductor/) |
| 오케스트레이션 | Vibe Kanban [보도] | 운영사 2026-04 폐업, 커뮤니티 유지 | | [GitHub](https://github.com/BloopAI/vibe-kanban) |
| 국내 협업 | 플로우 [공식] | 사용자당 9,000~28,000원, 최소 5석, 무료 등급 없음, AI 크레딧 500~5,000 | 크레딧 | [flow.team/price](https://flow.team/price) |
| 협업 | Linear [보도] | $10·$16, 에이전트는 별도 AI 크레딧 | 크레딧 | [linear.app/pricing](https://linear.app/pricing.md) |
| 협업 | Atlassian Rovo Dev [공식] | 사용자당 $20(월 2,000 크레딧), 초과 1크레딧 $0.01 | 조직 공유 크레딧 | [Atlassian](https://support.atlassian.com/subscriptions-and-billing/docs/how-billing-works-for-rovo-dev-standard) |

### 사용자가 화낸 것과 칭찬한 것

- **반발의 공통점:** 반발은 계량 방식이 바뀔 때, 그리고 남은 양이 보이지 않을 때 일어났다.
  - Cursor의 2025-06 "무제한" 오해와 환불: [TechCrunch](https://techcrunch.com/2025/07/07/cursor-apologizes-for-unclear-pricing-changes-that-upset-users/)
  - Claude Code 주간 한도 축소 논란: [The Register](https://www.theregister.com/2026/01/05/claude_devs_usage_limits/), [BleepingComputer](https://bleepingcomputer.com/news/artificial-intelligence/anthropic-is-cutting-claude-codes-current-weekly-limits-by-17-percent)
  - Copilot 토큰 과금 전환 직후 "한 달 치를 몇 시간에": [The Register](https://www.theregister.com/ai-and-ml/2026/06/02/github-copilot-users-threaten-exit-as-metered-billing-kicks-in/5249826)
  - Antigravity의 숫자 없는 "넉넉한 한도": [The Register](https://www.theregister.com/2026/03/12/users_protest_as_google_antigravity/)
- **칭찬받은 사례:** 칭찬은 투명성에 모였다. Amp는 API 단가에 마진을 붙이지 않고, Replit은 실행 전에 비용을 확인받고, Copilot·Rovo는 조직 단위 예산을 둔다.
- **승인 피로:** 승인 창을 반복해서 누르다 보면 읽지 않게 된다는 글이 많다.
  - [Atomic Object](https://spin.atomicobject.com/permission-fatigue-claude-code/)
  - [dev.to](https://dev.to/akaranjkar08/continue-yn-why-ai-permission-fatigue-is-the-biggest-ux-crisis-nobodys-measuring-o5)
  - AI가 쓴 코드는 검토 부담을 늘린다는 조사: [arXiv 2611.18939](https://arxiv.org/abs/2611.18939)
  - 이 글들은 DevHub 목적 맞춤 조사(깊게)로 찾았다.

### 우리가 비집고 들어갈 자리

1. **중립 관제가 비어 있다.** 각 회사는 자기 도구만 보여 준다. 여러 회사의 에이전트와 사용량을 한 화면에서 보는 관제는 구조적으로 제3자가 맡을 자리다.
2. **"사람이 동의한 것만"이 비어 있다.** 업계는 에이전트가 스스로 고치고 배포하는 쪽으로 간다(플로우 2026-06 시연 포함). 그런데 사용자 쪽 불만은 승인 피로와 검토 부담이다. 승인을 없애는 대신 읽을 양을 줄이는 결재 흐름은 아직 자리가 비어 있다.
3. **사라지지 않는 도구가 필요하다.** 오케스트레이터가 인수되거나 폐업했다(Conductor, Vibe Kanban). 로컬 우선, 기록은 저장소 안 파일, 핵심 공개라는 조합 자체가 판매 논리가 된다.

## 2. 사업 모델

**로컬 무료, 서버·팀 유료(open core).**

- **무료로 두는 것:** 내 PC에서 도는 것은 잠그지 않는다. 러너, 관제, 보고서, 장부, 지식, 조사가 여기에 든다. 핵심 러너는 소스를 공개한다.
- **돈을 받는 것:** 우리 쪽에 비용이 드는 것만 받는다.
  - 고정 주소 중계(폰 접속)
  - 관리형 카카오톡 발송과 재전송
  - 암호화 백업
  - 팀 동기화(여러 사람 러너의 보고서·결재·감사)
  - 호스팅 AI 호출(내 키가 없는 사람의 관제 AI, 호스팅 웹 검색)
- **되팔지 않는 것:** 에이전트 토큰은 각자의 Claude·Codex 구독으로 쓴다. 호스팅 AI 크레딧은 API 정가를 그대로 차감하고 마진은 요금제 값에 둔다. 사용자는 남은 양을 원 단위로 본다.

## 3. 요금제

| | 무료 | Plus | Ultra | Corporation |
|---|---|---|---|---|
| 대상 | 혼자 쓰는 개발자·학생 | 여러 PC와 폰으로 일하는 개인 | 밤새 에이전트를 돌리는 1인 회사·파워 유저 | AI 에이전트를 함께 쓰는 팀·기업 |
| 월 | 0원 | 9,900원(연간 7,900원) | 29,000원(연간 23,000원) | 사용자당 19,000원(연간 15,000원), 3명부터 |
| 연결 PC | 1대 | 3대 | 제한 없음 | 사람마다 3대 |
| 폰 접속 | 내 터널 | 고정 주소 | 고정 주소 | 고정 주소 + 팀 로그인 |
| 알림 | 텔레그램·디스코드 | + 카카오톡, 확인 안 하면 재전송 | 같음 | + 팀 채널, 담당자 지정 |
| 관제 AI 크레딧(내 키 없을 때) | 없음 | 월 3,000원어치 | 월 12,000원어치, 상한 직접 지정 | 사람당 5,000원어치, 팀 공유 |
| 목적 맞춤 조사 | 빠르게 + 내 Claude로 깊게 | + 주 1회 자동 다시 보기(새 자료 알림) | + 호스팅 웹 검색 월 40회 | 팀 공유 조사함 |
| 이야기·기여 나무 | 내 PC | 공개 링크(포트폴리오) | 공개 링크 | 팀·분기 회고 |
| 백업 | 없음(git·파일) | 암호화 5GB | 50GB, 90일 버전 | 감사 기록 1년 |
| 팀 | | | | 팀 결재함, 역할·권한, 사람·프로젝트·도구별 예산, 규칙 템플릿 |
| 기업 | | | | Enterprise(견적): SSO(SAML)·SCIM, 구축형·망분리, 사내 LLM, SLA, 세금계산서 |

### 왜 이 값인가

- **Plus 9,900원:** Copilot Pro $10, Claude Pro $20보다 낮게 잡았다. 이미 AI 구독을 내는 사람이 하나 더 내도 부담 없는 선이다.
  - 원가: 중계 트래픽, 백업 5GB, 카카오 발송, 크레딧 3,000원.
  - 크레딧을 다 쓰는 사람이 30%라고 가정하면 공헌이익률은 약 60%다(가정이며 베타 실측으로 바꿀 것).
- **Ultra 29,000원:** Copilot Pro+ $39보다 낮다. 크레딧 12,000원과 호스팅 웹 검색 40회가 원가의 대부분이고, 상한을 사용자가 정하므로 손실이 열려 있지 않다.
- **Corporation 19,000원:** 플로우 Standard(18,000원), Copilot Business($19), CodeRabbit($24) 사이에 둔다. 플로우처럼 최소 5석으로 막으면 작은 팀이 못 들어오므로 최소를 3석으로 낮췄다.
- **연간 할인 약 20%:** 국내 관행(플로우 20~25%)에 맞췄다.

### 한도 원칙(반발 사례에서 가져옴)

1. 모든 한도는 숫자로 적고, 화면에 남은 양을 늘 보여 준다(토큰·사용량 화면을 그대로 쓴다).
2. 계량 방식은 출시 후 바꾸지 않는다. 바꿔야 하면 90일 전에 알리고 기존 가입자는 1년간 예전 방식을 쓴다.
3. 초과 과금은 사용자가 상한을 정했을 때 그 상한까지만 생긴다. 크레딧이 떨어지면 관제 AI가 규칙 기반 판단으로 바뀔 뿐 일은 멈추지 않는다.
4. 요금제를 내려도 로컬 기록은 그대로 남고, 백업은 90일간 내려받을 수 있다.

## 4. 요금제별로 사용자가 쓰는 흐름

업그레이드는 화면을 막는 방식이 아니라 그 기능이 필요해지는 순간에 제안한다.

| 순간 | 보여 줄 것 | 이어지는 요금제 |
|---|---|---|
| 두 번째 PC에서 러너를 켬 | "이 PC를 같은 화면에 묶을까요? Plus 14일 무료" | Plus |
| 터널 설정에서 막힘(ngrok 키 없음) | "고정 주소로 바로 열기" | Plus |
| 급한 알림을 15분 동안 확인하지 않음 | "카카오톡으로도 받기" | Plus |
| 이야기 화면에서 "내려받기" | "공개 링크로 포트폴리오에 붙이기" | Plus |
| 결재함에 밤새 쌓인 보고서 20건 이상, 대기열 사용 | "밤샘 대기열·PC 나누기" | Ultra |
| 관제 AI 크레딧 80% 소진 | 남은 양과 상한 설정, 내 키 연결 안내를 먼저 보여 주고 업그레이드는 그다음 | Ultra 또는 내 키 |
| 보고서 검토 링크를 다른 사람에게 보냄 | 받은 사람은 로그인 없이 읽기, 동의하려면 팀 초대 | Corporation 14일 |
| 저장소 규칙에서 "AI 책임자 자기 동의 금지"를 켬 | "팀원이 함께 결재하려면" | Corporation |

**측정할 것:** 다음 다섯 가지를 잰다.
- 활성화: 첫 보고서를 만든 뒤 하루 안에 동의함
- 주간 활성 러너 수
- 무료에서 Plus로 넘어가는 비율: 목표 3~5%
- 팀 전환 신호: 두 번째 사람이 검토함
- 관제 AI 크레딧 소진율: 원가 확인용

## 5. 검증 계획(가격은 가설)

1. **비공개 베타 30명(국내):** 4주 동안 반 클릭 결제 버튼(가짜 문 아님, 대기 명단 + 선결제 환불 보장)으로 Plus·Ultra 의향을 잰다.
2. **가격 질문:** Van Westendorp 4문항 설문을 베타 종료 때 돌린다.
3. **팀 시범 5곳:** 3개월 무료로 쓰게 하고, 다음을 센다.
   - 결재함으로 줄어든 검토 시간(성적표의 "커밋까지 걸린 시간" 비교)
   - 되돌린 커밋 수
4. **수정 판단:** 원가(중계·카카오·크레딧)를 실측해 공헌이익률이 40% 아래면 크레딧 양을 고친다. 계량 방식은 그대로 둔다.
