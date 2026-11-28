"""승격 큐 같은 페인 합치기(2026-11-28): cosine ≥ 0.75는 같은 페인, 0.55~0.75는 LLM 한 번에 같음·상위·다름,
llm 없으면 0.75 규칙만. 분야 배정 1·2위 차가 작으면 분야 미정."""
import json

import numpy as np
import pytest

from painpointer import config, db
from painpointer.llm import LLM
from painpointer.radar import promotion, radar_db
from painpointer.radar.fields import assign_field

DIM = 16
MODEL_NAME = "vec-test"


def _vec(*pairs) -> np.ndarray:
    """(축, 값) 쌍으로 만든 단위 벡터. 같은 축 0을 공유하면 cosine = 축 0 값끼리의 곱."""
    v = np.zeros(DIM, dtype=np.float32)
    for ax, x in pairs:
        v[ax] = x
    return v / np.linalg.norm(v)


def _mix(c: float, ax: int, base: int = 0) -> np.ndarray:
    """base 축과 cosine c인 단위 벡터(나머지는 ax 축)."""
    return _vec((base, c), (ax, float(np.sqrt(1 - c * c))))


class DictEmbedder:
    """문장마다 정해 둔 벡터를 돌려주는 가짜 임베더 — cosine 구간을 정확히 맞추려고."""
    model_name = MODEL_NAME

    def __init__(self, table: dict[str, np.ndarray]):
        self.table = table

    def encode(self, texts):
        return np.stack([self.table[t] for t in texts])


@pytest.fixture
def rdb():
    return radar_db.init_radar_db()


@pytest.fixture
def merge_llm(tmp_db, fake_client):
    return LLM(tmp_db, client=fake_client, sleep=lambda *_: None)


def _put_map(tmp_db, map_id: str, pains: list[str]):
    items = [{"pain": p, "n_posts": 5, "variants": [], "quotes": [], "boards": []} for p in pains]
    conn = db.open_write(tmp_db)
    with conn:
        conn.execute("INSERT INTO pain_maps(id, boards_json, target, since, map_json, html, created_at)"
                     " VALUES (?,'[]','', '2025-01-01', ?, '', '2026-11-28')",
                     (map_id, json.dumps({"id": map_id, "items": items}, ensure_ascii=False)))
    conn.close()


def _rows(rdb):
    conn = radar_db.open_read(rdb)
    try:
        return {r["pain"]: dict(r) for r in conn.execute("SELECT * FROM promotion_queue ORDER BY id")}
    finally:
        conn.close()


def _seed(tmp_db, emb, pains, llm=None):
    _put_map(tmp_db, "seed", pains)
    return promotion.enqueue_map("seed", embedder=emb, db_path=tmp_db, llm=llm)


def test_schema_v8_has_parent_columns(rdb):
    conn = radar_db.open_read(rdb)
    try:
        cols = {r[1] for r in conn.execute("PRAGMA table_info(promotion_queue)")}
    finally:
        conn.close()
    assert radar_db.SCHEMA_VERSION >= 8 and {"parent_id", "merge_reason"} <= cols


def test_high_similarity_is_same_without_llm(tmp_db, rdb):
    assert config.PROMOTION_SAME_SIM == 0.75
    emb = DictEmbedder({"결과 발표가 늦다": _vec((0, 1)), "심사 결과 발표가 다른 기관보다 늦다": _mix(0.8, 1)})
    _seed(tmp_db, emb, ["결과 발표가 늦다"])
    _put_map(tmp_db, "m", ["심사 결과 발표가 다른 기관보다 늦다"])
    res = promotion.enqueue_map("m", embedder=emb, db_path=tmp_db)
    assert not res.added and res.same[0]["similarity"] == pytest.approx(0.8, abs=1e-3)
    assert res.same[0]["llm_confirmed"] is False and res.merge is None
    assert len(_rows(rdb)) == 1


