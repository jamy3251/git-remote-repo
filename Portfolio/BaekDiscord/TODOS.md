# TODOS — DevHub

2026-11-13 설계 점검(`docs/designs/devhub-next-20261113.md`)에서 미룬 항목.

## 권한 단계가 있는 기기 토큰 (C6)
- **What:** 기기 토큰에 읽기 전용 / 입력 가능 / 세션 생성 단계.
- **Why:** 터널로 접속한 기기마다 할 수 있는 일을 다르게.
- **Context:** 기기 토큰(계획 P3)이 먼저 있어야 한다. 사용자가 1명인 동안은 쓸 곳이 없다.
- **Effort:** 사람 M / CC S. **Priority:** P3. **Depends on:** P3 기기 토큰.

## 안드로이드용 프로토콜 JSON 스키마 생성 (C8)
- **What:** `packages/protocol`에서 JSON 스키마를 뽑아 Kotlin 타입 검증.
- **Why:** 프로토콜의 세 번째 구현(Kotlin)이 조용히 어긋나는 것을 막는다.
- **Context:** 지금은 공용 JSON 픽스처로 대신한다. 안드로이드가 읽는 메시지 종류가 10개를 넘으면 전환.
- **Effort:** 사람 M / CC S. **Priority:** P3.

## SQLite 저장소 (C4)
- **What:** `runner/src/store/` 뒤를 SQLite로 교체.
- **Why:** 판단 기록 질의와 조인.
- **Context:** 판단 기록 1만 건 초과 또는 기기 테이블에 조인이 필요해질 때.
- **Effort:** 사람 M / CC S. **Priority:** P3. **Depends on:** P1 저장 모듈.

## 작업 큐와 예산 (C14)
- 완료(2026-11-28): 대기열, 시간 제한, Claude 1회 실행의 `--max-budget-usd`. 완료(2026-11-28): 대기열을 러너 재시작 뒤에도 남기기(`.data/queue.json`). 완료(2026-11-28): 대화형 Claude 세션의 비용 상한(러너가 대화 기록의 추정 비용을 30초마다 확인). 남은 것: Codex 세션의 비용 상한. **Priority:** P3.

## 하루 브리핑 (C15)
- 완료(2026-11-28): 인계 기록 기반 팀 브리핑(`NOTIFY_BRIEFING_AT`). 작업 내역·제품 상태를 섞는 개인 브리핑은 아직. **Priority:** P3.

## 지시 템플릿 (C16)
- 완료(2026-11-28): `.devhub/templates` 팀 템플릿(불러오기, 저장). 변수 치환은 없음.

## 비용 대시보드 (C17)
- 완료(2026-11-28): Claude 세션별 토큰과 추정 비용(대화 기록에서 계산, `--session-id`로 기록 찾기), 작업 내역의 오늘·7일·사람별 합계, 완료 알림의 추정 금액.
- 남은 것: Codex 세션 비용, 기간별 추이 그래프, 가격표 갱신(`runner/src/usage.ts`, 2026-11-03 기준).
- **Effort:** 사람 M / CC S. **Priority:** P3.

## worktree 격리 (C12)
- 완료(2026-11-28): 세션별 worktree(현재 상태에서 시작, sparse checkout, 적용/버리기). 완료(2026-11-28): git에 없던 새 파일도 작업 공간에 복사, "브랜치로 남기기"(브랜치에 커밋). 완료(2026-11-28): 브랜치를 푸시해 PR 만들기(`gh pr create`). 남은 것: 적용이 충돌할 때 3-way 병합. **Priority:** P2.

## 폰 탭 4개 축소와 "더 보기"
- **What:** 폰 하단 탭을 1차 탭 4개로 줄이고 나머지는 "더 보기"로.
- **Why:** 탭이 6개이고 기능이 붙을 때마다 늘어난다.
- **Context:** 1차 동안은 "새 탭 추가 금지" 규칙으로 버틴다. 답 대기열이 자리 잡은 뒤 실제 사용 빈도를 보고 4개를 고른다.
- **Effort:** 사람 M / CC S. **Priority:** P2.

