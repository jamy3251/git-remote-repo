"""API 키 거부(401·403)는 일괄 작업이 삼키지 않는다.

2026-10-29~11-23 키가 거부되는 동안 수집 배치는 성공으로 보고하고 불편 추출은 조용히 0건이었다
(discover·collect_daily·classify·promotion이 LLMError를 모두 삼킴). 키 거부는 LLMAuthError로 올라와
배치를 멈추고, 수집 CLI는 0이 아닌 코드로 끝나고, 승격 큐는 failed_gate가 아니라 원래 상태로 남아야 한다.
"""
from datetime import date, datetime, timezone

import pytest

from painpointer import config, db
from painpointer.classify import classify
from painpointer.collect_daily import Collector
from painpointer.embed import HashEmbedder
from painpointer.llm import LLM, LLMAuthError
from painpointer.radar import promotion, radar_db

from conftest import MODEL, TODAY, FakeClient, golden_posts
from test_collect import FakeSource, _posts, _runs, _watch
from test_radar_promotion import _map, _queue_rows

ALWAYS = lambda req, n: True   # noqa: E731


def _auth_llm(db_path, **kw):
    return LLM(db_path, client=FakeClient(auth_fail_predicate=ALWAYS), sleep=lambda *_: None, **kw)


def test_auth_error_raises_without_retry_and_is_recorded(tmp_db):
    llm = _auth_llm(tmp_db)
    with pytest.raises(LLMAuthError):
        llm.call("classify", MODEL, "s", "u", schema={"type": "object", "properties": {"judgments": {}}},
                 prompt_hash="h", retries=3)
    assert len(llm.client.calls) == 1                       # 재시도 없음
    conn = db.open_read(tmp_db)
    try:
        rows = conn.execute("SELECT status, error FROM llm_calls").fetchall()
    finally:
        conn.close()
    assert len(rows) == 1 and rows[0]["status"] == "failed" and "AuthenticationError" in rows[0]["error"]


def test_connection_error_is_still_plain_failure(tmp_db):
    """연결 오류(fail_predicate)는 예전처럼 글별 실패로 남는다(키 거부만 전파)."""
    llm = LLM(tmp_db, client=FakeClient(fail_predicate=ALWAYS), sleep=lambda *_: None)
    res = classify(golden_posts(4), "배달 지연", "20대", "ph", llm, db_path=tmp_db)
    assert res.judgments and all(j.status == "failed" for j in res.judgments)


def test_classify_propagates_auth_error(tmp_db):
    with pytest.raises(LLMAuthError):
        classify(golden_posts(4), "배달 지연", "20대", "ph", _auth_llm(tmp_db), db_path=tmp_db)


def _collector(tmp_db, tmp_path, llm, sent):
    FakeSource.registry = {("dcinside", "A"): {"pages": [_posts("A", "2026-09-20", [1, 2])]}}
    _watch(tmp_db, [("dcinside", "A", "")])
    return Collector(tmp_db, source_factory=FakeSource, lock_path=tmp_path / "l", today=date(2026, 9, 21),
                     max_pages=10, delay=0, llm=llm, webhook=lambda url, text: sent.append(text))


def test_collect_auth_error_saves_posts_sends_webhook_and_marks_failure(tmp_db, tmp_path):
    sent, msgs = [], []
    c = _collector(tmp_db, tmp_path, _auth_llm(tmp_db), sent)
    res = c.run(progress=msgs.append)
    assert res[0]["status"] == "ok" and res[0]["n_new"] == 2         # 수집한 글은 저장됨
    conn = db.open_read(tmp_db)
    try:
        assert conn.execute("SELECT COUNT(*) FROM posts").fetchone()[0] == 2
    finally:
        conn.close()
    assert c.extract_error and "LLMAuthError" in c.extract_error
    assert len(sent) == 1 and "API 키 거부" in sent[0]
    assert any("API 키 거부" in m for m in msgs)
    assert _runs(tmp_db)[0]["status"] == "ok"


def test_collect_cli_exits_nonzero_on_extract_failure(tmp_db, tmp_path, monkeypatch):
    from painpointer import __main__ as cli
    from painpointer import collect_daily
    sent = []
    auth = _auth_llm(tmp_db)
    real = collect_daily.Collector

    def factory(db_path, **kw):                 # CLI가 만드는 실제 LLM 대신 401을 내는 가짜 클라이언트
        c = _collector(tmp_db, tmp_path, auth, sent)
        assert isinstance(c, real)
        return c
    monkeypatch.setattr(collect_daily, "Collector", factory)
    monkeypatch.setattr(config, "COLLECT_EXTRACT", True)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test-not-used")
    with pytest.raises(SystemExit) as ei:
        cli.main(["--db", str(tmp_db), "collect", "--no-embed", "--delay", "0"])
    assert ei.value.code not in (0, None)       # 문자열 코드 → 종료 코드 1
    assert sent


