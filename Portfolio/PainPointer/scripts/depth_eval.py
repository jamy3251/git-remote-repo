"""승격 리포트의 관련 글마다 '깊이'(손해·우회·해결책 찾기·돈 냄·바람만)를 판정해 본다. DB judgments는 바꾸지 않는다.

python scripts/depth_eval.py 10 21 [--model ...]  → data/rejudge/depth_eval.jsonl (이어 돌리기 가능)
왜(2026-11-29): Paul Graham "How to Get Startup Ideas" — 많은 사람이 조금 원하는 것보다 적은 사람이 아주 원하는 것,
말("쓸 것 같다")보다 행동(우회·돈 냄)이 근거다. 지금 관문은 관련 글 수·개월만 센다.
"""
import argparse, collections, json, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from dccrawler.storage import Store
from painpointer import config, db
from painpointer.classify import build_user
from painpointer.llm import LLM, LLMError, DailyLimitExceeded, load_prompt
from painpointer.radar import radar_db
from painpointer.radar.review import relevant_keys, vote_hash
from painpointer.search import load_posts_by_keys
from painpointer.textnorm import prompt_hash, verify_quote

LABELS = ("cost", "workaround", "seeking", "paid", "hypothetical")
SCHEMA = {"type": "object", "properties": {"posts": {"type": "array", "items": {
    "type": "object", "properties": {"id": {"type": "string"}, **{k: {"type": "boolean"} for k in LABELS},
                                     "evidence": {"type": "string"}},
    "required": ["id", *LABELS, "evidence"], "additionalProperties": False}}},
    "required": ["posts"], "additionalProperties": False}
ap = argparse.ArgumentParser()
ap.add_argument("qids", type=int, nargs="+")
ap.add_argument("--model", default=config.MODEL_CLASSIFY)
ap.add_argument("--batch", type=int, default=10)
a = ap.parse_args()
out = config.ROOT / "data" / "rejudge" / "depth_eval.jsonl"
system = load_prompt("depth"); ph = prompt_hash(system)
done = set()
if out.exists():
    for line in out.read_text(encoding="utf-8").splitlines():
        r = json.loads(line)
        if r["ph"] == ph and r["model"] == a.model:
            done.add((r["qid"], r["post_key"]))
rc, c = radar_db.open_read(), db.open_read(config.DB_PATH)
nph = prompt_hash(load_prompt("classify_narrow"))
tasks, info = [], {}
for qid in a.qids:
    q = rc.execute("SELECT p.pain, r.report_id FROM promotion_runs r JOIN promotion_queue p ON p.id=r.queue_id"
                   " WHERE r.queue_id=? AND r.kind='promote' ORDER BY r.id DESC LIMIT 1", (qid,)).fetchone()
    rep, keys = relevant_keys(c, q["report_id"])
    v = [{k for (k,) in c.execute("SELECT post_key FROM judgments WHERE pain_hash=? AND prompt_hash=? AND relevant=1",
                                 (rep["query_hash"], vote_hash(nph, n)))} for n in (1, 2)]
    info[qid] = {"pain": q["pain"], "target": json.loads(rep["query_json"]).get("target") or "",
                 "stable": v[0] & v[1] & set(keys), "keys": keys}
    todo = [k for k in keys if (qid, k) not in done]
    for i in range(0, len(todo), a.batch):
        tasks.append((qid, todo[i:i + a.batch]))
store = Store(config.DB_PATH, readonly=True)
posts = {p.key: p for p in load_posts_by_keys(store, sorted({k for _, ks in tasks for k in ks}))}
llm = LLM(config.DB_PATH, scope="report")
print("호출", len(tasks), flush=True)


def one(t):
    qid, ks = t
    ps = [posts[k] for k in ks if k in posts]
    raw = llm.call("depth", a.model, system, build_user(info[qid]["pain"], info[qid]["target"], ps), schema=SCHEMA,
                   prompt_hash=ph, max_tokens=120 * len(ps) + 200, required=("posts",))
    got = {str(x.get("id")): x for x in raw.get("posts") or []}
    rows = []
    for i, p in enumerate(ps, 1):
        x = got.get(str(i))
        if not x:
            continue
        ev = str(x.get("evidence") or "")
        rows.append({"qid": qid, "post_key": p.key, **{k: bool(x.get(k)) for k in LABELS}, "evidence": ev,
                     "evidence_ok": bool(ev) and bool(verify_quote(ev, p.index_text())), "ph": ph, "model": a.model})
    return rows


with ThreadPoolExecutor(4) as ex, out.open("a", encoding="utf-8") as f:
    for fu in [ex.submit(one, t) for t in tasks]:
        try:
            for r in fu.result():
                f.write(json.dumps(r, ensure_ascii=False) + "\n")
        except (LLMError, DailyLimitExceeded) as e:
            print(type(e).__name__, str(e)[:160], flush=True)
rows = [json.loads(l) for l in out.read_text(encoding="utf-8").splitlines()]
rows = [r for r in rows if r["ph"] == ph and r["model"] == a.model]
for qid in a.qids:
    rs = [r for r in rows if r["qid"] == qid]
    behave = [r for r in rs if r["evidence_ok"] and (r["cost"] or r["workaround"] or r["seeking"] or r["paid"])]
    st = [r for r in behave if r["post_key"] in info[qid]["stable"]]
    cnt = collections.Counter(k for r in rs if r["evidence_ok"] for k in LABELS if r[k])
    print(f"#{qid} 판정 {len(rs)}/{len(info[qid]['keys'])} · 행동·손해 흔적 {len(behave)}건(좁은 기준 안정 {len(st)}) · "
          + " ".join(f"{k} {cnt[k]}" for k in LABELS) + f" — {info[qid]['pain']}")
