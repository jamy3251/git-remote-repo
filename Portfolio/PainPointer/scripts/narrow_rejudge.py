"""승격 리포트의 관련 판정을 좁은 기준(classify_narrow)으로 다시 판정한다. 기존 judgments·reports는 바꾸지 않는다.

python scripts/narrow_rejudge.py 16 10 [--neg 15]  → data/rejudge/narrow_rejudge.jsonl (이어 돌리기 가능)
관련 글 전부 + 무관 표본(놓침 확인)을 판정하고, 인젝션 표시 글은 따로 적는다.
"""
import argparse, json, random, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from dccrawler.storage import Store
from painpointer import config, db
from painpointer.classify import build_user
from painpointer.llm import LLM, LLMError, DailyLimitExceeded, load_prompt
from painpointer.radar import radar_db
from painpointer.search import load_posts_by_keys
from painpointer.textnorm import prompt_hash, verify_quote

SCHEMA = {"type": "object", "properties": {"judgments": {"type": "array", "items": {
    "type": "object", "properties": {"id": {"type": "string"}, "evidence": {"type": "string"},
        "label": {"type": "string", "enum": ["same", "other", "none", "unclear"]}},
    "required": ["id", "evidence", "label"], "additionalProperties": False}}},
    "required": ["judgments"], "additionalProperties": False}
ap = argparse.ArgumentParser()
ap.add_argument("qids", type=int, nargs="+")
ap.add_argument("--neg", type=int, default=15)
ap.add_argument("--batch", type=int, default=8)
ap.add_argument("--model", default="claude-sonnet-5-5")
a = ap.parse_args()
out = config.ROOT / "data" / "rejudge" / "narrow_rejudge.jsonl"
system = load_prompt("classify_narrow")
ph = prompt_hash(system)
done = set()
if out.exists():
    for line in out.read_text(encoding="utf-8").splitlines():
        r = json.loads(line)
        if r["ph"] == ph and r["model"] == a.model:
            done.add((r["qid"], r["post_key"]))
rc = radar_db.open_read()
c = db.open_read(config.DB_PATH)
rng = random.Random(20261128)
tasks, meta = [], {}
for qid in a.qids:
    run = rc.execute("SELECT r.report_id, p.pain FROM promotion_runs r JOIN promotion_queue p ON p.id=r.queue_id"
                     " WHERE r.queue_id=? AND r.kind='promote' ORDER BY r.id DESC LIMIT 1", (qid,)).fetchone()
    rep = c.execute("SELECT query_json, metrics_json FROM reports WHERE id=?", (run["report_id"],)).fetchone()
    q, m = json.loads(rep["query_json"]), json.loads(rep["metrics_json"])
    hits = {r[0] for r in c.execute("SELECT post_key FROM report_hits WHERE report_id=?", (run["report_id"],))}
    # 리포트의 판정 묶음 = 적중 글 안에 있고 관련 수가 리포트와 맞는 pain_hash(현재 기본 모델)
    cands = []
    for (h,) in c.execute("SELECT DISTINCT pain_hash FROM judgments WHERE model=?", (config.MODEL_CLASSIFY,)):
        js = c.execute("SELECT post_key, relevant, status, injection_flag FROM judgments WHERE pain_hash=? AND model=?",
                       (h, config.MODEL_CLASSIFY)).fetchall()
        js = [j for j in js if j["post_key"] in hits]
        if sum(j["relevant"] for j in js) == m["n_relevant"] and len(js) >= m["n_judged"] - m["n_failed"]:
            cands.append(js)
    assert len(cands) == 1, (qid, len(cands))
    js = cands[0]
    pos = sorted(j["post_key"] for j in js if j["relevant"])
    neg = sorted(j["post_key"] for j in js if not j["relevant"] and j["status"] == "ok")
    meta[qid] = {"pain": run["pain"], "report_id": run["report_id"], "n_relevant": len(pos), "n_neg_pool": len(neg),
                 "injection": sorted(j["post_key"] for j in js if j["injection_flag"]),
                 "failed": sorted(j["post_key"] for j in js if j["status"] != "ok")}
    pick = [(k, 1) for k in pos] + [(k, 0) for k in rng.sample(neg, min(a.neg, len(neg)))]
    rng.shuffle(pick)
    pick = [(k, o) for k, o in pick if (qid, k) not in done]
    for i in range(0, len(pick), a.batch):
        tasks.append((qid, run["pain"], q["target"], pick[i:i + a.batch]))
(out.parent / "narrow_rejudge_meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
store = Store(config.DB_PATH)
posts = {p.key: p for p in load_posts_by_keys(store, sorted({k for t in tasks for k, _ in t[3]}))}
print("글-불편 쌍", sum(len(t[3]) for t in tasks), "호출", len(tasks), flush=True)
llm = LLM(config.DB_PATH, scope="report")


def one(t):
    qid, pain, target, pick = t
    ps = [posts[k] for k, _ in pick]
    raw = llm.call("classify", a.model, system, build_user(pain, target, ps), schema=SCHEMA, prompt_hash=ph,
                   max_tokens=2500, required=("judgments",))
    got = {str(x["id"]): x for x in raw["judgments"]}
    rows = []
    for i, ((k, old), p) in enumerate(zip(pick, ps), 1):
        x = got.get(str(i))
        if not x:
            continue
        ok = bool(x["evidence"]) and bool(verify_quote(x["evidence"], p.index_text()))
        rows.append({"qid": qid, "pain": pain, "post_key": k, "old": old, "label": x["label"],
                     "evidence": x["evidence"], "evidence_ok": ok, "day": p.created_at, "ph": ph, "model": a.model})
    return rows


n = fail = 0
with ThreadPoolExecutor(4) as ex, out.open("a", encoding="utf-8") as f:
    for fu in [ex.submit(one, t) for t in tasks]:
        try:
            for r in fu.result():
                f.write(json.dumps(r, ensure_ascii=False) + "\n"); n += 1
            f.flush()
        except (LLMError, DailyLimitExceeded) as e:
            fail += 1; print(type(e).__name__, str(e)[:160], flush=True)
print("저장", n, "실패 호출", fail)
