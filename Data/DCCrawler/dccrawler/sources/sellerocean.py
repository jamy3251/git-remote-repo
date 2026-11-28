"""셀러오션(sellerocean.com, 온라인 판매자 커뮤니티) 어댑터 — 운영자 허락을 받기 전에는 돌지 않는다.

board = 게시판 tb 값. 예: board_qna(질문), board_generation_story(자유), qnadelivery(배송 질문).
목록: https://www.sellerocean.com/bbs_list.php?tb=<board>&page=<n>, 글: bbs_view.php?tb=<board>&...

허락(2026-11-29): robots.txt는 목록·글을 막지 않지만 이용약관에 사전 승낙 없이 정보를 복제·이용하지 못한다는 조항이
있어, 운영자 회신을 받기 전에는 수집하지 않기로 했다. 회신을 받으면 환경 변수 DCC_SELLEROCEAN_CONSENT에
허락받은 날(예: 2026-12-03)을 넣는다. 없으면 crawl()이 ConsentRequiredError를 던진다(요청을 하나도 보내지 않음).

셀렉터: 실제 페이지를 아직 받지 않아 목록은 'bbs_view.php 링크 + 같은 tb' 기준으로, 본문은 흔한 게시판 틀 이름
후보 중 글자가 가장 많은 것으로 찾는다. 허락 뒤 실제 HTML로 시험 픽스처를 만들어 셀렉터를 고정한다.
"""
from __future__ import annotations

import os
import re
from urllib.parse import parse_qs, urljoin, urlparse

from bs4 import BeautifulSoup

from ..models import Post
from .base import BaseSource, EmptyResponseError, ParserDriftError, make_client, now_iso

HOST = "https://www.sellerocean.com"
CONSENT_ENV = "DCC_SELLEROCEAN_CONSENT"
_ID_KEYS = ("num", "idx", "no", "uid", "wr_id", "id")
_DATE_RE = re.compile(r"\d{4}[-./]\d{1,2}[-./]\d{1,2}(?:\s+\d{1,2}:\d{2})?|\b\d{2}[-./]\d{2}[-./]\d{2}\b|\b\d{1,2}:\d{2}\b")
_BODY_SELECTORS = (".view_content", ".bbs_view_content", "#bbs_content", ".board_view .content", ".view_cont",
                   "#view_content", ".content_view", "td.content", "div.content")
_AUTHOR_SELECTORS = (".name", ".writer", ".nick", ".author", "td.name", "span.member")


class ConsentRequiredError(RuntimeError):
    """운영자 허락 전 수집 시도."""


def _post_id(href: str, board: str) -> str | None:
    u = urlparse(href)
    if "bbs_view" not in u.path:
        return None
    q = parse_qs(u.query)
    if q.get("tb", [board])[0] != board:
        return None
    for k in _ID_KEYS:
        v = q.get(k, [""])[0]
        if v.isdigit():
            return v
    return None


def _row_of(a):
    for p in a.parents:
        if p.name in ("tr", "li"):
            return p
    return a.parent


def parse_list(html: str, board: str) -> list[Post]:
    soup = BeautifulSoup(html, "lxml")
    out, seen = [], set()
    for a in soup.select("a[href]"):
        pid = _post_id(a["href"], board)
        title = a.get_text(" ", strip=True)
        if not pid or pid in seen or not title:
            continue
        seen.add(pid)
        row = _row_of(a)
        author = ""
        for sel in _AUTHOR_SELECTORS:
            el = row.select_one(sel) if row else None
            if el and el.get_text(strip=True):
                author = el.get_text(strip=True)
                break
        rest = row.get_text(" ", strip=True).replace(title, " ") if row else ""
        m = _DATE_RE.search(rest)
        out.append(Post(source=SelleroceanSource.name, board=board, post_id=pid, title=title,
                        url=urljoin(HOST + "/", a["href"]), author=author,
                        author_id=author or None, author_id_kind="strong" if author else "none",
                        created_at=m.group(0) if m else "", crawled_at=now_iso()))
    return out


def parse_body(html: str) -> str:
    soup = BeautifulSoup(html, "lxml")
    best = ""
    for sel in _BODY_SELECTORS:
        for el in soup.select(sel):
            t = el.get_text("\n", strip=True)
            if len(t) > len(best):
                best = t
    return best


class SelleroceanSource(BaseSource):
    name = "sellerocean"
    needs_board = True
    author_id_kind = "strong"      # 회원제 게시판(닉네임)

    def __init__(self) -> None:
        self.client = None

    def crawl(self, board, start_page, end_page, *, fetch_body=False, delay=1.0, progress=None):
        if not os.getenv(CONSENT_ENV, "").strip():
            raise ConsentRequiredError(
                f"셀러오션은 운영자 허락 전에는 수집하지 않습니다(약관 사전 승낙 조항). 허락을 받으면 {CONSENT_ENV}=허락받은 날")
        board = board or "board_qna"
        self.client = self.client or make_client(headers={"Referer": HOST + "/"})
        posts: list[Post] = []
        for page in range(start_page, end_page + 1):
            url = f"{HOST}/bbs_list.php?tb={board}&page={page}"
            r = self.client.get(url)
            if r.status_code == 200 and not r.content:
                raise EmptyResponseError(self.name, board, url)
            rows = parse_list(r.text, board)
            if r.status_code == 200 and not rows and len(r.text) > 2000:
                raise ParserDriftError(self.name, board, url, len(r.text))
            new = [p for p in rows if p.post_id not in {x.post_id for x in posts}]
            posts += new
            if progress:
                progress(f"[셀러오션/{board}] {page}p 수집 {len(new)}건 (누적 {len(posts)})")
            self._sleep(delay)
        if fetch_body:
            for i, p in enumerate(posts):
                try:
                    p.body = parse_body(self.client.get(p.url).text)
                except Exception:
                    pass
                if progress and i % 10 == 0:
                    progress(f"본문 수집 {i + 1}/{len(posts)}")
                self._sleep(delay)
        return posts
