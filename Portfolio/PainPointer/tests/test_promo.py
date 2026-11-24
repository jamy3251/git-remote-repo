"""홍보 글 거르기: 양식이 뚜렷한 글만 빼고, 공모전에 대한 불만은 남긴다."""
import pytest
from dccrawler.models import Post
from dccrawler.storage import Store

from painpointer import db
from painpointer.embed import HashEmbedder
from painpointer.llm import LLM
from painpointer.pipeline import GenerateRequest, generate_report
from painpointer.promo import is_promo
from painpointer.radar.promotion import current_hit_keys

from conftest import TODAY, golden_posts

FORM = "◎ 공모주제 배달 문화\n◎ 참가자격 누구나\n◎ 접수기간 9월 1일부터 30일까지\n◎ 시상 대상 100만원\n◎ 문의 운영 사무국 배달 공모전 담당자"


@pytest.mark.parametrize("title,body", [
    ("[추천공모전] 가나다 영상 공모전(~9/30)", "가나다 영상 공모전에 많은 참여 바랍니다. " * 4),
    ("【추천 공모전】 가나다 콘테스트", "가나다 콘테스트 참가자를 모집합니다. 관심 부탁드립니다. " * 3),
    ("교육 과정 안내", "https://www.allforyoung.com/posts/12345 실무 교육 과정을 안내드립니다. " * 2),
    ("2026 가나다 아이디어 공모전", FORM),
])
def test_promo_is_filtered(title, body):
    assert is_promo(title, body)


@pytest.mark.parametrize("title,body", [
    ("공모전 결과 발표가 왜 이렇게 늦냐", "접수기간 끝난 지 두 달인데 문의해도 답이 없다. 시상 일정도 안 알려 준다. " * 3),
    ("공모전 버스 이거 사기인가요?", "참가자격도 없고 상금도 준다는데 개인정보를 요구합니다. " * 3),
    ("[추천공모전] 이거 왜 올림", "도배 그만"),                          # 머리말만 있는 짧은 글
    ("지원사업 모집 공고", "신청 자격이랑 접수 기간, 혜택, 문의처가 공고마다 달라서 힘들었다. " * 3),   # 문장 속 단어
    ("2026 가나다 아이디어 공모전", FORM + "\n이거 왜 이래 주최측 답이 없다"),                    # 양식 인용 + 따짐
    ("글", ""), (None, None),
])
def test_complaints_and_unclear_posts_stay(title, body):
    assert not is_promo(title, body)


def _promo_posts(n):
    return [Post(source="dcinside", board="g1", post_id=str(9000 + i), title=f"[추천공모전] {i}번째 배달 공모전",
                 url=f"https://gall.dcinside.com/x?no={9000 + i}", author="홍보", author_id=f"p{i}", author_id_kind="strong",
                 body=f"{FORM}\n배달 늦음 {i}", created_at="2026-08-01 10:00:00", crawled_at="2026-09-20T00:00:00+00:00")
            for i in range(n)]


def test_report_excludes_promo_before_judging(golden_db, fake_client):
    st = Store(golden_db)
    st.upsert_posts(_promo_posts(4))
    st.close()
    terms = ["배달"]
    llm = LLM(golden_db, client=fake_client, sleep=lambda *_: None)
    report, html = generate_report(GenerateRequest(pain="배달이 늦게 온다", target="20대 자취생", terms=terms,
                                                   generated_terms=[]),
                                   db_path=golden_db, llm=llm, embedder=HashEmbedder(), today=TODAY)
    n_hit = sum("배달" in p.body for p in golden_posts())
    m = report.metrics
    assert m.n_promo == 4 and m.n_hit_total == n_hit == m.n_judged
    assert "홍보 글 4건 제외" in html
    conn = db.open_read(golden_db)
    try:
        q = "SELECT COUNT(*) FROM {} WHERE post_key LIKE 'dcinside:g1:900%'"
        assert conn.execute(q.format("judgments")).fetchone()[0] == 0
        assert conn.execute(q.format("report_hits")).fetchone()[0] == 4       # 재검증 기준 키에는 남는다
    finally:
        conn.close()
    store = Store(golden_db, readonly=True)
    try:
        keys = current_hit_keys(store, store.conn, pain="배달이 늦게 온다", terms=terms, sources=None,
                                since_day="2025-01-01", embedder=None)
    finally:
        store.close()
    assert keys and not any(k.startswith("dcinside:g1:900") for k in keys)
