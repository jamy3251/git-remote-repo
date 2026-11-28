# PainPointer RUNBOOK

로컬 전용(127.0.0.1) 근거 리포트 생성기. 설계: `docs/designs/painpointer.md`, CEO 플랜: `~/.gstack/projects/jamy3251-git-remote-repo/ceo-plans/2026-09-17-painpointer.md`.

## 0. 설치

```powershell
cd D:\Projects\Portfolio\PainPointer
pip install -e ..\..\Data\DCCrawler      # 코퍼스 저장소(posts/FTS/마이그레이션)를 의존성으로
pip install -e .
copy .env.example .env                    # ANTHROPIC_API_KEY, PP_MODEL_CLASSIFY, PP_MODEL_COACH 채우기
python -m painpointer models              # /v1/models 목록 확인 → 고정 모델 ID를 .env에
python -m painpointer init
```

모델 ID 규칙: 이동 별칭(`-latest`) 금지. 현재 세대는 날짜 접미사 없는 ID가 정식 ID(`claude-sonnet-5`, `claude-haiku-4-5`)이며 구세대 `-YYYYMMDD` 스냅샷도 고정 ID다(2026-09-22 확인). `-latest`면 리포트 0번 박스에 경고 배지가 붙는다. `llm_calls.response_model`에 실제 응답 모델이 기록된다.

## 1. 코퍼스

```powershell
python -m painpointer watch add dcinside <갤러리ID> --label "첫 팀 주제"
python -m painpointer watch add googleplay <패키지ID>
python -m painpointer collect                 # 락 → watch_list 순회 → 임베딩 → 불편 추출 → 후보 갱신
python -m painpointer collect --no-extract    # 불편 추출(LLM) 없이
python -m painpointer collect --source dcinside:<갤러리ID>   # 한 소스만 재실행(백필)
python -m painpointer status
```

- 첫 실행은 소스당 최대 `PP_COLLECT_MAX_PAGES`(기본 30) 페이지 백필. 이후는 마지막 성공 실행일 − 1일 이후 글만.
- 디시는 `fetch_body=True`(글당 상세 요청 1회 + 댓글 AJAX). 시간이 문제면 `--no-body`(제목만 색인됨 — 판정 품질 저하).
- 4h 목표 미달 시 설계의 축소 경로: 소스 1곳, 6개월.
- 불편 추출: 워치 보드의 최근 `PP_DISCOVER_DAYS`일 글 중 현재 discover 프롬프트·모델로 미추출인 글을 최신순 하루 `PP_COLLECT_EXTRACT_MAX`(300, ≈$0.15)건. 리포트 의미 검색 풀과 페인 지도 캐시를 매일 채운다. 키 없음·달러 예산 초과면 건너뛰고 배치는 성공(로그 `extract_skipped`/`extract_failed`). 끄기: `PP_COLLECT_EXTRACT=0`. 프롬프트를 바꾸면 창 안 글이 전부 미추출이 되어 며칠에 걸쳐 다시 채워진다.
- 임베딩 모델(ko-sroberta)은 로컬 캐시만 사용(`HF_HUB_OFFLINE=1`). 최초 다운로드는 `PP_HF_ONLINE=1 python -m painpointer embed-posts`.
- 한이음 유사 시도: `python -m painpointer precompute-attempts` (HanCrawler `data/public_projects.json`, `award_projects.json`).
- 임베딩 모델 교체: `PP_HF_ONLINE=1 python -m painpointer reembed --model BAAI/bge-m3` → 글·한이음 벡터를 새 모델로 다 채운 뒤에만 옛 모델 행을 지운다(교체 중에도 리포트는 옛 모델로 동작). 끝나면 `.env`에 `PP_EMBED_MODEL=BAAI/bge-m3`. 빠진 행이 있으면 옛 행을 남기고 경고하므로 다시 실행.