def test_mid_band_same_is_linked_not_dropped_and_one_llm_call(tmp_db, rdb, merge_llm, fake_client):
    """0.55~0.75 구간의 AI '같음'은 지우지 않고 상위로 잇는다(실측: AI 같음 판정이 틀리거나 실행마다 바뀜)."""
    emb = DictEmbedder({"결과 발표가 늦다": _vec((0, 1)), "결과 발표 날짜가 정해지지 않았다": _mix(0.7, 1)})
    _seed(tmp_db, emb, ["결과 발표가 늦다"])
    _put_map(tmp_db, "m", ["결과 발표 날짜가 정해지지 않았다"])
    res = promotion.enqueue_map("m", embedder=emb, db_path=tmp_db, llm=merge_llm)
    rows = _rows(rdb)
    assert len(res.added) == 1 and len(rows) == 2 and not res.same
    child = rows["결과 발표 날짜가 정해지지 않았다"]
    assert child["parent_id"] == rows["결과 발표가 늦다"]["id"] and child["merge_reason"].startswith("같은 불편(AI)")
    par = res.parents[0]
    assert par["similarity"] == pytest.approx(0.7, abs=1e-3) and par["reason"]
    assert fake_client.n_stage("merges") == 1 and res.merge["n_same"] == 1
    conn = db.open_read(tmp_db)
    try:
        scope = conn.execute("SELECT scope FROM llm_calls WHERE stage='radar_pain_merge'").fetchone()[0]
    finally:
        conn.close()
    assert scope == "radar"                                                  # 레이더 예산


def test_mid_band_different_is_added(tmp_db, rdb, merge_llm, fake_client):
    emb = DictEmbedder({"합격 통보 후 서류 기한이 짧다": _vec((0, 1)), "멘토 연락이 끊겼다": _mix(0.65, 1)})
    _seed(tmp_db, emb, ["합격 통보 후 서류 기한이 짧다"])
    _put_map(tmp_db, "m", ["멘토 연락이 끊겼다"])
    res = promotion.enqueue_map("m", embedder=emb, db_path=tmp_db, llm=merge_llm)
    assert [a["pain"] for a in res.added] == ["멘토 연락이 끊겼다"] and not res.same and not res.parents
    assert fake_client.n_stage("merges") == 1 and _rows(rdb)["멘토 연락이 끊겼다"]["parent_id"] is None


def test_parent_sets_parent_id_in_both_directions(tmp_db, rdb, merge_llm):
    broad, narrow = "멘토 연락이 없다", "멘토 연락이 두 달째 없어 사업계획을 못 고친다"
    other_broad, other_narrow = "서류가 많다", "서류 양식이 기관마다 달라 매번 새로 쓴다"
    emb = DictEmbedder({broad: _vec((0, 1)), narrow: _mix(0.6, 1),
                        other_narrow: _vec((2, 1)), other_broad: _mix(0.6, 3, base=2)})
    _seed(tmp_db, emb, [broad, other_narrow])
    _put_map(tmp_db, "m", [narrow, other_broad])
    res = promotion.enqueue_map("m", embedder=emb, db_path=tmp_db, llm=merge_llm)
    rows = _rows(rdb)
    # 새 묶음이 좁은 쪽 → 새 행의 상위 = 기존 넓은 항목
    assert rows[narrow]["parent_id"] == rows[broad]["id"] and rows[narrow]["merge_reason"]
    # 새 묶음이 넓은 쪽 → 기존 좁은 항목의 상위 = 새 행
    assert rows[other_narrow]["parent_id"] == rows[other_broad]["id"] and rows[other_broad]["parent_id"] is None
    assert len(res.added) == 2 and len(res.parents) == 2