## 데스크톱 3단 고정 레이아웃
- **What:** 세션 목록, 선택 세션 터미널과 피드, 관제 AI의 3단.
- **Effort:** 사람 M / CC S. **Priority:** P3.

## DESIGN.md
- **What:** `/design-consultation`으로 디자인 시스템 문서 작성.
- **Context:** 지금은 `globals.css` 토큰 11개와 `devhub-control.md`의 상태 표가 전부다.
- **Effort:** 사람 M / CC S. **Priority:** P3.

## 커뮤니티와 문서 편의
- **What:** 기여 안내, 이슈 템플릿, 문서 검색, 시작 시간 자동 계측.
- **Context:** 정체성 결정(본인 전용 / 포트폴리오 / 제품)이 "남도 쓰는 제품"으로 날 때만.
- **Effort:** 사람 M / CC S. **Priority:** P3.

## 출력 방송 성능 측정
- **What:** 세션 출력이 폭주할 때 러너 메모리와 지연을 재는 측정.
- **Context:** 역압 한도(클라이언트당 4MB)는 넣지만 실제 수치는 없다. 이 PC는 메모리 부족 이력이 있다.
- **Effort:** 사람 S / CC S. **Priority:** P3.

## Codex 세션의 구조화 신호
- 완료(2026-11-28): Codex 0.15x hook(SessionStart·UserPromptSubmit·PermissionRequest·PostToolUse·Stop)을 실행별 `-c`로 붙여 확정 신호와 인계 기록 맥락을 받음. 실물 확인(0.154). 남은 것: Codex 권한 요청 자율 승인(Codex 승인 키 확인 필요, hook의 PermissionRequest decision 응답 활용 검토), Codex 세션 비용(대화 기록 token_count). **Priority:** P2.

## 자율 정책 허용 목록
- 완료(2026-11-28): hook 권한 요청은 허용 목록(읽기 전용 도구, 세션 폴더 안 편집, 프로젝트 `.claude/settings.json`의 allow, deny 우선)에 있을 때만 자율 승인. 완료(2026-11-28): 승인 카드의 "승인하고 허용 목록에 추가"(가장 좁은 규칙을 저장소 `.claude/settings.json`에). 남은 것: hook 없는 세션(화면 판정)의 권한 메뉴는 여전히 엔진 제안 기준. **Priority:** P2.

## diff 사본 정리
- 완료(2026-11-28): 러너 시작 때 작업 내역에서 빠진 항목의 사본을 지운다(`pruneDiffs`).
- **Context:** 사본 하나는 60KB 상한이다. 지금은 지우지 않는다.
- **Effort:** 사람 S / CC S. **Priority:** P3.

## 인계 기록 후속 (2026-11-28)
- 완료(2026-11-28): 대화형 Claude 세션에도 기록 읽히기(SessionStart hook), 남은 일 끝남 표시("끝낸 남은 일").
- **대화형 세션이 실제로 기록 파일을 쓰는지:** 맥락을 받는 것까지만 실물로 확인했다. 긴 대화 끝에 파일을 쓰는 비율을 실제 사용으로 본다. **Priority:** P2.
- 완료(2026-11-28) **Codex 대화형:** Codex hook(SessionStart)으로 기록을 읽는다.
- **지금 누가 무엇을 하는지:** 기록은 커밋·푸시 뒤에야 보인다. 실시간 공유는 서버가 필요해 2026-11-13 범위 밖 결정과 부딪친다. **Priority:** P3.
- 완료(2026-11-28): 오래된 기록 정리(`devhubctl handoff compact`).

## 디자인 점검에서 미룬 것 (2026-11-28)
- 완료(2026-11-28): 목표 없는 세션도 지시 첫 줄을 제목으로(`promptLine`).
- 상단 내비게이션이 7개다. 컴파일러와 팀 다이제스트를 "더 보기"로 묶는 안. **Priority:** P3.
- `/console`은 이번 점검에서 캡처가 실패해 보지 못했다. **Priority:** P3.
- 완료(2026-11-28): 폰 하단 탭 6개가 5칸 격자라 마지막 탭이 둘째 줄로 밀리던 것.

