"""승격 큐: 지도 묶음 → 검증 리포트 → 검증 페인(레이더 생성층의 입력). 작업 T10.

- 넣기: 페인 지도(pain_maps)의 묶음 대표 문장을 큐에 넣는다. 우선순위 = 후보 신호 수(지도 n_posts).
  풀 = 레이더 분야(D6: 분야 커뮤니티 과반, 아니면 중심 벡터 최근접) 또는 'unassigned'(분야 미정도 버리지 않음).
- 동일성: 대표 문장 임베딩 cosine ≥ 0.9(config.PROMOTION_SAME_SIM)인 기존 큐 항목이 있으면 같은 페인으로 보고 넣지 않는다
  (지도 재군집으로 묶음 id·문장이 조금 바뀌어도 대응).
- 선정: 풀마다 아직 시도하지 않은(queued) 항목 중 우선순위 상위. 첫 실행 풀당 10, 정상 운영 주당 풀당 2.
- 실행: 리포트 파이프라인 그대로(검색어 확장 포함, 사용자 확인 없음). 예산은 LLM(scope="promotion") —
  승격 몫 일 $2, 리포트 전체 일 $3 안이라 사용자 요청 리포트 몫 $1은 항상 남는다(E2·D2).
  예산이 모자라면 그 항목과 나머지는 상태를 그대로 두고 다음 날로 이월한다.
  게이트(관련 M ≥ 30, 등장 월 ≥ 3) 통과 = passed, 미통과 = failed_gate('검증 대기 페인', 카드 생성 제외).
- 재검증(D16, D3 대체): passed·failed_gate 모두 대상. 마지막 리포트의 적중 키 집합(report_hits)에 없던
  새 적중 키(키워드 전체 + 상한 없는 의미 검색)가 10건 이상이거나, 마지막 리포트가 90일을 넘었으면 대상.
  월 상한 10건, 우선순위 = 새 키 수 → 경과일. 판정은 검색·임베딩만 써서 LLM 비용이 없다.
"""
from __future__ import annotations

import json
from collections import Counter
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from pathlib import Path

import numpy as np

from .. import config
from .. import db as pp_db
from ..textnorm import normalize, text_hash
from . import radar_db

FIRST_RUN_PER_POOL = 10
WEEKLY_PER_POOL = 2
REVALIDATE_NEW_KEYS = 10
REVALIDATE_AGE_DAYS = 90          # 이 일수를 '넘으면'(> 90) 근거 노후
REVALIDATE_MONTHLY_CAP = 10
UNASSIGNED = "unassigned"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def cluster_key(pain: str) -> str:
    return text_hash(normalize(pain))


def _unit(v) -> np.ndarray:
    v = np.asarray(v, dtype=np.float32)
    return v / (np.linalg.norm(v) or 1)


# ---- 넣기 ----
@dataclass
class EnqueueResult:
    added: list[dict] = field(default_factory=list)       # {id, pain, pool, basis, n_signals}
    same: list[dict] = field(default_factory=list)        # {pain, same_as_id, same_as_pain, similarity}


def _item_sources(item: dict) -> list[tuple[str, str]]:
    """D6 투표용 (source, board) — 인용 글마다 한 표. 인용이 없으면 묶음의 보드 목록."""
    out = [(q["source"], q["board"]) for q in item.get("quotes") or [] if q.get("source")]
    if out:
        return out
    return [tuple(b.split(":", 1)) for b in item.get("boards") or [] if ":" in b]


def _pool_of(rconn, item: dict, vec, model: str) -> tuple[str, str]:
    from .fields import bundle_field
    fid, basis = bundle_field(rconn, _item_sources(item), vec, model)
    return (fid or UNASSIGNED), basis


