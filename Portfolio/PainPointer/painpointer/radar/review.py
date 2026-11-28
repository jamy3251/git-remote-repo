"""승격 리포트 다시 보기: 기본 판정(Haiku)이 '관련'으로 본 글을 좁은 기준(classify_narrow)으로 다시 판정해 게이트를 다시 잰다.

왜(2026-11-28 실측): 기본 판정의 '관련' 중 좁은 기준(그 불편을 글에서 직접 말함)을 통과하는 글은 21~37%뿐이라,
느슨한 게이트 통과가 근거를 부풀렸다(통과 9건 중 8건이 다시 보면 미달). 승격·재검증에서 통과한 리포트만 다시 본다.

- 판정 결과는 judgments에 (pain_hash, classify_narrow 해시, 다시 보기 모델)로 저장한다 → 같은 글은 다시 사지 않는다.
  relevant = label이 same이고 evidence가 원문에 있을 때. 원 리포트·판정은 바꾸지 않는다.
- 게이트는 리포트와 같은 MIN_RELEVANT·MIN_MONTHS. 결과는 promotion.mark_review로 큐에 표시한다.
- 기본 판정의 '무관'은 다시 보지 않는다(실측 놓침 0/45) — 다시 보기는 숫자를 줄이기만 한다.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

from .. import config, db
from ..classify import _save, build_user
from ..models import Judgment, QuoteCandidate
from ..guard import looks_injected
from ..textnorm import prompt_hash, verify_quote

SCHEMA = {"type": "object", "properties": {"judgments": {"type": "array", "items": {
    "type": "object", "properties": {"id": {"type": "string"}, "evidence": {"type": "string"},
        "label": {"type": "string", "enum": ["same", "other", "none", "unclear"]}},
    "required": ["id", "evidence", "label"], "additionalProperties": False}}},
    "required": ["judgments"], "additionalProperties": False}
BATCH = 8


@dataclass
class ReviewResult:
    report_id: str
    n_before: int                       # 기본 판정 관련 수
    n_same: int = 0                     # 좁은 기준 관련 수
    months: list[str] = field(default_factory=list)
    n_failed: int = 0                   # 응답에 빠진 글(관련 아님으로 셈)
    n_new: int = 0                      # 이번에 새로 판정한 글
    model: str = ""

    @property
    def passed(self) -> bool:
        return self.n_same >= config.MIN_RELEVANT and len(self.months) >= config.MIN_MONTHS

    def note(self, today: date | None = None) -> str:
        d = (today or date.today()).strftime("%m-%d")
        ms = ", ".join(f"{m[5:]}월" for m in self.months) or "없음"
        return f"좁은 기준 {d}: 관련 {self.n_before}→{self.n_same}, {len(self.months)}개월({ms})"[:200]


def review_model() -> str:
    return config.MODEL_REVIEW or config.MODEL_COACH or config.MODEL_CLASSIFY


def relevant_keys(conn, report_id: str) -> tuple[dict, list[str]]:
    """리포트와 그 리포트를 만든 기본 판정의 관련 글 키. 글마다 리포트 시각 이전 가장 최근 기본 판정을 쓴다."""
    rep = conn.execute("SELECT query_hash, query_json, created_at FROM reports WHERE id=?", (report_id,)).fetchone()
    if rep is None:
        raise KeyError(f"리포트 없음: {report_id}")
    rows = conn.execute(
        "SELECT j.post_key, j.relevant, j.status FROM judgments j JOIN report_hits h"
        " ON h.post_key=j.post_key AND h.report_id=? WHERE j.pain_hash=? AND j.model=? AND j.created_at<=?"
        " ORDER BY j.post_key, j.created_at",
        (report_id, rep["query_hash"], config.MODEL_CLASSIFY, rep["created_at"])).fetchall()
    last = {}
    for r in rows:                                  # 정렬상 마지막 것이 가장 최근
        last[r["post_key"]] = r
    keys = sorted(k for k, r in last.items() if r["status"] == "ok" and r["relevant"])
    return dict(rep), keys


def review_report(report_id: str, *, llm, db_path: str | Path | None = None, model: str | None = None,
                  progress=None) -> ReviewResult:
    """report_id의 관련 글을 좁은 기준으로 다시 판정한다. 예산 초과(DailyLimitExceeded)는 그대로 던진다."""
    from dccrawler.models import parse_day
    from dccrawler.storage import Store
    from ..llm import DailyLimitExceeded, LLMError, load_prompt
    from ..search import load_posts_by_keys
    say = progress or (lambda *_: None)
    db_path = Path(db_path or config.DB_PATH)
    model = model or review_model()
    system = load_prompt("classify_narrow")
    ph = prompt_hash(system)
    conn = db.open_read(db_path)
    try:
        rep, keys = relevant_keys(conn, report_id)
        cached = {r["post_key"]: bool(r["relevant"]) for r in conn.execute(
            "SELECT post_key, relevant FROM judgments WHERE pain_hash=? AND prompt_hash=? AND model=? AND status='ok'",
            (rep["query_hash"], ph, model)) if r["post_key"] in set(keys)}
    finally:
        conn.close()
    q = json.loads(rep["query_json"])
    res = ReviewResult(report_id=report_id, n_before=len(keys), model=model)
    store = Store(db_path, readonly=True)
    try:
        posts = {p.key: p for p in load_posts_by_keys(store, keys)}
    finally:
        store.close()
    todo = [k for k in keys if k not in cached and k in posts]
    for i in range(0, len(todo), BATCH):
        ch = [posts[k] for k in todo[i:i + BATCH]]
        try:
            raw = llm.call("classify", model, system, build_user(q["pain"], q.get("target") or "", ch), schema=SCHEMA,
                           prompt_hash=ph, max_tokens=300 * len(ch) + 200, required=("judgments",))
        except DailyLimitExceeded:
            raise
        except LLMError:
            res.n_failed += len(ch)
            continue
        got = {str(x.get("id")): x for x in raw.get("judgments") or [] if isinstance(x, dict)}
        js = []
        for j, p in enumerate(ch, 1):
            x = got.get(str(j))
            if x is None:
                res.n_failed += 1
                continue
            body = p.index_text()
            ev = str(x.get("evidence") or "")
            same = x.get("label") == "same" and bool(ev) and bool(verify_quote(ev, body))
            inj = looks_injected(body)
            js.append(Judgment(post_id=p.key, relevant=same, intensity=1 if same else 0,
                               quotes=[QuoteCandidate(text=ev, verified=True, context_excerpt="")] if same and not inj else [],
                               model=model, prompt_hash=ph, pain_hash=rep["query_hash"], status="ok", injection_flag=inj))
            cached[p.key] = same
        if js:
            wconn = db.open_write(db_path)
            try:
                _save(wconn, js)
            finally:
                wconn.close()
            res.n_new += len(js)
        say(f"다시 보기 {min(i + BATCH, len(todo))}/{len(todo)}")
    same_keys = [k for k in keys if cached.get(k)]
    res.n_same = len(same_keys)
    res.months = sorted({(parse_day(posts[k].created_at, posts[k].crawled_at) or "")[:7]
                         for k in same_keys if k in posts} - {""})
    return res