## 조사에서 나온 다음 후보 (2026-11-28)
- 완료(2026-11-28) **비용 집계:** OpenTelemetry 수집기 대신 대화 기록의 토큰으로 세션별·사람별 추정 비용을 보여 준다(설정 없이 동작). 실제 청구액과 맞춰 보는 것은 OTel이나 Admin API가 필요하다.
- 완료(2026-11-28) **공유 권한 목록:** 저장소에 커밋한 `.claude/settings.json` allow/deny를 자율 승인 허용 목록으로 쓴다.
- **이슈 자동 처리:** 라벨이 붙은 이슈를 주기적으로 대기열에 넣기. 사람 확인 없이 돌면 위험해 승인 단계가 먼저. **Priority:** P3.

## PM AI 후속 (2026-11-28)
- 완료(2026-11-28): 프로젝트별 PM(방향 문서·계획·다음 작업 제안·두 AI 의견·결정 기록), 슈퍼바이저가 방향 안에서 답함. 실물 확인(claude-cli 엔진, Claude·Codex 의견).
- **열린 제안을 팀과 공유:** 지금은 러너에만 있다. `.devhub/plan.md`에 "제안됨" 표시를 넣을지. **Priority:** P3.
- 완료(2026-11-28) **PM 제안 작업의 테스트 실행:** 제안에 필요한 명령을 붙이고 시작할 때 그 세션에만 `--allowedTools`로 허용(실물 확인: 테스트 7개 실행). 관제 대화에서 PM 상태 보기·시작·결정(pm_status 등).
- **PM 비용 표시:** 검토·정리 호출의 토큰은 판단 엔진 집계에만 섞여 있다. 프로젝트별로 따로. **Priority:** P3.

## CaCaoTalk에서 가져온 협업 (2026-11-29)
- 완료(2026-11-29): 팀 기억(다른 사람이 확정해야 AI에게 전함, 같은 주제 충돌, 90일 다시 보기), 자리 비운 동안 한 줄, CaCaoTalk과 같은 방식의 서명 웹훅. 실물 확인: Claude 세션이 확정된 기억을 그대로 받음, 별도 수신기가 서명 검증 통과.
- **CaCaoTalk 방에 카드로 보내기:** CaCaoTalk T18(기록 입구: 방 관리자 기기가 만든 입구 키, 서명한 카드를 방에 암호화해 넣음)이 생기면 서명 웹훅을 연결. CaCaoTalk 쪽 작업. **Priority:** P2.
- **인계 묶음 받는 사람:** CaCaoTalk의 인계 묶음처럼 인계 기록에 받을 사람을 지정하고 그 사람에게 알림. **Priority:** P3.

## 작업반 후속 (2026-11-29)
- 완료(2026-11-29): 참여자 명부·역할/비용/실적 배정·다른 회사 검토 자동 추가·작업판·웹 LLM 꾸러미·로컬 모델·MCP 서버(stdio). 실물: Haiku·Codex·Claude 검토가 실제로 나눠 끝냄, 실제 Claude Code가 MCP로 작업판을 읽음.
- **Codex 비용 집계:** `~/.codex/sessions`의 토큰 기록을 읽어 작업판·작업 내역에 넣기. 지금은 추정치만. **Priority:** P2.
- **원격 MCP(HTTP)로 웹 LLM 참여:** ChatGPT 개발자 모드·claude.ai 커넥터는 HTTPS와 인증(OAuth)이 필요. 터널 위에 Streamable HTTP MCP와 토큰 인증. **Priority:** P2.
- **A2A 에이전트 카드:** 참여자 명부를 `/.well-known/agent-card.json`(A2A v1.0)으로 내보내 다른 에이전트 시스템이 DevHub를 찾게. **Priority:** P3.
- **작업반 세션에 MCP 붙이기:** DevHub가 띄우는 Claude 세션에 `--mcp-config`로 devhub MCP를 붙여, 일하는 중에도 메모를 남기게. **Priority:** P3.
- **로컬 모델 실물 확인:** Ollama 설치 후 요약·분류 작업. **Priority:** P3.