def enqueue_map(map_id: str, *, embedder, db_path: str | Path | None = None, radar_path: str | Path | None = None,
                target: str | None = None) -> EnqueueResult:
    db_path = Path(db_path or config.DB_PATH)
    pp = pp_db.open_read(db_path)
    try:
        row = pp.execute("SELECT map_json, target FROM pain_maps WHERE id=?", (map_id,)).fetchone()
    finally:
        pp.close()
    if row is None:
        raise ValueError(f"페인 지도 없음: {map_id}")
    pm = json.loads(row["map_json"])
    tgt = (target if target is not None else row["target"] or "").strip()
    items = [it for it in pm.get("items") or [] if (it.get("pain") or "").strip()]
    res = EnqueueResult()
    if not items:
        return res
    model = embedder.model_name
    vecs = [_unit(v) for v in embedder.encode([it["pain"] for it in items])]
    conn = radar_db.open_write(radar_path)
    try:
        known = [(r["id"], r["pain"], _unit(np.frombuffer(r["pain_vec"], dtype=np.float32)))
                 for r in conn.execute("SELECT id, pain, pain_vec FROM promotion_queue WHERE pain_vec IS NOT NULL"
                                       " AND vec_model=?", (model,))]
        for it, v in zip(items, vecs):
            pain = it["pain"].strip()
            best = max(((float(kv @ v), kid, kp) for kid, kp, kv in known), default=None, key=lambda t: t[0])
            if best and best[0] >= config.PROMOTION_SAME_SIM:
                res.same.append({"pain": pain, "same_as_id": best[1], "same_as_pain": best[2],
                                 "similarity": round(best[0], 4)})
                continue
            pool, basis = _pool_of(conn, it, v, model)
            now = _now()
            with conn:
                cur = conn.execute(
                    "INSERT OR IGNORE INTO promotion_queue(cluster_key, pain, target, pool, priority, status, enqueued_at,"
                    " updated_at, pain_vec, vec_model, field_basis, map_id, n_signals)"
                    " VALUES (?,?,?,?,?,'queued',?,?,?,?,?,?,?)",
                    (cluster_key(pain), pain, tgt, pool, float(it.get("n_posts") or 0), now, now,
                     v.astype(np.float32).tobytes(), model, basis, map_id, int(it.get("n_posts") or 0)))
            if not cur.rowcount:                       # 정규화 문장이 완전히 같은 기존 항목(다른 임베딩 모델로 넣은 것)
                ex = conn.execute("SELECT id, pain FROM promotion_queue WHERE cluster_key=?", (cluster_key(pain),)).fetchone()
                res.same.append({"pain": pain, "same_as_id": ex["id"], "same_as_pain": ex["pain"], "similarity": 1.0})
                continue
            known.append((cur.lastrowid, pain, v))
            res.added.append({"id": cur.lastrowid, "pain": pain, "pool": pool, "basis": basis,
                              "n_signals": int(it.get("n_posts") or 0)})
    finally:
        conn.close()
    return res


# ---- 선정 ----
def select_batch(conn, per_pool: int) -> list[dict]:
    """풀마다 queued 상위 per_pool개. 풀 이름 순 → 우선순위 내림차순 → 먼저 넣은 순."""
    out: list[dict] = []
    pools = [r[0] for r in conn.execute("SELECT DISTINCT pool FROM promotion_queue WHERE status='queued' ORDER BY pool")]
    for p in pools:
        out += [dict(r) for r in conn.execute(
            "SELECT * FROM promotion_queue WHERE status='queued' AND pool=? ORDER BY priority DESC, id LIMIT ?",
            (p, per_pool))]
    return out


# ---- 실행 ----
@dataclass
class RunSummary:
    done: list[dict] = field(default_factory=list)          # {id, pain, status, report_id, kind}
    errors: list[dict] = field(default_factory=list)
    carried: int = 0                                        # 예산 부족으로 다음 날로 넘긴 수
    stopped: str | None = None                              # 예산 중단 사유


def _report_once(row: dict, *, db_path, llm, embedder, today):
    from ..expand import expand_query
    from ..pipeline import GenerateRequest, generate_report
    q = expand_query(row["pain"], row["target"], llm)
    req = GenerateRequest(pain=q.pain, target=q.target, terms=q.terms, generated_terms=q.generated_terms,
                          expansion_status=q.expansion_status)
    report, _ = generate_report(req, db_path=db_path, llm=llm, embedder=embedder, today=today)
    return report


