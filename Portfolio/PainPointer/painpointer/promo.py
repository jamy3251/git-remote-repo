"""홍보 글 거르기: 판정(LLM) 전에 공모전·모집 홍보 양식 글을 규칙으로 뺀다.

정밀도 우선이다. 불만 글을 빼면 근거가 사라지므로 양식이 뚜렷한 글만 거르고, 애매하면 남겨 판정에 맡긴다.
공모전·지원사업이라는 단어만으로는 거르지 않는다(그것에 대한 불만이 이 도구의 재료다).
"""
from __future__ import annotations

import re

MIN_BODY = 60        # 머리말만 있는 짧은 글("[추천공모전] 이거 왜 이래")은 남긴다
MIN_FIELDS = 3       # 양식 항목 수

_HEAD = re.compile(r"^\s*[\[【]\s*추천\s*(?:공모전|대외활동|교육|인턴십?|채용|서포터즈)\s*[\]】]")
_AGGREGATOR = re.compile(r"https?://(?:www\.)?allforyoung\.com/posts/\d+")
_TITLE = re.compile(r"공모전|공모\b|경진대회|경연대회|콘테스트|챌린지|어워드|페스티벌|오디션|서포터즈|기자단|모집|참가자|참여자|교육생|수강생"
                    r"|설명회|양성과정|아카데미|이벤트")
# 항목 머리: 줄 앞이나 글머리 기호 뒤에 오는 양식 항목만 센다(본문 중간에 나온 단어는 세지 않는다)
_LEAD = r"(?:^|[\n\r]|[◎■□●○◆◇▶▷★☆※•·⌈【\[🌑📢✨👥]|&#x1f311;|\?\?)\s*"
_FIELDS = [re.compile(_LEAD + x) for x in (
    r"(?:참가|지원|응모|신청|제안|출품|참여)\s*(?:자격|대상)",
    r"(?:공모|모집|활동|행사)\s*(?:명|전명|주제|분야|대상|개요|내용|요강|목적)",
    r"(?:접수|모집|공모|신청|응모|이벤트|교육|활동|참가)\s*(?:기간|일정|방법)",
    r"(?:시상|상금|혜택|활동\s*혜택)",
    r"(?:주최|주관|문의)",
)]
# 글쓴이가 따지거나 한탄하는 흔적이 있으면 거르지 않는다
_VOICE = re.compile(r"ㅅㅂ|시발|씨발|ㅈㄴ|존나|ㅠㅠ|ㅜㅜ|ㅋㅋ|짜증|답답|황당|어이없|빡치|왜\s*이래|뭐냐|하냐|않냐|없냐")


def is_promo(title: str | None, body: str | None) -> bool:
    t, b = title or "", body or ""
    if len(b.strip()) < MIN_BODY or _VOICE.search(t + "\n" + b):
        return False
    if _HEAD.search(t) or _AGGREGATOR.search(b):
        return True
    return bool(_TITLE.search(t)) and sum(bool(f.search(b)) for f in _FIELDS) >= MIN_FIELDS


def split_promo(posts: list) -> tuple[list, list]:
    """(남길 글, 홍보로 뺀 글)."""
    keep, promo = [], []
    for p in posts:
        (promo if is_promo(p.title, p.body) else keep).append(p)
    return keep, promo