### 셀러오션 (운영자 허락 뒤에만, 2026-11-29 수집기 준비)
약관에 사전 승낙 없는 복제·이용 금지 조항이 있어 허락 전에는 수집하지 않는다. 어댑터(`dccrawler/sources/sellerocean.py`)는
`DCC_SELLEROCEAN_CONSENT`가 비어 있으면 요청을 하나도 보내지 않고 멈춘다. 허락 회신을 받으면:
1. 목록·글 페이지를 브라우저로 하나씩 저장 → 시험 픽스처로 셀렉터 고정(지금은 실제 HTML 없이 범용 셀렉터).
2. `.env`에 `DCC_SELLEROCEAN_CONSENT=<허락받은 날>`, 회신 메일은 따로 보관.
3. `python -m painpointer watch add sellerocean board_qna --label 셀러 질문` (자유 `board_generation_story`, 배송 질문 `qnadelivery`).
   허락 전에 워치에 넣으면 매일 수집이 이 소스에서 실패로 남는다.

### Windows 작업 스케줄러
매일 05:40 (FConline-AutoUpdate 05:30 이후):
```
schtasks /Create /SC DAILY /ST 05:40 /TN PainPointer-Collect /TR "cmd /c cd /d D:\Projects\Portfolio\PainPointer && python -m painpointer collect >> data\logs\collect.out 2>&1"
```

## 2. 리포트 생성

```powershell
python -m painpointer serve      # http://127.0.0.1:8765
```
입력 → `/expand`(검색어 확장, 실패 시 원문 검색어 + 배너) → 확인 화면(검색어별 적중, 중복 제거 전/후) → `/generate`(잡) → 3초 폴링 → `/r/{id}` (noindex) → `/r/{id}/download`.

CLI: `python -m painpointer report --pain "..." --target "..." [--term 추가검색어] [--source dcinside] [--out r.html]`

## 2-1. 페인 지도 (페인을 모를 때, 2026-10-04)

```
python -m painpointer discover --board dcinside:modu --board dcinside:changup --target "예비창업자"
```
- 보드의 최근 `PP_DISCOVER_DAYS`(기본 120)일 글 → 글별 불편 한 문장 추출(Haiku, `pain_extracts`에 글 단위 캐시 — 같은 글은 다시 과금 안 됨) → 불편 문장 임베딩에서 평균 벡터를 뺀 뒤 군집(`PP_DISCOVER_DIST` 0.65 — 공통 주제 성분 때문에 다른 불편이 섞이는 것 방지) → 언급 건수 순위.
- **원칙: 지도는 질문(가설 후보)만, 답(근거 수치)은 검증 리포트만.** 지도엔 비율·막대 없음, 건수는 "후보 신호". 리포트의 '다른 가설 후보' 블록엔 지도 수치를 싣지 않고 문장+검증 링크만. 결과 통보(떨어졌다)·막연한 하소연(어렵다)은 추출 제외.
- 항목 이름은 LLM 요약이 아니라 묶음 중심에 가까운 **실제 추출 문장**. 수치는 전부 "표본 S건 중 n건". 5건 미만은 "약한 신호", 3건 미만은 지도에서 제외(기타).
- 웹: 홈의 "1. 페인 지도" → `/m/{id}`. 각 항목 "이 페인 검증하기"는 `http://127.0.0.1:8765/expand`로 넘어감(서버 필요).
- 검증 리포트가 근거 부족이면 같은 소스의 최근(30일) 지도에서 상위 불편 5개를 "같은 소스에서 더 자주 나온 불편"으로 보여준다. 지도가 없으면 만들라는 안내.
- 실측 1회차(모두의창업+창업갤 622건): 비용 ~$0.33, 불편 있는 글 242건, 1위 "합격 발표가 늦어진다" 57건.

## 3. 상태·로그

- `python -m painpointer status`: 코퍼스, 상시 수집(마지막 성공·경과·suspect), 후보 갱신일, 오늘 LLM 호출/상한 %, 최근 잡·리포트.
- JSONL 로그: `data/logs/YYYY-MM-DD.jsonl` (event, job_id/run_id, stage, elapsed_ms).
- 테이블: `judgments`(판정 캐시, 4중키), `llm_calls`, `reports`, `jobs`, `collection_runs`, `watch_list`, `source_candidates`, `post_embeddings`, `attempt_embeddings`, `pain_extracts`, `pain_maps`.

## 4. 장애 대응

