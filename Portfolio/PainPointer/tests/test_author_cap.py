"""관문의 관련 수는 한 글쓴이당 AUTHOR_CAP건까지만 센다(2026-11-29, 목소리 큰 한 사람이 숫자를 채우지 않게)."""
from dccrawler.models import Post

from painpointer import config
from painpointer.aggregate import author_key, capped_count
from painpointer.radar.review import ReviewResult


def _p(i, kind, aid):
    return Post(source="dcinside", board="b", post_id=str(i), title="t", body="b", author="ㅇㅇ", author_id=aid,
                author_id_kind=kind, created_at="2026-10-01", url="")


def test_capped_count_limits_one_author_and_keeps_anonymous_separate():
    posts = [_p(i, "weak", "1.2") for i in range(10)] + [_p(100 + i, "none", None) for i in range(4)] \
        + [_p(200, "strong", "abc"), _p(201, "strong", "abc")]
    n, top = capped_count(posts, cap=3)
    assert n == 3 + 4 + 2 and top == 10                     # IP 대역 10건 → 3, 식별 안 되는 글은 한 건씩
    assert author_key(posts[10]) != author_key(posts[11])   # 'ㅇㅇ'(닉네임)으로 묶지 않는다


def test_review_gate_uses_capped_count(monkeypatch):
    monkeypatch.setattr(config, "MIN_RELEVANT", 30)
    r = ReviewResult(report_id="r", n_before=60, n_stable=40, months=["2026-08", "2026-09", "2026-10"],
                     n_stable_capped=25)
    assert not r.passed and "한 글쓴이당" in r.note()
    r.n_stable_capped = 31
    assert r.passed
