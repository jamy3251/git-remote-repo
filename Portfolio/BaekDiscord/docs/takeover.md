# 이어받기 — 다른 AI가 하던 일을 그대로 이어서

이 PC에서 Claude Code·Codex가 한 대화는 전부 디스크에 남아 있습니다(DevHub로 띄운 것이든 터미널에서 직접 띄운 것이든).

- Claude Code: `~/.claude/projects/<폴더>/<id>.jsonl`
- Codex: `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`

이어받기는 그중 하나를 골라 다음 AI가 읽을 정리 문서 `.devhub/takeover/<이름>.md`(git에 안 올라감)를 만들고 세션을 시작합니다.

## 정리 문서에 들어가는 것

- 사람이 한 요청 전부(일하는 도중 보낸 메시지 포함), 바꾼 파일, 실행한 명령
- CLI가 대화를 줄이며 쓴 요약(있으면), 마지막 대화 원문
- 기억: 폴더 위로 올라가며 찾은 CLAUDE.md·AGENTS.md·GEMINI.md, 내 ~/.claude/CLAUDE.md·~/.codex/AGENTS.md, Claude 프로젝트 기억(사람·작업 방식 규칙은 항상 넣고, 다른 프로젝트 기록은 이 폴더 이름이 나올 때만 넣음), DevHub 팀 기억과 열린 인계 기록
- 지금 저장소 상태(브랜치, 최근 커밋, 커밋 안 된 변경)
- 비밀 값은 가립니다.

## 시작 방식

| 이어받는 쪽 | 방식 |
|---|---|
| 같은 종류의 AI, 대화형, 같은 폴더 | 자기 대화를 그대로 이어감(`claude --resume <id>`, `codex resume <id>`) |
| 다른 AI(대화형) | 첫 메시지로 "정리 문서를 끝까지 읽고 이어서 하라" |
| 한 번 실행(claude-print, codex-exec) | 정리 문서 전체를 프롬프트로 |

API 키는 필요 없고, 이미 로그인한 CLI 요금제로 돕니다.

## 쓰는 법

```
devhubctl convs --cwd D:/Projects/my-app        # 고르기
devhubctl takeover claude <id> --to codex --note "테스트까지 끝내" --dry   # 문서만 미리 보기
devhubctl takeover claude <id> --to codex       # 시작
```

HTTP: `GET /runner/conversations?cwd=`, `POST /runner/takeover {agent,id,target?,folder?,note?,native?,dryRun?,worktree?}`.
러너가 열 수 있는 폴더(RUNNER_CWD_ROOT 아래)의 대화만 보이고 이어받을 수 있습니다.
