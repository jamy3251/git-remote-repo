"""환경 설정. .env → 환경변수 → 기본값 순.

모델 ID는 별칭 금지(설계 제약) — 재현성을 위해 특정 모델을 고정하는 ID만 허용한다.
`-latest` 같은 이동 별칭이면 경고를 기록하고 리포트 0번 박스에 그대로 노출한다.
현재 세대(claude-sonnet-5, claude-haiku-4-5 등)는 날짜 접미사 없는 ID가 정식·완결 ID이고,
구세대 날짜 스냅샷(-YYYYMMDD)도 고정 ID다. `python -m painpointer models`로 /v1/models 목록을 확인한다.
실제 응답 모델은 `llm_calls.response_model`에 기록되어 드리프트를 사후 확인할 수 있다.
"""
from __future__ import annotations

import os
import re
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")

TEMPLATES_DIR = ROOT / "templates"
PROMPTS_DIR = ROOT / "prompts"
DATA_DIR = Path(os.getenv("PP_DATA_DIR", ROOT / "data"))
DB_PATH = Path(os.getenv("PP_DB", DATA_DIR / "painpointer.db"))
RADAR_DB_PATH = Path(os.getenv("PP_RADAR_DB", DATA_DIR / "radar.db"))   # 레이더 전용(eng review D8)
LOG_DIR = Path(os.getenv("PP_LOG_DIR", DATA_DIR / "logs"))
LOCK_PATH = DATA_DIR / "collect.lock"
HANCRAWLER_DATA = Path(os.getenv("PP_HANCRAWLER_DATA", ROOT.parent.parent / "Data" / "HanCrawler" / "data"))

MODEL_CLASSIFY = os.getenv("PP_MODEL_CLASSIFY", "").strip()
MODEL_COACH = os.getenv("PP_MODEL_COACH", "").strip()
# 승격 다시 보기(좁은 기준). 기본값은 2026-11-28 좁은 기준 실측에 쓴 모델(MODEL_COACH의 sonnet-5는 같은 글에서 31→23으로 더 짰다)
MODEL_REVIEW = os.getenv("PP_MODEL_REVIEW", "claude-sonnet-5-5").strip()
# 다시 보기 1건 사전 견적. 한 표 실측(11-28, 관련 93~113건 Sonnet) $0.4 × 약 2.3배(2표 + 갈린 글 3표, 갈림 ~30%) ≈ $0.92 → 1.0
REVIEW_EST_USD = float(os.getenv("PP_REVIEW_EST_USD", "1.0"))
DAILY_LLM_LIMIT = int(os.getenv("PP_DAILY_LLM_LIMIT", "5000"))
LLM_CONCURRENCY = int(os.getenv("PP_LLM_CONCURRENCY", "8"))
# 비용 가드(2026-09-29). 일일 호출 상한과 별개로 달러 예산을 건다. 5000회 상한만으로는 최악 하루 ~$40.
DAILY_BUDGET_USD = float(os.getenv("PP_DAILY_BUDGET_USD", "3"))
# 예산 범위(레이더 설계 Q1·E2·O2). 리포트 $3 중 승격 큐는 $2까지(사용자 요청 몫 $1 예약),
# 레이더 일 $3 중 대화는 $1·30회까지, 대조 실행은 주 $3. 상위 범위 상한도 함께 지킨다.
BUDGET_PROMOTION_USD = float(os.getenv("PP_BUDGET_PROMOTION", "2"))
PROMOTION_EST_USD = float(os.getenv("PP_PROMOTION_EST_USD", "0.4"))     # 승격 리포트 1건 사전 견적(2026-09-29 실측 평균)
# 승격 동일성: 대표 문장 cosine ≥ 이 값이면 같은 페인. 처음 0.9(BGE-M3 기준 설계)는 ko-sroberta에서 한 번도 걸리지 않았다
# (2026-11-28 실측: 실제 큐 30건 쌍 cosine 중앙값 0.226·최대 0.798). ≥ 0.75는 2쌍이고 둘 다 진짜 중복
# ("심사 결과 발표가 다른 기관보다 늦다"–"결과 발표가 늦다" 0.798, "결과 발표 날짜가 정해지지 않았다"–"결과 발표가 늦다" 0.753).
# 큐 항목 하나가 리포트 1건(약 $0.4)이고 리포트끼리 관련 글이 크게 겹쳐(관련 판정 798건 중 고유 글 397건) 중복은 돈이 샌다.
PROMOTION_SAME_SIM = float(os.getenv("PP_PROMOTION_SAME_SIM", "0.75"))
# 0.55~0.75는 진짜 중복("멘토 연락 두절"–"멘토링 답변 없음" 0.739)과 다른 페인("서류 심사가 오래 진행되지 않는다"–
# "합격 통보 후 서류 기한이 짧다")이 섞인다 → cosine만으로 합치지 않고 넣을 때 LLM이 한 번에 같음·상위·다름을 판정한다('AI 판정').
PROMOTION_CANDIDATE_SIM = float(os.getenv("PP_PROMOTION_CANDIDATE_SIM", "0.55"))
PROMOTION_MERGE_MAX_PAIRS = int(os.getenv("PP_PROMOTION_MERGE_MAX_PAIRS", "40"))   # 한 호출에 묻는 쌍 상한(유사도 높은 순)
RADAR_BUDGET_USD = float(os.getenv("PP_RADAR_BUDGET_USD", "3"))
BUDGET_CHAT_USD = float(os.getenv("PP_BUDGET_CHAT", "1"))
CHAT_CALL_LIMIT = int(os.getenv("PP_CHAT_CALL_LIMIT", "30"))
DIAG_BUDGET_USD = float(os.getenv("PP_DIAG_BUDGET_USD", "3"))
RESERVATION_TTL_S = int(os.getenv("PP_RESERVATION_TTL_S", "600"))   # 끝나지 못한 예약(프로세스 사망)은 10분 뒤 만료