| 증상 | 원인 | 조치 |
|---|---|---|
| 잡 실패 "수집 배치 진행 중" | SQLite 잠금(busy_timeout 5s 초과) | 배치 끝난 뒤 재생성. 잡은 같은 query_hash로 다시 제출 |
| 잡 실패 "일일 한도 도달" | `llm_calls` 오늘 행 수 ≥ `PP_DAILY_LLM_LIMIT` | 내일 재시도 또는 상한 상향 |
| 0번 박스 "판정 불가 F/S > 5%" 배너 | API 장애·429·JSON 오류 | `llm_calls.error` 확인, 재생성 시 캐시 적중분은 재호출 없음 |
| collection_runs `failed` ParserDriftError | 사이트 마크업 변경 | `dccrawler/sources/dcinside.py` 셀렉터 수정 → `collect --source` 재실행 |
| `suspect` | 최근 7일 중앙값 > 0인데 0건 | 사이트 직접 확인. 2일 연속이면 웹훅 |
| 리포트 "유사 시도 미계산" | attempt_embeddings 비어 있음 | `precompute-attempts` |
| "임베딩 미계산 글 N건 → 기타 군집" | 수집 후 임베딩 단계 실패 | `embed-posts` |
| "재임베딩 필요: … 차원" | 같은 모델 이름에 다른 차원 벡터가 저장됨 | `reembed --model <현재 모델>` |
| 서버 재시작 후 잡 running | 중단된 스레드 | 서버 시작 시 자동 failed 처리(recover) |
| 로그 `llm_call`에 `record_error: ... locked` | 수집 배치가 쓰기 잠금을 연속 점유해 `llm_calls` 감사 행 기록이 5회 재시도 후 실패 | 판정·리포트는 정상 진행. 일일 상한 카운트만 그 건수만큼 적게 잡힘. 반복되면 배치 시간대와 리포트 생성 시간대를 분리 |
| migrate 실패 | 중간 예외 | 자동 백업(`*.bak-타임스탬프`)에서 복원됨. 로그 확인 후 재실행 |

## 5. 테스트

```powershell
cd D:\Projects\Data\DCCrawler && python -m pytest -q        # 48 (모델·마이그레이션·FTS·파서·구글플레이)
cd D:\Projects\Portfolio\PainPointer && python -m pytest -q     # 42 (골든 200건·경계 799/800/801·29/30·카오스·인젝션 5·동시성·앱·수집)
```
`-m live` 표시 테스트는 기본 제외(실 API/네트워크).

## 6. 아직 안 한 것 / 알려진 제약
- `Quote.dead_link`은 항상 false(생성 시 외부 요청 0회 제약). 원문 사망 검사는 수집 배치에 추가 예정.
- 사례 층(`SHOW_CASES`) 데이터 없음(v1 OFF).
- 2단계(링크 공유 `/r/{id}` + events, Q3-1 버튼, PM/VOC 모드)는 첫 팀 검증 후.
- 8f 후보 목록은 `PP_CANDIDATE_KEYWORDS`(쉼표 구분)를 설정해야 갱신된다. 디시 검색 페이지 마크업이 바뀌면 조용히 0건.
- 앱스토어 리뷰 RSS는 응답 확인됨(2026-09-22 실측: `itunes.apple.com/kr/rss/customerreviews/page=N/id=<앱ID>/sortby=mostrecent/json`, N=1~10, 페이지당 50건 = 최신 500건 상한, 11페이지부터 400, 연속 10회 요청 전부 200). `page=` 없는 URL은 entry 0건. 어댑터는 미구현 — 앱리뷰는 아직 구글플레이 단독.

## 7. 디시 일시 차단 (2026-09-21 실측)
본문+댓글 포함 수집으로 약 300회 연속 요청 후, 모든 갤러리 목록이 **200 OK + 본문 0바이트**로 바뀌었다(몇 분~수 시간 지속).
- 어댑터는 이를 `EmptyResponseError`로 던지고 배치는 `failed`로 기록한다(`ok 0건` 금지 — 워터마크가 오염된다).
- 대응: `--delay 1.5` 이상, 하루 백필은 갤러리 2곳 이하로 나눠서. 댓글 AJAX는 글당 요청 1~2회를 더 쓴다.
- 차단 확인: `python -c "from dccrawler.sources import get_source; print(len(get_source('dcinside').client.get('https://gall.dcinside.com/board/lists/?id=changup').text))"` → 0이면 아직 차단.

