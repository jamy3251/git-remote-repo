"""엄격 재판정(rejudge_strict.py) 결과 요약 + 사람이 볼 표본지(정답 가림)를 만든다.

python scripts/rejudge_report.py  → data/rejudge/human_sample.csv, human_sample_key.json
불편별 관련 수 변화·월·작성자·게이트 통과 여부를 출력한다. 발표군·서류군 큐 id(G)는 2026-11-24 큐 기준이다.
"""
import collections, csv, itertools, json, random, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from dccrawler.storage import Store
from painpointer import config
from painpointer.search import load_posts_by_keys
d = config.ROOT / "data" / "rejudge"
rows = [json.loads(x) for x in (d / "results.jsonl").read_text(encoding="utf-8").splitlines()]
rows = list({(r["qid"], r["post_key"]): r for r in rows}.values())
posts = {p.key: p for p in load_posts_by_keys(Store(config.DB_PATH), sorted({r["post_key"] for r in rows}))}
R = {}
for r in rows:
    r["strict"] = r["label"] == "same" and r["evidence_ok"]
for pain in dict.fromkeys(r["pain"] for r in rows):
    P = [r for r in rows if r["pain"] == pain and r["old"]]
    N = [r for r in rows if r["pain"] == pain and not r["old"]]
    S = [r for r in P if r["strict"]]
    R[pain] = {r["post_key"] for r in S}
    mon = collections.Counter((r["day"] or "")[:7] for r in S)
    au = {(posts[k].author_id_kind, posts[k].author_id) for k in R[pain] if posts[k].author_id}
    print(pain, "| 관련", len(P), "→", len(S), dict(collections.Counter(r["label"] for r in P)), "월", dict(sorted(mon.items())),
          "작성자/대역", len(au), "통과" if len(S) >= config.MIN_RELEVANT and len(mon) >= config.MIN_MONTHS else "미달",
          "| 무관표본 중 same", sum(r["strict"] for r in N), "/", len(N))
print("고유", len(set().union(*R.values())), "합", sum(map(len, R.values())), "인용불일치 same",
      sum(r["label"] == "same" and not r["evidence_ok"] for r in rows))
for x, y in itertools.combinations(R, 2):
    if R[x] & R[y]: print(" 겹침", x[:14], "|", y[:14], len(R[x] & R[y]))
G = {"발표군(26,21,1,12,15)": [26, 21, 1, 12, 15], "서류군(22,5)": [22, 5]}
for g, ids in G.items():
    ks = {r["post_key"] for r in rows if r["qid"] in ids and r["old"] and r["strict"]}
    print(g, len(ks), dict(sorted(collections.Counter((posts[k].created_at or "")[:7] for k in ks).items())))
rng = random.Random(7); pick = []
for q in dict.fromkeys(r["qid"] for r in rows):
    rs = [r for r in rows if r["qid"] == q]
    for cond, n in ((lambda r: r["old"] and r["strict"], 3), (lambda r: r["old"] and not r["strict"], 3), (lambda r: not r["old"], 1)):
        c = [r for r in rs if cond(r)]; pick += rng.sample(c, min(n, len(c)))
rng.shuffle(pick)
with (d / "human_sample.csv").open("w", newline="", encoding="utf-8-sig") as f:
    w = csv.writer(f); w.writerow(["번호", "불편", "글", "같은 불편인가(o/x/?)"])
    for i, r in enumerate(pick, 1):
        w.writerow([i, r["pain"], posts[r["post_key"]].index_text()[:700], ""])
(d / "human_sample_key.json").write_text(json.dumps([[i, r["qid"], r["post_key"]] for i, r in enumerate(pick, 1)]), encoding="utf-8")
print("표본", len(pick))