def run_items(rows: list[dict], *, kind: str, llm, embedder, db_path: str | Path | None = None,
              radar_path: str | Path | None = None, today: date | None = None, progress=None,
              due_info: dict[int, dict] | None = None) -> RunSummary:
    """rows를 차례로 리포트로 돌린다. kind: promote | revalidate. llm은 scope='promotion'이어야 한다."""
    from ..llm import DailyLimitExceeded
    if getattr(llm, "scope", None) != "promotion":
        raise ValueError("승격·재검증은 LLM(scope='promotion')으로만 돌린다(승격 몫 일 $2, 사용자 몫 $1 보장)")
    db_path = Path(db_path or config.DB_PATH)
    say = progress or (lambda *_: None)
    due_info = due_info or {}
    s = RunSummary()
    for i, row in enumerate(rows):
        try:
            llm.check_budget(config.PROMOTION_EST_USD, scope="promotion")
        except DailyLimitExceeded as e:
            s.carried, s.stopped = len(rows) - i, str(e)
            break
        say(f"{'재검증' if kind == 'revalidate' else '승격'} #{row['id']} {row['pain']}")
        conn = radar_db.open_write(radar_path)
        try:
            with conn:
                conn.execute("UPDATE promotion_queue SET status='running', updated_at=? WHERE id=?", (_now(), row["id"]))
        finally:
            conn.close()
        status, report_id, err = None, None, None
        try:
            report = _report_once(row, db_path=db_path, llm=llm, embedder=embedder, today=today)
            status = "failed_gate" if report.metrics.insufficient else "passed"
            report_id = report.id
        except DailyLimitExceeded as e:              # 사전 견적보다 비싼 리포트 — 되돌리고 이월
            conn = radar_db.open_write(radar_path)
            try:
                with conn:
                    conn.execute("UPDATE promotion_queue SET status=?, updated_at=? WHERE id=?",
                                 (row["status"], _now(), row["id"]))
            finally:
                conn.close()
            s.carried, s.stopped = len(rows) - i, str(e)
            break
        except Exception as e:                       # noqa: BLE001 — 한 항목 실패가 배치를 멈추지 않게
            status, err = "error", f"{type(e).__name__}: {e}"[:300]
        info = due_info.get(row["id"], {})
        now = _now()
        conn = radar_db.open_write(radar_path)
        try:
            with conn:
                if status == "error" and kind == "revalidate":
                    # 재검증 실패는 이전 검증 결과를 지우지 않는다(카드가 기대는 리포트 유지)
                    conn.execute("UPDATE promotion_queue SET status=?, error=?, attempts=attempts+1, updated_at=?"
                                 " WHERE id=?", (row["status"], err, now, row["id"]))
                elif status == "error":
                    conn.execute("UPDATE promotion_queue SET status='error', error=?, attempts=attempts+1, updated_at=?"
                                 " WHERE id=?", (err, now, row["id"]))
                else:
                    conn.execute("UPDATE promotion_queue SET status=?, report_id=?, error=NULL, attempts=attempts+1,"
                                 " last_report_at=?, updated_at=? WHERE id=?", (status, report_id, now, now, row["id"]))
                conn.execute("INSERT INTO promotion_runs(queue_id, kind, status, report_id, prev_report_id, new_keys,"
                             " age_days, error, ran_at) VALUES (?,?,?,?,?,?,?,?,?)",
                             (row["id"], kind, status, report_id, row.get("report_id"), info.get("new_keys"),
                              info.get("age_days"), err, now))
        finally:
            conn.close()
        rec = {"id": row["id"], "pain": row["pain"], "status": status, "report_id": report_id, "kind": kind}
        (s.errors if status == "error" else s.done).append({**rec, "error": err} if err else rec)
    return s


def run_promotions(*, llm, embedder, per_pool: int = WEEKLY_PER_POOL, db_path=None, radar_path=None,
                   today: date | None = None, progress=None) -> RunSummary:
    conn = radar_db.open_read(radar_path)
    try:
        rows = select_batch(conn, per_pool)
    finally:
        conn.close()
    return run_items(rows, kind="promote", llm=llm, embedder=embedder, db_path=db_path, radar_path=radar_path,
                     today=today, progress=progress)


# ---- 재검증(D16) ----
@dataclass
class Due:
    queue_id: int
    pain: str
    status: str
    report_id: str
    new_keys: int
    age_days: int
    reasons: list[str]
    baseline_keys: int