def test_collect_cli_exits_zero_when_extract_ok(tmp_db, tmp_path, monkeypatch):
    from painpointer import __main__ as cli
    from painpointer import collect_daily
    ok = LLM(tmp_db, client=FakeClient(), sleep=lambda *_: None)
    monkeypatch.setattr(collect_daily, "Collector", lambda db_path, **kw: _collector(tmp_db, tmp_path, ok, []))
    monkeypatch.setattr(config, "COLLECT_EXTRACT", True)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test-not-used")
    cli.main(["--db", str(tmp_db), "collect", "--no-embed", "--delay", "0"])   # SystemExit 없음


def test_promotion_auth_error_restores_row_and_records_no_run(golden_db, fake_client):
    rdb = radar_db.init_radar_db()
    pm = _map(golden_db, fake_client)
    promotion.enqueue_map(pm.id, embedder=HashEmbedder(), db_path=golden_db)
    before = {r["id"]: (r["status"], r["attempts"], r["report_id"]) for r in _queue_rows(rdb)}
    llm = _auth_llm(golden_db, scope="promotion")
    s = promotion.run_promotions(llm=llm, embedder=HashEmbedder(), per_pool=10, db_path=golden_db, today=TODAY)
    assert s.stopped and "API 키 거부" in s.stopped
    assert s.carried == len(pm.items) and not s.done and not s.errors
    after = {r["id"]: (r["status"], r["attempts"], r["report_id"]) for r in _queue_rows(rdb)}
    assert after == before                                          # queued 그대로(failed_gate 아님)
    conn = radar_db.open_read(rdb)
    try:
        assert conn.execute("SELECT COUNT(*) FROM promotion_runs").fetchone()[0] == 0
    finally:
        conn.close()


def test_screen_pending_propagates_auth_error(golden_db, fake_client):
    radar_db.init_radar_db()
    pm = _map(golden_db, fake_client)
    promotion.enqueue_map(pm.id, embedder=HashEmbedder(), db_path=golden_db)
    with pytest.raises(LLMAuthError):
        promotion.screen_pending(llm=_auth_llm(golden_db))


def test_status_shows_failed_calls_and_auth_warning(tmp_db, capsys):
    from painpointer import __main__ as cli
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    conn = db.open_write(tmp_db)
    with conn:
        conn.execute("INSERT INTO llm_calls(stage, model, prompt_hash, request, status, error, ts, scope)"
                     " VALUES ('discover',?,'h','{}','failed',?,?,'report')",
                     (MODEL, "AuthenticationError: Error code: 401 - invalid x-api-key", now))
        conn.execute("INSERT INTO llm_calls(stage, model, prompt_hash, request, status, ts, scope)"
                     " VALUES ('discover',?,'h','{}','ok','2000-01-01T00:00:00+00:00','report')", (MODEL,))
    conn.close()
    cli.main(["--db", str(tmp_db), "status"])
    out = capsys.readouterr().out
    assert "오늘 실패 1회" in out and "401" in out
    assert "API 키 거부" in out


def test_status_no_warning_without_auth_failure(tmp_db, capsys):
    from painpointer import __main__ as cli
    cli.main(["--db", str(tmp_db), "status"])
    out = capsys.readouterr().out
    assert "오늘 실패 0회" in out and "API 키 거부" not in out


from test_radar_promotion import _map, rdb  # noqa: E402,F401 — 승격 시험의 고정물 재사용


def test_review_step_auth_error_stops_batch_without_mark(golden_db, rdb):
    """다시 보기 도중 키 거부: 리포트 기록은 남기고 표시는 붙이지 않으며 배치를 멈춘다(실패 표로 세지 않는다)."""
    from conftest import FakeClient
    from painpointer.embed import HashEmbedder
    from painpointer.llm import LLM
    from painpointer.radar import promotion, radar_db
    fc = FakeClient()
    from conftest import TODAY
    pm = _map(golden_db, fc)
    promotion.enqueue_map(pm.id, embedder=HashEmbedder(), db_path=golden_db)
    is_narrow = lambda req, n: "label" in req["output_config"]["format"]["schema"]["properties"]["judgments"][
        "items"]["properties"] if "judgments" in req["output_config"]["format"]["schema"]["properties"] else False
    fc.auth_fail_predicate = is_narrow
    llm = LLM(golden_db, client=fc, sleep=lambda *_: None, scope="promotion")
    s = promotion.run_promotions(llm=llm, embedder=HashEmbedder(), per_pool=10, db_path=golden_db, today=TODAY)
    assert s.stopped and "키" in s.stopped
    conn = radar_db.open_read(rdb)
    try:
        assert all(r["review_verdict"] is None for r in conn.execute("SELECT review_verdict FROM promotion_queue"))
    finally:
        conn.close()


def test_pain_merge_auth_error_is_raised(tmp_db):
    """같은 페인 판정 도중 키 거부는 '다름'으로 삼키지 않는다."""
    import pytest
    from conftest import FakeClient
    from painpointer.llm import LLM, LLMAuthError
    from painpointer.radar import promotion
    fc = FakeClient(auth_fail_predicate=lambda req, n: True)
    llm = LLM(tmp_db, client=fc, sleep=lambda *_: None, scope="radar")
    with pytest.raises(LLMAuthError):
        promotion.confirm_same_pains(llm, [("배달이 늦다", "배달 도착이 늦다")])
