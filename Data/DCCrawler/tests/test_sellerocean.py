"""셀러오션 어댑터: 허락 전에는 요청을 보내지 않고, 목록·본문 파싱은 합성 HTML로 확인(실제 HTML 픽스처는 허락 뒤)."""
import pytest

from dccrawler.sources import NEEDS_CONSENT, get_source
from dccrawler.sources.sellerocean import CONSENT_ENV, ConsentRequiredError, parse_body, parse_list

LIST = """<html><body><table>
<tr><td>공지</td><td><a href="bbs_view.php?tb=board_notice&num=1">다른 게시판 공지</a></td></tr>
<tr><td>120</td><td class="subject"><a href="bbs_view.php?tb=board_qna&num=120&page=1">반품 택배비 누가 내나요</a></td>
    <td class="name">판매왕</td><td>2026-11-27</td></tr>
<tr><td>119</td><td><a href="/bbs_view.php?tb=board_qna&num=119">정산이 계속 늦어요</a> <a href="bbs_view.php?tb=board_qna&num=119#c">[3]</a></td>
    <td class="name">초보셀러</td><td>14:02</td></tr>
<tr><td><a href="bbs_list.php?tb=board_qna&page=2">2</a></td></tr>
</table></body></html>"""


class Boom:
    def get(self, *a, **k):
        raise AssertionError("허락 전에 요청을 보냈다")


def test_registered_and_needs_consent():
    assert "sellerocean" in NEEDS_CONSENT and get_source("sellerocean").name == "sellerocean"


def test_crawl_refuses_without_consent_and_sends_nothing(monkeypatch):
    monkeypatch.delenv(CONSENT_ENV, raising=False)
    s = get_source("sellerocean")
    s.client = Boom()
    with pytest.raises(ConsentRequiredError):
        s.crawl("board_qna", 1, 1)


def test_parse_list_keeps_same_board_posts_only():
    ps = parse_list(LIST, "board_qna")
    assert [(p.post_id, p.title) for p in ps] == [("120", "반품 택배비 누가 내나요"), ("119", "정산이 계속 늦어요")]
    assert ps[0].author == "판매왕" and ps[0].author_id_kind == "strong" and ps[0].created_at == "2026-11-27"
    assert ps[1].created_at == "14:02" and ps[1].url == "https://www.sellerocean.com/bbs_view.php?tb=board_qna&num=119"


def test_parse_body_picks_largest_known_block():
    html = '<div class="content">메뉴</div><div class="view_content">오픈마켓 정산이 2주째 안 들어옵니다.<br>어디에 문의하나요?</div>'
    assert parse_body(html) == "오픈마켓 정산이 2주째 안 들어옵니다.\n어디에 문의하나요?"