# 레이더 분야(T8). 임계는 초기값 — 첫 실행 손라벨로 재보정(설계: 분야 배정 정밀도 0.8)
FIELD_ASSIGN_MIN = float(os.getenv("PP_FIELD_ASSIGN_MIN", "0.35"))      # 중심 벡터 cosine 미만이면 '분야 미정'
# 1위·2위 분야 cosine 차가 이 값 미만이면 '분야 미정'. 2026-11-28 실측: 중심 벡터로 배정된 페인 전부가 차 0.002~0.026
# (예: "요구하는 과제가 많다" telecom 0.526 vs security 0.500) — 사실상 동점인데 1위를 골라 풀이 갈렸다.
FIELD_ASSIGN_MARGIN = float(os.getenv("PP_FIELD_ASSIGN_MARGIN", "0.05"))
EMERGING_TOP_PCT = float(os.getenv("PP_EMERGING_TOP_PCT", "0.10"))      # IT 신기술 = L2 점유율 증가율 상위 10%
EMERGING_MIN_WORKS = int(os.getenv("PP_EMERGING_MIN_WORKS", "200"))     # 최근 12개월 논문 이 수 미만 토픽은 증가율 후보 제외
EMERGING_MATCH_MIN = float(os.getenv("PP_EMERGING_MATCH_MIN", "0.5"))   # L4 신기술 목록 항목 ↔ 토픽 이름 cosine
DIGITAL_TWIN_MIN_SHARE = float(os.getenv("PP_DIGITAL_TWIN_MIN_SHARE", "0.05"))  # 토픽 논문 중 'digital twin' 언급 비율
# 레이더 연결층(T9). cosine 임계는 후보 거르기용 초기값이고 최종 판정은 LLM('AI 판정')이 한다 — 손라벨로 재보정(T13)
MODEL_RADAR = os.getenv("PP_MODEL_RADAR", "").strip()                   # 비우면 MODEL_CLASSIFY(Haiku)
RADAR_EXTRACT_BATCH = int(os.getenv("PP_RADAR_EXTRACT_BATCH", "5"))      # 한 호출에 묶는 문서 수
TOPIC_LINK_TOP = 5                                                         # 토픽 매핑: 최근접 상위 5 → LLM 확인
TOPIC_LINK_MIN = float(os.getenv("PP_TOPIC_LINK_MIN", "0.35"))
INCIDENT_LINK_TOP = 3                                                      # 사건 범주 매핑: 상위 3 → LLM 확인
INCIDENT_LINK_MIN = float(os.getenv("PP_INCIDENT_LINK_MIN", "0.3"))
INCIDENT_WINDOW_MONTHS = 6                                                 # 공식 사건 축: 최근 6개월 vs 직전 6개월 점유율
EDGE_TOP_K = int(os.getenv("PP_EDGE_TOP_K", "5"))                         # 필요 하나당 능력 후보 수
EDGE_CAND_MIN = float(os.getenv("PP_EDGE_CAND_MIN", "0.3"))
LIMIT_MATCH_MIN = float(os.getenv("PP_LIMIT_MATCH_MIN", "0.35"))          # 한계 ↔ 간선·벤치마크·해결 주장 후보
WHYNOW_MIN_MONTHS = int(os.getenv("PP_WHYNOW_MIN_MONTHS", "6"))           # (a) 페인 지속: 리포트 등장 월
WHYNOW_MIN_CLAIMS = 2                                                      # (c2) 최근 12개월 해결 주장 논문 수
SUPPLY_SOURCES = ("hanium", "openalex", "kipris", "googleplay", "ntis")   # 빈자리 고정 검색 규약(D15) — 5곳 전부
SUPPLY_TOP = 20                                                            # 원천·질의별 상위 20건
# 원천별 보정 임계(초기값, ko-sroberta 실측 1건 2026-10-09). 영어 원천은 ko-sroberta에서 주변 논문도 0.6~0.8이라 높게,
# 한국어 원천도 0.5~0.6엔 다른 과제('VM 자원 모니터링')가 섞여 0.6. BGE-M3 교체·손라벨(T13) 때 다시 정한다
SUPPLY_SIM_MIN = {"hanium": 0.6, "openalex": 0.8, "kipris": 0.6, "googleplay": 0.6, "ntis": 0.6}
SUPPLY_DUP_MIN = 0.9                                                       # 원천 간 중복: 임베딩 cosine
SUPPLY_TTL_DAYS = 30                                                       # 같은 질의 검색 재사용 기간
LLM_TIMEOUT_S = float(os.getenv("PP_LLM_TIMEOUT_S", "120"))
# 모델별 ($/1M 입력, $/1M 출력). 표에 없는 모델은 호출을 거부한다(비싼 모델 오설정 방지). 캐시 2026-09-25.
PRICES: dict[str, tuple[float, float]] = {
    "claude-haiku-4-5": (1.0, 5.0),
    "claude-sonnet-5": (2.0, 10.0),
    "claude-sonnet-5-5": (2.0, 10.0),
    "claude-sonnet-4-6": (3.0, 15.0),
    "claude-opus-5-5": (4.0, 20.0),
    "claude-opus-5": (5.0, 25.0),
}
CLASSIFY_BATCH = int(os.getenv("PP_CLASSIFY_BATCH", "5"))   # 한 호출에 묶는 글 수(시스템 프롬프트 상각). 1이면 글당 1호출