## 8. 토큰 효율 (2026-09-22)
실코퍼스 85건(창업·공모전 갤러리) 판정 입력량 측정: 이전 79,889자 → 묶음 1건 62,492자(-22%) → 묶음 5건 30,396자(-62%) → 묶음 10건 26,628자(-67%).
- 판정은 글 `PP_CLASSIFY_BATCH`(기본 5)건을 한 호출에 묶는다. 시스템 프롬프트가 글마다 반복되지 않고 호출 수가 1/5이라 일일 상한도 덜 쓴다. 캐시는 여전히 글 단위이며 응답에 빠진 id는 그 글만 F.
- 본문 900자까지만 전송, 출력은 `id/relevant/intensity/quotes(≤2, 100자)/inj` 다섯 키만(설명 필드 제거). 출력 상한 = 90×글 수 + 60 토큰.
- 검색어 확장 200, 군집 이름 60×군집 수, 코칭 700 토큰으로 출력 상한 고정. 군집 대표 문장 3개×100자.
- `python -m painpointer status`가 오늘 입력/출력 토큰 합계와 묶음 크기를 보여준다.
- 더 줄이려면: 묶음 10건(품질 확인 후), Message Batches API(50% 단가, 지연 수분~수시간이라 잡 페이지 3초 폴링과 맞지 않아 미적용).

## 9. 기회 레이더 신호 원천 (2026-10-09, T7)

```bash
python -m painpointer radar-sources                         # 원천별 층·등급·키·상태·최신 시점
python -m painpointer radar-collect                         # 질의 없는 피드 원천 전부(KEV·NVD·AIID·잡지 RSS·공적 목록·Epoch)
python -m painpointer radar-collect --source nvd --since 2026-01-01   # NVD 백필(120일씩 나눠 요청)
python -m painpointer radar-collect --source openalex --query '{"topic_id": "T10028", "top": 20}'
```

- 저장: data/radar.db `signal_items`·`topic_series`·`source_freshness`. 실행 기록은 painpointer.db `collection_runs`(source=`radar:<이름>`), 2일 연속 실패 시 웹훅.
- 키 없음은 실패가 아니라 `no_key`(웹훅 없음). 키 목록은 .env.example 하단.
- 토픽 원천(openalex·semantic_scholar·arxiv·gdelt·hackernews·naver_*)의 질의는 T8 분야 정의가 만든다. 지금은 `--query`로 하나씩만.
- 실측 주의:
  - **AIID**: 공개 API가 허가 도메인만 받음(403 Invalid origin) → 주간 스냅샷 incidents.csv를 받아 `PP_AIID_SNAPSHOT`에.
  - **GDELT**: 5초에 1회 제한, 자주 429. 요청 간격 6초 + 재시도.
  - **arXiv**: 2026-10-09에 500·503이 계속 나서 실응답 미확인(형식은 Atom 문서 기준). 실패로 기록되고 다음 실행에 다시 시도.
  - **HN**: 1년 범위 nbHits는 추정치가 크게 틀리고, 2026년 일부 달은 0~1점 스토리가 달 200만 건 넘게 색인됨 → 점수 2 이상만, 달별 합으로 센다.
  - **Epoch**: 점수 척도는 zip 안 benchmark_metadata.csv(scale·score_ceiling)를 따른다. 메타데이터 없는 벤치마크(속도 배수 등)는 건너뜀.
  - **공적 목록**: `painpointer/radar/lists/*.json` 손 스냅샷(출처 URL·판·확인일 필수). 새 판이 나오면 파일을 추가하면 확인일이 늦은 판이 현행 판.

### 9-1. 레이더 분야 (2026-10-09, T8)

```bash
python -m painpointer radar-fields build     # OpenAlex에서 6분야 토픽 정의 + 중심 벡터 + IT 신기술(L2 상위 10%)
python -m painpointer radar-fields venues    # 분야별 명망지(2yr 인용 상위 25%)
python -m painpointer radar-fields community --source dcinside --board <갤러리> --field security   # D6 분야 커뮤니티
python -m painpointer radar-collect --field ai --limit 10   # 분야 토픽마다 토픽 원천
```