def test_pairs_among_new_items_in_one_call(tmp_db, rdb, merge_llm, fake_client):
    a, b, c = "결과 발표가 늦다", "결과 발표 날짜가 정해지지 않았다", "심사 기준이 공개되지 않는다"
    emb = DictEmbedder({a: _vec((0, 1)), b: _mix(0.7, 1), c: _vec((5, 1)),
                        "심사 기준을 알 수 없다": _mix(0.6, 6, base=5)})
    _seed(tmp_db, emb, [c])
    _put_map(tmp_db, "m", [a, b, "심사 기준을 알 수 없다"])
    res = promotion.enqueue_map("m", embedder=emb, db_path=tmp_db, llm=merge_llm)
    rows = _rows(rdb)
    assert fake_client.n_stage("merges") == 1 and res.merge["n_asked"] == 2       # 새–새 1쌍 + 새–기존 1쌍
    assert rows[b]["parent_id"] == rows[a]["id"] and not res.same                  # 같은 지도 안 중복은 잇기만
    assert rows[c]["parent_id"] == rows["심사 기준을 알 수 없다"]["id"]            # 짧은 새 묶음이 넓은 쪽
    assert fake_client.n_stage("screens") == 1


def test_no_llm_keeps_only_high_rule(tmp_db, rdb, fake_client):
    emb = DictEmbedder({"결과 발표가 늦다": _vec((0, 1)), "결과 발표 날짜가 정해지지 않았다": _mix(0.7, 1)})
    _seed(tmp_db, emb, ["결과 발표가 늦다"])
    _put_map(tmp_db, "m", ["결과 발표 날짜가 정해지지 않았다"])
    res = promotion.enqueue_map("m", embedder=emb, db_path=tmp_db, llm=None)
    assert len(res.added) == 1 and not res.same and res.merge is None
    assert not fake_client.calls


def test_llm_failure_defaults_to_different(tmp_db, rdb):
    from conftest import FakeClient
    client = FakeClient(fail_predicate=lambda req, n: "merges" in req["output_config"]["format"]["schema"]["properties"])
    llm = LLM(tmp_db, client=client, sleep=lambda *_: None)
    emb = DictEmbedder({"결과 발표가 늦다": _vec((0, 1)), "결과 발표 날짜가 정해지지 않았다": _mix(0.7, 1)})
    _seed(tmp_db, emb, ["결과 발표가 늦다"])
    _put_map(tmp_db, "m", ["결과 발표 날짜가 정해지지 않았다"])
    res = promotion.enqueue_map("m", embedder=emb, db_path=tmp_db, llm=llm)
    assert len(res.added) == 1 and res.merge["n_failed"] == 1                     # 모르면 합치지 않는다


def test_confirm_same_pains_unclear_parent_is_different(merge_llm, fake_client, monkeypatch):
    out = promotion.confirm_same_pains(merge_llm, [("결과 발표가 늦다", "발표 날짜 미정"), ("멘토 없음", "서류 많음")])
    assert [o["verdict"] for o in out] == ["same", "different"] and all(o["judged"] for o in out)
    assert promotion.confirm_same_pains(merge_llm, []) == [] and fake_client.n_stage("merges") == 1


# ---- 분야 배정 1·2위 차 ----
def test_field_margin_near_tie_is_unassigned(rdb):
    conn = radar_db.open_write(rdb)
    with conn:
        for fid, cent in (("telecom", _vec((0, 1))), ("security", _vec((1, 1)))):
            conn.execute("INSERT INTO radar_fields(id, name, centroid, centroid_model, updated_at)"
                         " VALUES (?,?,?,?,'t')", (fid, fid, cent.tobytes(), MODEL_NAME))
    conn.close()
    conn = radar_db.open_read(rdb)
    try:
        tie = _vec((0, 0.526), (1, 0.500), (2, 0.69))                          # telecom 0.526 vs security 0.500 근처
        fid, score = assign_field(conn, tie, MODEL_NAME)
        assert fid is None and score >= config.FIELD_ASSIGN_MIN                 # 임계는 넘지만 동점이라 미정
        clear = _vec((0, 0.7), (1, 0.3), (2, 0.6))
        assert assign_field(conn, clear, MODEL_NAME)[0] == "telecom"
        assert assign_field(conn, tie, MODEL_NAME, margin=0.0)[0] == "telecom"  # 차 기준을 끄면 예전처럼 1위
    finally:
        conn.close()
