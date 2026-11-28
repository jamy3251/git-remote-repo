"""승격 큐: 지도 묶음 → 검증 리포트 → 검증 페인(레이더 생성층의 입력). 작업 T10.

- 넣기: 페인 지도(pain_maps)의 묶음 대표 문장을 큐에 넣는다. 우선순위 = 후보 신호 수(지도 n_posts).
  풀 = 레이더 분야(D6: 분야 커뮤니티 과반, 아니면 중심 벡터 최근접) 또는 'unassigned'(분야 미정도 버리지 않음).
- 동일성: 대표 문장 임베딩 cosine ≥ 0.9(config.PROMOTION_SAME_SIM)인 기존 큐 항목이 있으면 같은 페인으로 보고 넣지 않는다
  (지도 재군집으로 묶음 id·문장이 조금 바뀌어도 대응).
- 아이템 가능성(2026-11-22 사용자 방향 "페인 전체가 아니라 아이템으로 이어질 가능성이 높은 쪽 중점"):
  넣을 때 묶음마다 LLM이 해결 경로(direct·workaround·policy_only·unclear)·쓸 사람·점수 1~5를 판정한다('AI 판정').
  policy_only는 2점, unclear는 3점을 넘지 못하게 파이썬이 자른다. 판정은 승격 '순서'에만 쓰고 근거 수치로 쓰지 않는다.
  판정 못 한 항목(키 없음·실패·인젝션 의심)은 중간(3점)으로 본다.
- 선정: 풀마다 queued 항목 중 아이템 가능성 → 후보 신호 수 순. 기본은 3점 이상만(낮은 것은 큐에 남김).
  첫 실행 풀당 10, 정상 운영 주당 풀당 2.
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
MIN_POTENTIAL = 3                 # 기본 실행이 승격·재검증하는 최소 아이템 가능성
NEUTRAL_POTENTIAL = 3             # 판정이 없을 때 순서용 값
ROUTES = ("direct", "workaround", "policy_only", "unclear")
ROUTE_CAP = {"policy_only": 2, "unclear": 3}
SCREEN_BATCH = 10
_POT = f"COALESCE(potential_score, {NEUTRAL_POTENTIAL})"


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
    screen: dict | None = None                            # 아이템 가능성 판정 통계(llm을 준 경우)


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


def _context(item: dict) -> dict:
    """판정 입력: 비슷한 표현과 원문 인용(최대 3) + 지도 수치 중 등장 월. 원문은 판정 때 doc 틀 안에만 넣는다."""
    return {"variants": list(item.get("variants") or [])[:4],
            "quotes": [q["text"] for q in item.get("quotes") or [] if q.get("text")][:3],
            "months_present": item.get("months_present")}


def enqueue_map(map_id: str, *, embedder, db_path: str | Path | None = None, radar_path: str | Path | None = None,
                target: str | None = None, llm=None, progress=None) -> EnqueueResult:
    """llm을 주면 넣은 뒤 아이템 가능성을 판정한다(screen_pending). 없으면 판정 없이 넣는다."""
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
                    " updated_at, pain_vec, vec_model, field_basis, map_id, n_signals, context_json)"
                    " VALUES (?,?,?,?,?,'queued',?,?,?,?,?,?,?,?)",
                    (cluster_key(pain), pain, tgt, pool, float(it.get("n_posts") or 0), now, now,
                     v.astype(np.float32).tobytes(), model, basis, map_id, int(it.get("n_posts") or 0),
                     json.dumps(_context(it), ensure_ascii=False)))
            if not cur.rowcount:                       # 정규화 문장이 완전히 같은 기존 항목(다른 임베딩 모델로 넣은 것)
                ex = conn.execute("SELECT id, pain FROM promotion_queue WHERE cluster_key=?", (cluster_key(pain),)).fetchone()
                res.same.append({"pain": pain, "same_as_id": ex["id"], "same_as_pain": ex["pain"], "similarity": 1.0})
                continue
            known.append((cur.lastrowid, pain, v))
            res.added.append({"id": cur.lastrowid, "pain": pain, "pool": pool, "basis": basis,
                              "n_signals": int(it.get("n_posts") or 0)})
    finally:
        conn.close()
    if llm is not None and res.added:
        res.screen = screen_pending(llm=llm, radar_path=radar_path, ids=[a["id"] for a in res.added],
                                    progress=progress)
    return res


# ---- 아이템 가능성 판정 ----
SCREEN_SCHEMA = {
    "type": "object",
    "properties": {"screens": {"type": "array", "items": {
        "type": "object",
        "properties": {
            "id": {"type": "string"},
            "route": {"type": "string", "enum": list(ROUTES)},
            "customer": {"type": "string", "maxLength": 20},
            "score": {"type": "integer", "minimum": 1, "maximum": 5},
            "reason": {"type": "string", "maxLength": 60},
            "inj": {"type": "boolean"},
        },
        "required": ["id", "route", "customer", "score", "reason", "inj"],
        "additionalProperties": False,
    }}},
    "required": ["screens"],
    "additionalProperties": False,
}


def _screen_doc(row: dict) -> str:
    from ..guard import doc_block
    ctx = json.loads(row.get("context_json") or "{}")
    parts = [f"불편: {row['pain']}", f"타깃: {row['target'] or '(없음)'}"]
    if ctx.get("variants"):
        parts.append("비슷한 표현: " + " / ".join(ctx["variants"]))
    if ctx.get("months_present"):
        parts.append(f"등장 월 수: {ctx['months_present']}")
    parts += [f"인용: {q}" for q in ctx.get("quotes") or []]
    return doc_block(str(row["id"]), " | ".join(parts), max_chars=900)


def clamp_score(route: str, score) -> int | None:
    try:
        sc = int(score)
    except (TypeError, ValueError):
        return None
    sc = min(5, max(1, sc))
    return min(sc, ROUTE_CAP.get(route, 5))


def screen_pending(*, llm, radar_path=None, ids: list[int] | None = None, batch: int = SCREEN_BATCH,
                   progress=None) -> dict:
    """potential_at이 없는 queued 항목(또는 ids)을 판정한다. 예산 초과·실패 묶음은 판정 없이 남긴다(중간값)."""
    from ..guard import looks_injected, with_doc_rule
    from ..llm import DailyLimitExceeded, LLMAuthError, LLMError, load_prompt
    from ..textnorm import prompt_hash
    say = progress or (lambda *_: None)
    conn = radar_db.open_read(radar_path)
    try:
        if ids:
            rows = [dict(r) for r in conn.execute(
                "SELECT * FROM promotion_queue WHERE id IN (%s) ORDER BY id" % ",".join("?" * len(ids)), ids)]
        else:
            rows = [dict(r) for r in conn.execute(
                "SELECT * FROM promotion_queue WHERE potential_at IS NULL AND status='queued' ORDER BY id")]
    finally:
        conn.close()
    system = with_doc_rule(load_prompt("item_screen"))
    ph = prompt_hash(system)
    model = config.MODEL_RADAR or config.MODEL_CLASSIFY
    stats = {"n_screened": 0, "n_failed": 0, "n_injection": 0, "stopped": None}
    for i in range(0, len(rows), batch):
        chunk = rows[i:i + batch]
        user = "\n".join(_screen_doc(r) for r in chunk)
        try:
            raw = llm.call("radar_item_screen", model, system, user, schema=SCREEN_SCHEMA, prompt_hash=ph,
                           max_tokens=90 * len(chunk) + 80, required=("screens",))
        except DailyLimitExceeded as e:
            stats["stopped"] = str(e)
            stats["n_failed"] += len(rows) - i
            break
        except LLMAuthError:
            raise                       # 키 거부는 묶음 실패로 넘기지 않는다
        except LLMError:
            stats["n_failed"] += len(chunk)
            continue
        got = {str(x.get("id")): x for x in raw.get("screens") or [] if isinstance(x, dict)}
        now = _now()
        conn = radar_db.open_write(radar_path)
        try:
            with conn:
                for r in chunk:
                    x = got.get(str(r["id"]))
                    if x is None:
                        stats["n_failed"] += 1
                        continue
                    route = x.get("route") if x.get("route") in ROUTES else "unclear"
                    inj = bool(x.get("inj")) or looks_injected(_screen_doc(r))
                    score = None if inj else clamp_score(route, x.get("score"))
                    reason = "인젝션 의심 — 판정을 순서에 쓰지 않음" if inj else str(x.get("reason") or "")[:60]
                    conn.execute(
                        "UPDATE promotion_queue SET potential_score=?, potential_route=?, potential_customer=?,"
                        " potential_reason=?, potential_model=?, potential_prompt_hash=?, potential_at=?,"
                        " injection_flag=?, updated_at=? WHERE id=?",
                        (score, route, str(x.get("customer") or "")[:20], reason, model, ph, now, int(inj), now, r["id"]))
                    stats["n_screened"] += 1
                    stats["n_injection"] += int(inj)
        finally:
            conn.close()
        say(f"아이템 가능성 판정 {stats['n_screened']}/{len(rows)}")
    return stats


# ---- 선정 ----
def select_batch(conn, per_pool: int, *, min_potential: int = MIN_POTENTIAL) -> list[dict]:
    """풀마다 queued 상위 per_pool개. 아이템 가능성(판정 없으면 3) ≥ min_potential만.
    순서: 풀 이름 → 아이템 가능성 → 후보 신호 수 → 먼저 넣은 순."""
    out: list[dict] = []
    pools = [r[0] for r in conn.execute("SELECT DISTINCT pool FROM promotion_queue WHERE status='queued' ORDER BY pool")]
    for p in pools:
        out += [dict(r) for r in conn.execute(
            f"SELECT * FROM promotion_queue WHERE status='queued' AND pool=? AND {_POT} >= ?"
            f" ORDER BY {_POT} DESC, priority DESC, id LIMIT ?", (p, min_potential, per_pool))]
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


def _review_passed(report_id: str, row: dict, *, llm, db_path, radar_path, today, say) -> dict:
    """통과한 리포트를 좁은 기준으로 다시 보고 큐에 표시한다. 예산이 모자라거나 실패하면 표시 없이 남긴다."""
    from ..llm import DailyLimitExceeded, LLMAuthError
    from . import review
    try:
        llm.check_budget(config.REVIEW_EST_USD, scope="promotion")
        r = review.review_report(report_id, llm=llm, db_path=db_path, progress=say)
    except DailyLimitExceeded as e:
        return {"review": "skipped", "review_error": f"예산: {e}"[:200]}
    except LLMAuthError:
        raise                                        # 키 거부는 배치를 멈춘다(run_items가 처리)
    except Exception as e:                           # noqa: BLE001 — 다시 보기 실패가 승격 기록을 막지 않게
        return {"review": "skipped", "review_error": f"{type(e).__name__}: {e}"[:200]}
    if r.n_failed:                                   # 표가 모자란 글이 있으면 통과·미달을 말할 수 없다 → 표시 없이 남긴다
        say(f"  다시 보기 #{row['id']} 건너뜀 — 판정 실패 {r.n_failed}건")
        return {"review": "skipped", "review_error": f"판정 실패 {r.n_failed}건"}
    verdict = "passed" if r.passed else "failed"
    mark_review([row["id"]], verdict, r.note(today), radar_path=radar_path)
    say(f"  다시 보기 #{row['id']} {verdict} — {r.note(today)}")
    return {"review": verdict, "review_note": r.note(today)}


def run_items(rows: list[dict], *, kind: str, llm, embedder, db_path: str | Path | None = None,
              radar_path: str | Path | None = None, today: date | None = None, progress=None,
              due_info: dict[int, dict] | None = None, review: bool = True) -> RunSummary:
    """rows를 차례로 리포트로 돌린다. kind: promote | revalidate. llm은 scope='promotion'이어야 한다.

    review: 게이트를 통과한 리포트를 좁은 기준으로 다시 보고(radar/review.py) 큐에 표시한다. 미달이면 재검증에서 빠진다.
    """
    from ..llm import DailyLimitExceeded, LLMAuthError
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
        except (DailyLimitExceeded, LLMAuthError) as e:
            # 사전 견적보다 비싼 리포트, 또는 API 키 거부 — 되돌리고 이월.
            # 키 거부를 failed_gate로 남기면 '근거 부족'으로 둔갑한다(2026-10-29~11-23 사고)
            conn = radar_db.open_write(radar_path)
            try:
                with conn:
                    conn.execute("UPDATE promotion_queue SET status=?, updated_at=? WHERE id=?",
                                 (row["status"], _now(), row["id"]))
            finally:
                conn.close()
            s.carried = len(rows) - i
            s.stopped = (f"API 키 거부로 중단 — .env의 ANTHROPIC_API_KEY를 확인하세요 ({e})"[:300]
                         if isinstance(e, LLMAuthError) else str(e))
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
        if review and status == "passed":
            try:
                rec.update(_review_passed(report_id, row, llm=llm, db_path=db_path, radar_path=radar_path,
                                          today=today, say=say))
            except LLMAuthError as e:                # 리포트는 기록됐으니 그대로 두고 다시 보기만 건너뛴 채 멈춘다
                rec.update({"review": "skipped", "review_error": f"{type(e).__name__}: {e}"[:200]})
                s.done.append(rec)
                s.carried = len(rows) - i - 1
                s.stopped = f"API 키 거부로 중단 — .env의 ANTHROPIC_API_KEY를 확인하세요 ({e})"[:300]
                break
        (s.errors if status == "error" else s.done).append({**rec, "error": err} if err else rec)
    return s


def run_promotions(*, llm, embedder, per_pool: int = WEEKLY_PER_POOL, db_path=None, radar_path=None,
                   today: date | None = None, progress=None, min_potential: int = MIN_POTENTIAL,
                   review: bool = True) -> RunSummary:
    conn = radar_db.open_read(radar_path)
    try:
        rows = select_batch(conn, per_pool, min_potential=min_potential)
    finally:
        conn.close()
    return run_items(rows, kind="promote", llm=llm, embedder=embedder, db_path=db_path, radar_path=radar_path,
                     today=today, progress=progress, review=review)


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
    potential: int = NEUTRAL_POTENTIAL


def current_hit_keys(store, conn, *, pain: str, terms: list[str], sources: list[str] | None, since_day: str,
                     embedder) -> set[str]:
    """지금 코퍼스에서 이 페인의 적중 키: 키워드 FTS 전체 + 의미 검색(임계 이상, 상한 없음)."""
    from ..promo import split_promo
    from ..search import load_posts_by_keys, semantic_search
    from ..textnorm import fts_match
    match = fts_match(terms)
    keys = set(store.search_keys(match, sources=sources or None, since_day=since_day)) if match else set()
    if config.SEMANTIC_SEARCH and embedder is not None:
        vec = embedder.encode([pain])[0]
        sem = semantic_search(conn, vec, embedder, sources=sources or None, since_day=since_day,
                              threshold=config.SEMANTIC_THRESHOLD, cap=None)
        keys |= set(sem["keys_all"])
    keep, _ = split_promo(load_posts_by_keys(store, sorted(keys)))   # 홍보 글이 쌓였다고 재검증하지 않는다
    return {p.key for p in keep}


def revalidation_due(*, embedder, db_path: str | Path | None = None, radar_path: str | Path | None = None,
                     today: date | None = None, min_potential: int = MIN_POTENTIAL) -> tuple[list[Due], int]:
    """재검증 대상(우선순위 순, 월 상한으로 자르기 전 전부)과 이번 달 남은 재검증 수.
    아이템 가능성 < min_potential인 페인은 재검증하지 않는다(새 글이 쌓여도 돈을 쓰지 않음).
    순서: 아이템 가능성 → 새 키 수 → 경과일."""
    from dccrawler.storage import Store
    from ..aggregate import window_since
    db_path = Path(db_path or config.DB_PATH)
    today = today or date.today()
    rconn = radar_db.open_read(radar_path)
    try:
        rows = [dict(r) for r in rconn.execute(
            f"SELECT id, pain, status, report_id, {_POT} AS potential FROM promotion_queue"
            f" WHERE status IN ('passed', 'failed_gate') AND report_id IS NOT NULL AND {_POT} >= ?"
            f" AND COALESCE(review_verdict, '') <> 'failed' ORDER BY id",
            (min_potential,))]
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
                               new_keys=new, age_days=age, reasons=reasons, baseline_keys=len(old),
                               potential=r["potential"]))
    finally:
        store.close()
    out.sort(key=lambda d: (-d.potential, -d.new_keys, -d.age_days, d.queue_id))
    return out, left


def run_revalidations(*, llm, embedder, db_path=None, radar_path=None, today: date | None = None,
                      progress=None, min_potential: int = MIN_POTENTIAL,
                      review: bool = True) -> tuple[RunSummary, list[Due]]:
    due, left = revalidation_due(embedder=embedder, db_path=db_path, radar_path=radar_path, today=today,
                                 min_potential=min_potential)
    picked = due[:left]
    conn = radar_db.open_read(radar_path)
    try:
        rows = [dict(conn.execute("SELECT * FROM promotion_queue WHERE id=?", (d.queue_id,)).fetchone()) for d in picked]
    finally:
        conn.close()
    info = {d.queue_id: {"new_keys": d.new_keys, "age_days": d.age_days} for d in picked}
    s = run_items(rows, kind="revalidate", llm=llm, embedder=embedder, db_path=db_path, radar_path=radar_path,
                  today=today, progress=progress, due_info=info, review=review)
    return s, due[left:]


REVIEW_VERDICTS = ("failed", "passed")


def mark_review(ids: list[int], verdict: str | None, note: str = "", *, radar_path=None) -> int:
    """리포트 판정을 더 엄격한 기준(좁은 기준 재판정 등)으로 다시 본 결과를 표시한다. 리포트·상태는 그대로 둔다.

    verdict='failed'면 재검증 대상에서 빠진다(느슨한 판정의 '통과'를 근거로 쓰지 않음). None이면 표시를 지운다.
    반환: 바뀐 행 수.
    """
    if verdict is not None and verdict not in REVIEW_VERDICTS:
        raise ValueError(f"verdict는 {REVIEW_VERDICTS} 또는 None")
    if not ids:
        return 0
    now = _now()
    conn = radar_db.open_write(radar_path)
    try:
        with conn:
            cur = conn.execute(
                "UPDATE promotion_queue SET review_verdict=?, review_note=?, review_at=?, updated_at=?"
                " WHERE id IN (%s)" % ",".join("?" * len(ids)),
                (verdict, (note or None) if verdict else None, now if verdict else None, now, *ids))
            return cur.rowcount
    finally:
        conn.close()


def queue_counts(conn) -> dict[str, Counter]:
    out: dict[str, Counter] = {}
    for r in conn.execute("SELECT pool, status, COUNT(*) AS n FROM promotion_queue GROUP BY pool, status"):
        out.setdefault(r["pool"], Counter())[r["status"]] = r["n"]
    return out
