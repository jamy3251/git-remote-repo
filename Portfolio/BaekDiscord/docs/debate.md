# 토론방 — CLI·로컬 모델·웹 AI가 함께 토론하고 개선

관제 화면 **작업** 탭의 토론방에서 주제와 참여자를 고르면 시작합니다. API 키 없이 각자 이미 로그인한 계정으로 돕니다.

| 참여자 | 말하는 방법 |
|---|---|
| Claude | `claude -p --permission-mode plan` (프로젝트 폴더에서 코드를 읽기만) |
| Codex | `codex exec --sandbox read-only` (읽기만) |
| 로컬 모델 | Ollama(11434)·LM Studio(1234) 같은 OpenAI 호환 서버, 글만 |
| 웹 AI | ChatGPT·Claude 웹 등. DevHub MCP를 연결했으면 `devhub_debate_read`로 질문을 받고 `devhub_debate_post`로 답함. 아니면 화면에서 질문 복사 → 답 붙여넣기 |

진행: 1라운드는 각자 답 → 2라운드부터 서로의 답에서 맞는 점·틀린 점을 짚고 고친 답 → 정리 담당(웹 AI가 아닌 참여자)이 합의·갈린 점·결론·바로 할 일을 씁니다. 정리가 끝나면 **Claude Code로 적용 / Codex로 적용**이 결론을 작업 공간(worktree) 세션에 넘깁니다.

웹 AI가 답하지 않으면 라운드마다 최대 10분(`DEBATE_WEB_WAIT_MS`) 기다린 뒤 그 자리 없이 넘어갑니다. 늦게 온 답은 라운드 번호가 맞지 않으면 받지 않습니다(첫 실제 토론에서 Claude와 Codex가 찾아낸 문제).

HTTP: `GET/POST /runner/debates`, `GET /runner/debates/:id`, `GET /runner/debates/:id/prompt`, `POST /runner/debates/:id/{post,stop,apply,remove}`. `remove`는 끝났거나 멈춘 토론만 지우고(사람만, MCP는 안 됨), 이미 만든 회의록 파일은 남습니다.