def current_hit_keys(store, conn, *, pain: str, terms: list[str], sources: list[str] | None, since_day: str,
                     embedder) -> set[str]:
    """지금 코퍼스에서 이 페인의 적중 키: 키워드 FTS 전체 + 의미 검색(임계 이상, 상한 없음)."""
    from ..search import semantic_search
    from ..textnorm import fts_match
    match = fts_match(terms)
    keys = set(store.search_keys(match, sources=sources or None, since_day=since_day)) if match else set()
    if config.SEMANTIC_SEARCH and embedder is not None:
        vec = embedder.encode([pain])[0]
        sem = semantic_search(conn, vec, embedder, sources=sources or None, since_day=since_day,
                              threshold=config.SEMANTIC_THRESHOLD, cap=None)
        keys |= set(sem["keys_all"])
    return keys


def revalidation_due(*, embedder, db_path: str | Path | None = None, radar_path: str | Path | None = None,
                     today: date | None = None) -> tuple[list[Due], int]:
    """재검증 대상(우선순위 순, 월 상한으로 자르기 전 전부)과 이번 달 남은 재검증 수."""
    from dccrawler.storage import Store
    from ..aggregate import window_since
    db_path = Path(db_path or config.DB_PATH)
    today = today or date.today()
    rconn = radar_db.open_read(radar_path)
    try:
        rows = [dict(r) for r in rconn.execute(
            "SELECT id, pain, status, report_id FROM promotion_queue"
            " WHERE status IN ('passed', 'failed_gate') AND report_id IS NOT NULL ORDER BY id")]
        month0 = today.replace(day=1).isoformat()
        used = rconn.execute("SELECT COUNT(*) FROM promotion_runs WHERE kind='revalidate' AND ran_at >= ?",
                             (month0,)).fetchone()[0]
    finally:
        rconn.close()
    left = max(0, REVALIDATE_MONTHLY_CAP - used)
    if not rows:
        return [], left
    since = window_since(today)
    store = Store(db_path, readonly=True)
    out: list[Due] = []
    try:
        conn = store.conn
        for r in rows:
            rep = conn.execute("SELECT query_json, terms_json, sources_json, created_at FROM reports WHERE id=?",
                               (r["report_id"],)).fetchone()
            if rep is None:
                continue
            q = json.loads(rep["query_json"])
            sources = q.get("sources") or []          # 사용자가 고른 소스만(전체 검색이면 빈 목록 = 전체)
            old = {k for (k,) in conn.execute("SELECT post_key FROM report_hits WHERE report_id=?", (r["report_id"],))}
            cur = current_hit_keys(store, conn, pain=q.get("pain") or r["pain"], terms=json.loads(rep["terms_json"]),
                                   sources=sources, since_day=since, embedder=embedder)
            new = len(cur - old)
            age = (today - date.fromisoformat(rep["created_at"][:10])).days
            reasons = []
            if new >= REVALIDATE_NEW_KEYS:
                reasons.append(f"새 적중 글 {new}건")
            if age > REVALIDATE_AGE_DAYS:
                reasons.append(f"마지막 리포트 {age}일 경과")
            if reasons:
                out.append(Due(queue_id=r["id"], pain=r["pain"], status=r["status"], report_id=r["report_id"],
                               new_keys=new, age_days=age, reasons=reasons, baseline_keys=len(old)))
    finally:
        store.close()
    out.sort(key=lambda d: (-d.new_keys, -d.age_days, d.queue_id))
    return out, left


def run_revalidations(*, llm, embedder, db_path=None, radar_path=None, today: date | None = None,
                      progress=None) -> tuple[RunSummary, list[Due]]:
    due, left = revalidation_due(embedder=embedder, db_path=db_path, radar_path=radar_path, today=today)
    picked = due[:left]
    conn = radar_db.open_read(radar_path)
    try:
        rows = [dict(conn.execute("SELECT * FROM promotion_queue WHERE id=?", (d.queue_id,)).fetchone()) for d in picked]
    finally:
        conn.close()
    info = {d.queue_id: {"new_keys": d.new_keys, "age_days": d.age_days} for d in picked}
    s = run_items(rows, kind="revalidate", llm=llm, embedder=embedder, db_path=db_path, radar_path=radar_path,
                  today=today, progress=progress, due_info=info)
    return s, due[left:]


def queue_counts(conn) -> dict[str, Counter]:
    out: dict[str, Counter] = {}
    for r in conn.execute("SELECT pool, status, COUNT(*) AS n FROM promotion_queue GROUP BY pool, status"):
        out.setdefault(r["pool"], Counter())[r["status"]] = r["n"]
    return out
