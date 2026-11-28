"""승격 리포트 다시 보기: 기본 판정(Haiku)이 '관련'으로 본 글을 좁은 기준(classify_narrow)으로 다시 판정해 게이트를 다시 잰다.

왜(2026-11-28 실측): 기본 판정의 '관련' 중 좁은 기준(그 불편을 글에서 직접 말함)을 통과하는 글은 21~37%뿐이라,
느슨한 게이트 통과가 근거를 부풀렸다(통과 9건 중 8건이 다시 보면 미달). 승격·재검증에서 통과한 리포트만 다시 본다.

투표(2026-11-28 실측): 같은 다시 보기를 두 번 돌리면 'same' 41건 중 18건만 겹쳤다. claude-sonnet-5-5는 temperature를
받지 않아(llm._NO_TEMPERATURE) 호출마다 표본이 달라지고, 묶음 구성·순서도 실행마다 달랐다. 그래서 글마다 두 번 묻고,
두 표가 갈린 글만 세 번째로 묻는다.
- 표 하나 = label이 same이고 evidence가 원문에 있을 때 same.
- n_same = same 표가 2개 이상(2/2 또는 2/3)인 글. 보고용.
- 흔들림(n_unstable) = 1·2표가 갈린 글. 세 번째 표로 2/3 same이 되어도 흔들림으로 센다.
- 게이트(passed)·개월·메모의 관련 수 = 흔들리지 않은 same(1·2표 모두 same)만. 표본 운에 기대 통과하지 않게 보수적으로 잰다.
  게이트는 그중 한 글쓴이당 config.AUTHOR_CAP건까지만 센다(2026-11-29, 목소리 큰 한 사람이 숫자를 채우지 않게).
- 표마다 캐시 신원이 따로다: judgments.prompt_hash = prompt_hash(system) + "#v{n}". 예전 한 표 행(접미사 없음)은
  그대로 두고 쓰지 않는다. 같은 글·표는 다시 사지 않는다. 원 리포트·기본 판정은 바꾸지 않는다.
- 묶음: 크기 BATCH 고정, 글 키 정렬. 2표는 역순으로 묶는다 — 같은 순서면 같은 글이 같은 이웃·같은 자리에 놓여
  위치 효과(앞쪽 글을 후하게/박하게 보는 경향)가 두 표에 똑같이 들어가 서로 독립적인 표가 되지 못한다.
- 표가 모자란 글(호출 실패·응답 누락)이 있으면 n_failed로 세고, promotion은 큐를 표시하지 않고 건너뛴다
  (다음 실행은 모자란 표만 산다).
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

# 좁은·엄격 기준 공용 응답 스키마(scripts/narrow_rejudge.py·rejudge_strict.py·narrow_eval.py도 이것을 쓴다)
SCHEMA = {"type": "object", "properties": {"judgments": {"type": "array", "items": {
    "type": "object", "properties": {"id": {"type": "string"}, "evidence": {"type": "string"},
        "label": {"type": "string", "enum": ["same", "other", "none", "unclear"]}},
    "required": ["id", "evidence", "label"], "additionalProperties": False}}},
    "required": ["judgments"], "additionalProperties": False}
BATCH = 8
VOTES = (1, 2, 3)                       # 3표는 1·2표가 갈린 글만


def judge_batch(llm, model: str, system: str, ph: str, pain: str, target: str, posts: list, max_tokens: int) -> list:
    """posts 한 묶음을 좁은(또는 엄격) 기준으로 판정한다. posts와 같은 순서로 {label, evidence, evidence_ok} 또는
    None(응답에 빠짐)을 돌려준다. 호출 실패는 LLMError(예산 초과는 DailyLimitExceeded)로 그대로 던진다."""
    raw = llm.call("classify", model, system, build_user(pain, target or "", posts), schema=SCHEMA,
                   prompt_hash=ph, max_tokens=max_tokens, required=("judgments",))
    got = {str(x.get("id")): x for x in raw.get("judgments") or [] if isinstance(x, dict)}
    out = []
    for i, p in enumerate(posts, 1):
        x = got.get(str(i))
        if x is None:
            out.append(None)
            continue
        ev = str(x.get("evidence") or "")
        out.append({"label": x.get("label"), "evidence": ev,
                    "evidence_ok": bool(ev) and bool(verify_quote(ev, p.index_text()))})
    return out


def vote_hash(ph: str, n: int) -> str:
    """n번째 표의 judgments.prompt_hash. 표끼리, 그리고 예전 한 표 행(ph 그대로)과 섞이지 않게 한다."""
    return f"{ph}#v{n}"


@dataclass
class ReviewResult:
    report_id: str
    n_before: int                       # 기본 판정 관련 수
    n_same: int = 0                     # 좁은 기준 관련 수(same 표 ≥ 2, 보고용)
    n_stable: int = 0                   # 1·2표 모두 same(게이트·개월·메모에 쓰는 수)
    n_unstable: int = 0                 # 1·2표가 갈린 글(흔들림)
    months: list[str] = field(default_factory=list)   # n_stable 글의 개월
    n_failed: int = 0                   # 표가 모자란 글(호출 실패·응답 누락) — 있으면 큐 표시 보류
    n_new: int = 0                      # 이번에 새로 산 표 수(글×표)
    n_stable_capped: int | None = None  # n_stable을 한 글쓴이당 AUTHOR_CAP건까지 센 수(게이트). None이면 n_stable
    top_author: int = 0                 # n_stable 중 한 글쓴이(식별된 경우)의 최다 글 수
    model: str = ""

    @property
    def passed(self) -> bool:
        n = self.n_stable if self.n_stable_capped is None else self.n_stable_capped
        return n >= config.MIN_RELEVANT and len(self.months) >= config.MIN_MONTHS

    def note(self, today: date | None = None) -> str:
        d = (today or date.today()).strftime("%m-%d")
        ms = ", ".join(f"{m[5:]}월" for m in self.months) or "없음"
        cap = (f", 한 글쓴이당 {config.AUTHOR_CAP}건까지 {self.n_stable_capped}"
               if self.n_stable_capped is not None and self.n_stable_capped != self.n_stable else "")
        return (f"좁은 기준 {d}: 관련 {self.n_before}→{self.n_stable}(흔들림 {self.n_unstable}{cap}),"
                f" {len(self.months)}개월({ms})")[:200]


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
    """report_id의 관련 글을 좁은 기준으로 다시 판정한다(글마다 2표, 갈리면 3표).
    예산 초과(DailyLimitExceeded)는 그대로 던진다. 다른 호출 실패는 n_failed로 센다."""
    from dccrawler.models import parse_day
    from dccrawler.storage import Store
    from ..llm import DailyLimitExceeded, LLMAuthError, LLMError, load_prompt
    from ..search import load_posts_by_keys
    say = progress or (lambda *_: None)
    db_path = Path(db_path or config.DB_PATH)
    model = model or review_model()
    system = load_prompt("classify_narrow")
    ph = prompt_hash(system)
    conn = db.open_read(db_path)
    try:
        rep, keys = relevant_keys(conn, report_id)
        kset = set(keys)
        votes: dict[int, dict[str, bool]] = {
            n: {r["post_key"]: bool(r["relevant"]) for r in conn.execute(
                "SELECT post_key, relevant FROM judgments WHERE pain_hash=? AND prompt_hash=? AND model=?"
                " AND status='ok'", (rep["query_hash"], vote_hash(ph, n), model)) if r["post_key"] in kset}
            for n in VOTES}
    finally:
        conn.close()
    q = json.loads(rep["query_json"])
    res = ReviewResult(report_id=report_id, n_before=len(keys), model=model)
    store = Store(db_path, readonly=True)
    try:
        posts = {p.key: p for p in load_posts_by_keys(store, keys)}
    finally:
        store.close()

    def run_vote(n: int, todo: list[str]) -> None:
        vph = vote_hash(ph, n)
        for i in range(0, len(todo), BATCH):
            ch = [posts[k] for k in todo[i:i + BATCH]]
            try:
                out = judge_batch(llm, model, system, vph, q["pain"], q.get("target") or "", ch,
                                  max_tokens=300 * len(ch) + 200)
            except (DailyLimitExceeded, LLMAuthError):
                raise                               # 예산·키 거부는 다시 보기를 멈춘다(실패 표로 세면 미달처럼 보임)
            except LLMError:
                continue                            # 이 묶음의 표는 비어 있다 → 아래에서 n_failed로 센다
            js = []
            for p, x in zip(ch, out):
                if x is None:                       # 응답 누락도 표가 없는 것으로 둔다
                    continue
                same = x["label"] == "same" and x["evidence_ok"]
                inj = looks_injected(p.index_text())
                quotes = [QuoteCandidate(text=x["evidence"], verified=True, context_excerpt="")] if same and not inj else []
                js.append(Judgment(post_id=p.key, relevant=same, intensity=1 if same else 0, quotes=quotes,
                                   model=model, prompt_hash=vph, pain_hash=rep["query_hash"], status="ok",
                                   injection_flag=inj))
                votes[n][p.key] = same
            if js:
                wconn = db.open_write(db_path)
                try:
                    _save(wconn, js)
                finally:
                    wconn.close()
                res.n_new += len(js)
            say(f"다시 보기 {n}표 {min(i + BATCH, len(todo))}/{len(todo)}")

    have = [k for k in keys if k in posts]          # keys는 정렬돼 있다
    run_vote(1, [k for k in have if k not in votes[1]])
    run_vote(2, [k for k in reversed(have) if k not in votes[2]])    # 역순 — 위치 효과를 두 표에 똑같이 넣지 않게
    split = [k for k in have if k in votes[1] and k in votes[2] and votes[1][k] != votes[2][k]]
    run_vote(3, [k for k in split if k not in votes[3]])

    same_keys, stable_keys = [], []
    for k in have:                                  # 원문이 사라진 글은 묻지 못하니 관련 아님(실패 아님)
        v1, v2, v3 = votes[1].get(k), votes[2].get(k), votes[3].get(k)
        if v1 is None or v2 is None or (v1 != v2 and v3 is None):
            res.n_failed += 1
            continue
        if v1 == v2:
            if v1:
                same_keys.append(k)
                stable_keys.append(k)
        else:
            res.n_unstable += 1
            if v3:                                  # 1·2표가 1:1이므로 3표가 same이면 2/3
                same_keys.append(k)
    res.n_same, res.n_stable = len(same_keys), len(stable_keys)
    from ..aggregate import capped_count
    res.n_stable_capped, res.top_author = capped_count([posts[k] for k in stable_keys if k in posts])
    res.months = sorted({(parse_day(posts[k].created_at, posts[k].crawled_at) or "")[:7]
                         for k in stable_keys if k in posts} - {""})
    return res