SHOW_CASES = os.getenv("PP_SHOW_CASES", "0") == "1"
SHOW_ATTEMPTS = os.getenv("PP_SHOW_ATTEMPTS", "1") == "1"

SAMPLE_MAX = 800
MIN_RELEVANT = 30
MIN_MONTHS = 3
# 관문의 관련 수는 한 글쓴이(고정닉 id·유동닉 IP 대역)당 이만큼까지만 센다. 식별 안 되는 글은 한 건씩.
# 왜(2026-11-29, Paul Graham "몇 명이 원하나"·Hamming "목소리 큰 소수"): #10 관련 93건 중 18건을 한 IP 대역이 썼다.
# 유동닉 IP 대역은 여러 사람을 한 명으로 묶을 수 있어 1이 아니라 3으로 둔다(기존 승격 리포트 결과는 그대로).
AUTHOR_CAP = int(os.getenv("PP_AUTHOR_CAP", "3"))
WINDOW_MONTHS = 12
FAILED_WARN_RATIO = 0.05
QUOTE_MAX_CHARS = 120
MAX_QUOTES = 20
MAX_QUOTES_PER_AUTHOR = 2
TITLE_SIM_THRESHOLD = 0.9
# 하이브리드 검색: 페인 지도 추출 문장 ↔ 페인 문장 유사도. 0.4 실측(2026-10-05, 손라벨 14건 중 9건 회수·+53건),
# 0.5는 5건. 글 전체 임베딩 채널은 추가 회수 0이라 없음.
SEMANTIC_SEARCH = os.getenv("PP_SEMANTIC", "1") == "1"
SEMANTIC_THRESHOLD = float(os.getenv("PP_SEMANTIC_THRESHOLD", "0.4"))
SEMANTIC_CAP = int(os.getenv("PP_SEMANTIC_CAP", "150"))     # 판정 비용 상한(의미 검색으로 더하는 최대 글 수)