- 정의 규칙은 painpointer/radar/fields.py 상단. 다시 만들면 바뀐 분야의 이전 소속이 radar_field_history에 남는다(월 1회 갱신 권장).
- 논문 수는 **학술지·학회 논문만** 센다. 저장소 항목 대량 분류로 'Diverse Interdisciplinary Research Studies' 같은 토픽이 10배씩 튀었다(2026-10-09).
- 중심 벡터는 현재 임베딩 모델(PP_EMBED_MODEL)로 만든다. 모델을 바꾸면 `radar-fields build`를 다시 실행해야 분야 배정이 동작한다(모델 불일치 시 '재계산 필요' 오류).
- 분야 배정 임계(PP_FIELD_ASSIGN_MIN=0.35)와 L4 대체 정의 임계는 초기값이다. 손라벨로 재보정은 T13.
- 대중 원천(HN·GDELT·S2) 검색어는 토픽 학술 이름 대신 OpenAlex 키워드 중 두 단어 이상인 것(OpenAlex 순서, 일반 용어가 앞)을 쓴다(T9). 학술 이름으론 0~1건이던 IT 신기술 토픽이 8개 중 6개 잡힌다. 한 단어 약어('RDF')는 HN 부분 일치로 수천 건이 나와 쓰지 않는다.

### 9-2. 연결층 (2026-10-09, T9)

```bash
python -m painpointer radar-link --report <리포트 id> --field emerging --limit 10 [--no-gap]
```

- 순서: 리포트 → 필요 추출 · 분야 논문(초록 재조회) → 능력·한계 추출 → 토픽 매핑(OpenAlex 논문은 원천 주 토픽, 나머지는 임베딩 상위 5 → LLM 확인) → 사건 범주 매핑(CWE 이름, 상위 3 → LLM 확인) → 간선(필요당 능력 상위 5 → LLM 판정) → 간선마다 왜-지금 · 빈자리.
- LLM 단계는 전부 `radar_*` — 레이더 예산($3/일)으로 청구되고 llm_calls에는 외부 원문 대신 해시만 남는다. 같은 문서·쌍·프롬프트는 다시 부르지 않는다(추출 0개 문서도 표지 행으로 기록).
- 모델은 PP_MODEL_RADAR(비우면 PP_MODEL_CLASSIFY). 프롬프트: prompts/need·capability·limit·edge·confirm.txt. 실모델 정밀도 관문(손라벨 30건)은 T13 — 그 전에는 배치로 돌리지 말고 수동 실행만.
- 왜-지금(D14): (a) 리포트 등장 월 ≥ 6, (b) 간선에 대응하는 한계 문장 ≥ 1, (c) 그 한계의 날짜 있는 개선 — 대응 벤치마크 SOTA가 12개월 개선 또는 최근 12개월 해결 주장 논문 ≥ 2. 토픽 인기는 '관심·준비도'로만 표시.
- 빈자리(D15): 한이음·OpenAlex·KIPRIS·구글플레이·NTIS 5곳 전부 성공해야 측정. **KIPRIS(PP_KIPRIS_KEY)·NTIS(PP_NTIS_KEY) 키가 없으면 모든 카드의 빈자리·참신성이 '미측정'**이다(규약대로, 누락이 점수를 올리지 못하게). 두 원천의 응답 형식은 키 발급 후 확인해야 한다.
- 한이음 원천은 `precompute-attempts`로 만든 현재 임베딩 모델 벡터를 쓴다. 원천별 유사 임계(config.SUPPLY_SIM_MIN)는 ko-sroberta 실측 1건으로 잡은 초기값 — 영어 원천은 무관한 논문도 0.6~0.8이 나와 0.8.
- 사건 범주 이름은 painpointer/radar/data/cwe_names.json(MITRE CWE-1000 뷰, 2026-10-09). 뷰 밖 옛 범주(CWE-264 등 10개)는 매핑 후보에서 빠진다.
