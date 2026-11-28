"""좁은 기준 프롬프트의 새 표본 검증: 표본 고정 → 두 모델 판정 저장 → 사람 채점지(판정 가림).

python scripts/narrow_eval.py [개발 중 본 출력 파일 ...]  → data/rejudge/narrow_pred.json, narrow_sample.csv
앞선 사람 표본(human_sample_key.json)과 인자로 준 파일에 제목이 나온 글은 빼서, 프롬프트를 만들며 본 글이 섞이지 않게 한다.
채점 비교는 narrow_score.py.
"""
import csv, json, random, re, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from dccrawler.storage import Store
from painpointer import config, db
from painpointer.classify import build_user
from painpointer.embed import Embedder
from painpointer.llm import LLM, load_prompt
from painpointer.radar import radar_db
from painpointer.search import load_posts_by_keys, semantic_search
from painpointer.textnorm import prompt_hash, verify_quote
D = config.ROOT / "data" / "rejudge"
rng = random.Random(1124)
seen_titles = sys.argv[1:]                       # 개발 중 눈으로 본 출력 파일들(제목 대조)
old = [json.loads(x) for x in (D / "results.jsonl").read_text(encoding="utf-8").splitlines()]
seen = {k for _, _, k in json.loads((D / "human_sample_key.json").read_text(encoding="utf-8"))}
blob = re.sub(r"\s", "", "".join(Path(f).read_text(encoding="utf-8", errors="ignore") for f in seen_titles))
store = Store(config.DB_PATH)
def ok(p):
    t = re.sub(r"\s", "", (p.title or ""))[:25]
    return p.key not in seen and not (len(t) >= 4 and t in blob)
c = db.open_read(config.DB_PATH); rc = radar_db.open_read()
pains = {r["qid"]: r["pain"] for r in old}
pool = []                                        # (qid, pain, key, stratum, stratum_size)
runs = {r["queue_id"]: r["report_id"] for r in rc.execute("SELECT queue_id, report_id FROM promotion_runs")}
for qid, pain in pains.items():
    hits = [r[0] for r in c.execute("SELECT post_key FROM report_hits WHERE report_id=?", (runs[qid],))]
    rel = {r["post_key"] for r in old if r["qid"] == qid and r["old"]}
    for s, ks, n in (("rel", sorted(rel), 5), ("irr", sorted(set(hits) - rel), 2)):
        cand = [p.key for p in load_posts_by_keys(store, ks) if ok(p)]
        pool += [(qid, pain, k, s, len(ks)) for k in rng.sample(sorted(cand), min(n, len(cand)))]
emb = Embedder()
for qid in (4, 18):                              # 이번 개발에 쓰지 않은 불편
    pain = rc.execute("SELECT pain FROM promotion_queue WHERE id=?", (qid,)).fetchone()[0]
    ks = semantic_search(c, emb.encode([pain])[0], emb, cap=30)["keys"]
    cand = [p.key for p in load_posts_by_keys(store, ks) if ok(p)]
    pool += [(qid, pain, k, "new", len(ks)) for k in rng.sample(sorted(cand), min(6, len(cand)))]
rng.shuffle(pool)
posts = {p.key: p for p in load_posts_by_keys(store, sorted({x[2] for x in pool}))}
system = load_prompt("classify_narrow"); ph = prompt_hash(system)
SCHEMA = {"type": "object", "properties": {"judgments": {"type": "array", "items": {"type": "object", "properties": {
    "id": {"type": "string"}, "evidence": {"type": "string"},
    "label": {"type": "string", "enum": ["same", "other", "none", "unclear"]}},
    "required": ["id", "evidence", "label"], "additionalProperties": False}}},
    "required": ["judgments"], "additionalProperties": False}
llm = LLM(config.DB_PATH, scope="report")
target = "예비창업자"
pred = {i: {"n": i, "qid": x[0], "pain": x[1], "post_key": x[2], "stratum": x[3], "size": x[4], "ph": ph}
        for i, x in enumerate(pool, 1)}
for model in ("claude-haiku-4-5", "claude-sonnet-5-5"):
    for qid in sorted({x[0] for x in pool}):
        ids = [i for i, x in enumerate(pool, 1) if x[0] == qid]
        for b in range(0, len(ids), 5):
            ch = ids[b:b + 5]; ps = [posts[pool[i - 1][2]] for i in ch]
            raw = llm.call("classify", model, system, build_user(pool[ch[0] - 1][1], target, ps), schema=SCHEMA,
                           prompt_hash=ph, max_tokens=2000, required=("judgments",))
            got = {str(x["id"]): x for x in raw["judgments"]}
            for j, (i, p) in enumerate(zip(ch, ps), 1):
                x = got.get(str(j)) or {"label": "missing", "evidence": ""}
                pred[i][model] = {**x, "same": x["label"] == "same" and verify_quote(x["evidence"], p.index_text())}
# 기존 haiku 판정(새 불편 2개에는 없음)
for r in pred.values():
    r["old"] = None if r["stratum"] == "new" else r["stratum"] == "rel"
(D / "narrow_pred.json").write_text(json.dumps(list(pred.values()), ensure_ascii=False, indent=0), encoding="utf-8")
with (D / "narrow_sample.csv").open("w", newline="", encoding="utf-8-sig") as f:
    w = csv.writer(f); w.writerow(["번호", "불편", "글", "이 불편을 직접 말하나(o/x/?)"])
    for i, x in enumerate(pool, 1):
        w.writerow([i, x[1], posts[x[2]].index_text()[:700], ""])
import collections
print(len(pool), collections.Counter(x[3] for x in pool), collections.Counter(x[1] for x in pool))
for m in ("claude-haiku-4-5", "claude-sonnet-5-5"):
    print(m, collections.Counter((r["stratum"], r[m]["same"]) for r in pred.values()),
          "missing", sum(r[m]["label"] == "missing" for r in pred.values()))