CLUSTER_PARAMS = {
    "distance_threshold": float(os.getenv("PP_CLUSTER_DISTANCE", "0.35")),
    "max_clusters": 12,
    "min_size": 3,
    "linkage": "average",
    "metric": "cosine",
}
# 페인 지도: 불편 문장 임베딩 군집. 처음엔 원래 공간 0.55(2026-10-04)였으나 2위 묶음 섞임 → 평균 벡터를 뺀(center_vectors) 공간의 거리. 실측(2026-10-05, 불편 문장 160): 0.6 깨끗하지만 묶임 62건,
# 0.65 묶음 20개·묶임 81건·섞임 없음, 0.7은 지원금 묶음에 무관한 문장 섞임. complete 연결은 원래 공간에서 섞임 남음.
DISCOVER_CLUSTER = {"distance_threshold": float(os.getenv("PP_DISCOVER_DIST", "0.65")), "metric": "cosine", "linkage": "average"}
DISCOVER_MIN_SIZE = 3          # 이보다 작은 묶음은 지도에 올리지 않는다(나머지 = 기타)
DISCOVER_WEAK = 5              # 이보다 작으면 "약한 신호" 라벨
DISCOVER_DAYS = int(os.getenv("PP_DISCOVER_DAYS", "120"))
# 일일 수집 배치의 불편 추출(의미 검색 풀 유지). 하루 상한: 300건 ≈ $0.15(Haiku 4.5, 실측 632건 $0.33).
# 프롬프트가 바뀌면 창 안 글이 전부 미추출이 되므로 상한이 며칠에 나눠 다시 채운다(최신 글부터).
COLLECT_EXTRACT = os.getenv("PP_COLLECT_EXTRACT", "1") == "1"
COLLECT_EXTRACT_MAX = int(os.getenv("PP_COLLECT_EXTRACT_MAX", "300"))
EMBED_MODEL = os.getenv("PP_EMBED_MODEL", "jhgan/ko-sroberta-multitask")
SIM_THRESHOLD = float(os.getenv("PP_SIM_THRESHOLD", "0.5"))   # 설계 고정값 0.5. 실측(ko-sroberta, 페인 문장 vs 프로젝트 제목)은 0.35~0.45가 의미 있는 상위권 — 첫 코퍼스에서 재확인
SIM_HIGH = float(os.getenv("PP_SIM_HIGH", "0.65"))

WEBHOOK_URL = os.getenv("PP_WEBHOOK_URL", "").strip()
FEEDBACK_MAILTO = os.getenv("PP_FEEDBACK_MAILTO", "").strip()
FEEDBACK_FORM_URL = os.getenv("PP_FEEDBACK_FORM_URL", "").strip()
CONTACT_EMAIL = os.getenv("PP_CONTACT_EMAIL", "").strip()
CANDIDATES_STALE_DAYS = 3
SOURCE_STALE_DAYS = 3
COLLECT_MAX_PAGES = int(os.getenv("PP_COLLECT_MAX_PAGES", "30"))
LOCK_TTL_HOURS = 6

HOST = os.getenv("PP_HOST", "127.0.0.1")
PORT = int(os.getenv("PP_PORT", "8765"))

_ALIAS_RE = re.compile(r"-latest$", re.IGNORECASE)   # 이동 별칭. 날짜 접미사 유무는 판정 기준이 아님(2026-09-22)


class ConfigError(RuntimeError):
    pass


def model_warning(model_id: str) -> str | None:
    """이동 별칭(-latest)이거나 미설정이면 경고 문구, 고정 ID면 None."""
    if not model_id:
        return "모델 ID 미설정"
    if _ALIAS_RE.search(model_id):
        return f"{model_id}: 이동 별칭(-latest) — 재현성을 위해 고정 ID를 쓰세요 (`python -m painpointer models`로 확인)"
    return None


def require_models() -> None:
    missing = [k for k, v in (("PP_MODEL_CLASSIFY", MODEL_CLASSIFY), ("PP_MODEL_COACH", MODEL_COACH)) if not v]
    if missing:
        raise ConfigError(
            "모델 ID가 설정되지 않았습니다: " + ", ".join(missing)
            + " — .env에 고정 모델 ID를 넣으세요 (`python -m painpointer models`로 목록 확인)."
        )
