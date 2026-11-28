"""원인·결과 나누기(2026-11-28): "A라서 B" 대표 문장은 넣을 때 원인·결과 두 항목으로, 이미 큐에 있는 것은 split_queue로."""
import json

import numpy as np
import pytest

from painpointer.llm import LLMAuthError
from painpointer.radar import promotion, radar_db
from conftest import FakeClient
from test_radar_merge import DictEmbedder, _put_map, _rows, _vec, merge_llm, rdb  # noqa: F401

COMPOUND = "가게 안내가 없어서 배달이 늦게 온다"
CAUSE, EFFECT = "가게 안내가 없다", "배달이 늦게 온다"
PLAIN = "포장이 자주 터진다"


def _emb():
    return DictEmbedder({COMPOUND: _vec((0, 1.0)), CAUSE: _vec((1, 1.0)), EFFECT: _vec((2, 1.0)),
                         PLAIN: _vec((3, 1.0))})


def test_enqueue_splits_compound_into_cause_and_effect(tmp_db, rdb, merge_llm):
    _put_map(tmp_db, "m", [COMPOUND, PLAIN])
    res = promotion.enqueue_map("m", embedder=_emb(), db_path=tmp_db, llm=merge_llm)
    rows = _rows(rdb)
    assert set(rows) == {CAUSE, EFFECT, PLAIN}                   # 원 문장은 넣지 않는다
    assert res.split == [{"pain": COMPOUND, "cause": CAUSE, "effect": EFFECT}]
    for pain, part in ((CAUSE, "cause"), (EFFECT, "effect")):
        ctx = json.loads(rows[pain]["context_json"])
        assert ctx["split"] == {"part": part, "original": COMPOUND}
        assert rows[pain]["n_signals"] == 5                       # 통계는 원 묶음 그대로
    assert "split" not in json.loads(rows[PLAIN]["context_json"])


def test_enqueue_without_llm_does_not_split(tmp_db, rdb):
    _put_map(tmp_db, "m", [COMPOUND])
    promotion.enqueue_map("m", embedder=_emb(), db_path=tmp_db, llm=None)
    assert set(_rows(rdb)) == {COMPOUND}


def test_fabricated_part_is_not_split(tmp_db, rdb, merge_llm):
    s = "지어내기 안내가 없어서 배달이 늦게 온다"                     # 가짜 LLM이 원인을 원 문장에 없는 말로 쓴다
    emb = DictEmbedder({s: _vec((0, 1.0))})
    _put_map(tmp_db, "m", [s])
    res = promotion.enqueue_map("m", embedder=emb, db_path=tmp_db, llm=merge_llm)
    assert set(_rows(rdb)) == {s} and res.split == []


def test_split_failure_keeps_sentence(tmp_db, rdb):
    from painpointer.llm import LLM
    fc = FakeClient(fail_predicate=lambda req, n: "splits" in req["output_config"]["format"]["schema"]["properties"])
    llm = LLM(tmp_db, client=fc, sleep=lambda *_: None)
    _put_map(tmp_db, "m", [COMPOUND])
    promotion.enqueue_map("m", embedder=_emb(), db_path=tmp_db, llm=llm)
    assert set(_rows(rdb)) == {COMPOUND}                          # 모르면 나누지 않는다


def test_split_auth_error_is_raised(tmp_db, rdb):
    from painpointer.llm import LLM
    fc = FakeClient(auth_fail_predicate=lambda req, n: True)
    llm = LLM(tmp_db, client=fc, sleep=lambda *_: None)
    with pytest.raises(LLMAuthError):
        promotion.split_compound_pains(llm, [COMPOUND])


def test_split_queue_existing_item(tmp_db, rdb, merge_llm):
    _put_map(tmp_db, "m", [COMPOUND, PLAIN])
    promotion.enqueue_map("m", embedder=_emb(), db_path=tmp_db, llm=None)
    orig = _rows(rdb)[COMPOUND]
    dry = promotion.split_queue(llm=merge_llm, embedder=_emb(), radar_path=rdb, dry_run=True)
    assert [s["id"] for s in dry["split"]] == [orig["id"]] and set(_rows(rdb)) == {COMPOUND, PLAIN}
    res = promotion.split_queue(llm=merge_llm, embedder=_emb(), radar_path=rdb)
    rows = _rows(rdb)
    assert {a["pain"] for a in res["added"]} == {CAUSE, EFFECT} and res["kept"] == 1
    assert rows[CAUSE]["split_of"] == rows[EFFECT]["split_of"] == orig["id"]
    assert rows[COMPOUND]["split_at"] is not None and rows[CAUSE]["status"] == "queued"
    assert rows[CAUSE]["pool"] == orig["pool"] and rows[CAUSE]["potential_score"] is not None   # 넣은 뒤 판정
    conn = radar_db.open_read(rdb)
    try:
        picked = {r["pain"] for r in promotion.select_batch(conn, 10, min_potential=1)}
    finally:
        conn.close()
    assert COMPOUND not in picked and {CAUSE, EFFECT} <= picked    # 나눈 원 항목은 승격하지 않는다
    again = promotion.split_queue(llm=merge_llm, embedder=_emb(), radar_path=rdb)
    assert again["split"] == [] and again["added"] == []          # 두 번 나누지 않는다


def test_split_queue_part_same_as_other_item_is_skipped(tmp_db, rdb, merge_llm):
    emb = DictEmbedder({COMPOUND: _vec((0, 1.0)), CAUSE: _vec((1, 1.0)), EFFECT: _vec((3, 1.0)),
                        PLAIN: _vec((3, 1.0))})                   # 결과 쪽 = 이미 있는 PLAIN과 같은 벡터
    _put_map(tmp_db, "m", [COMPOUND, PLAIN])
    promotion.enqueue_map("m", embedder=emb, db_path=tmp_db, llm=None)
    res = promotion.split_queue(llm=merge_llm, embedder=emb, radar_path=rdb)
    assert [a["pain"] for a in res["added"]] == [CAUSE]
    assert res["same"][0]["pain"] == EFFECT and res["same"][0]["same_as_pain"] == PLAIN


def test_parallel_complaints_are_not_split(tmp_db, rdb):
    """'-고'로 늘어놓은 두 불만은 LLM이 나눠도 원인을 잇는 말이 없으니 나누지 않는다."""
    from painpointer.llm import LLM

    class Splitter(FakeClient):
        pass
    fc = Splitter()
    orig = fc.messages.create

    def create(**req):
        if "splits" in req["output_config"]["format"]["schema"]["properties"]:
            fc.calls.append(req)
            from conftest import _Resp
            return _Resp(json.dumps({"splits": [{"id": "s0", "split": True, "cause": "상담원이 전화를 안 받는다",
                                                 "effect": "상담원이 메일에도 답하지 않는다", "inj": False}]},
                                    ensure_ascii=False), req["model"])
        return orig(**req)
    fc.messages.create = create
    llm = LLM(tmp_db, client=fc, sleep=lambda *_: None)
    assert promotion.split_compound_pains(llm, ["상담원이 전화를 안 받고 메일에도 답하지 않는다"]) == [None]
