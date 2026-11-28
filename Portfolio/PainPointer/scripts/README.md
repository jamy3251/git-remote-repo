# scripts

운영 스크립트 1개와 판정 실험 스크립트들. 실험 스크립트는 DB를 읽기만 하고, 결과는 `data/rejudge/`에 쓴다.
`data/`는 글 원문이 들어 있어 커밋하지 않는다. LLM을 부르는 스크립트는 `llm_calls`에 기록되고 예산 범위를 따른다.

## 운영

| 파일 | 하는 일 |
|---|---|
| `collect_hidden.vbs` | 예약 작업 `PainPointer-Collect`가 부른다. 창 없이 `python -m painpointer collect`를 돌리고 `data/logs/collect.out`에 시작 시각을 남긴다 |

## 관련 판정 실험

| 파일 | LLM | 읽는 것 → 쓰는 것 | 결과(날짜) |
|---|---|---|---|
| `rejudge_strict.py` | Sonnet | 첫 실승격 7건의 관련 판정 → `results.jsonl` | 관련 548→163, 게이트 통과 7→1 (11-24) |
| `rejudge_report.py` | 없음 | `results.jsonl` → 요약 출력, `human_sample.csv`·`human_sample_key.json` | 다시 돌리면 채점지를 덮어쓴다 |
| `narrow_eval.py` | Haiku·Sonnet | 새 표본 59건 → `narrow_pred.json`, `narrow_sample.csv` | (11-24) |
| `narrow_score.py` | 없음 | 채점된 `narrow_sample.csv` + `narrow_pred.json` → 출력만 | 채점지 뒤쪽 일괄 입력 의심, 우열 미정 (11-24) |
| `narrow_rejudge.py` | Sonnet | 큐 id들의 승격 리포트 → `narrow_rejudge.jsonl`, `narrow_rejudge_meta.json` | #16 111→23, #10 93→31(한 달) (11-28) |
| `inj_eval.py` | Haiku | 인젝션 표시 글 + 심은 지시 → `inj_eval.json` | 오탐 4→2, 심은 지시 5/5 (11-28) |

프롬프트: `prompts/classify_strict.txt`(엄격), `prompts/classify_narrow.txt`(좁은 기준, 사용자 확정 2026-11-24).

## 아이템 가능성 판정 실험

| 파일 | LLM | 읽는 것 → 쓰는 것 | 결과(날짜) |
|---|---|---|---|
| `screen_eval.py` | Haiku | git HEAD와 현재 `item_screen.txt`로 큐 30건 + 창업 갤러리 불편 25건 → `screen_eval.json` | 4점 7→3 (11-28) |


## 깊이 판정 실험

| 파일 | LLM | 읽는 것 → 쓰는 것 | 결과(날짜) |
|---|---|---|---|
| `depth_eval.py` | Haiku(기본)·`--model` | 큐 id들의 승격 리포트 관련 글 + `prompts/depth.txt` → `depth_eval.jsonl` | 소식 묻기를 해결책 찾기로 세는 오판이 Haiku·Sonnet 모두 많아 게이트 미적용 (11-29, `docs/principles.md`) |

`screen_eval.py`와 `inj_eval.py`는 git HEAD의 프롬프트를 기존판으로 쓴다. 프롬프트를 고친 뒤, 커밋하기 전에 돌린다.
