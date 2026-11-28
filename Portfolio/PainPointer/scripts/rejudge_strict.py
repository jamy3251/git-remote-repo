"""승격 리포트의 관련 판정을 강한 모델로 엄격 재판정한다(기존 judgments·reports는 바꾸지 않는다).

python scripts/rejudge_strict.py [--neg 10]  → data/rejudge/results.jsonl (이어 돌리기 가능)
2026-11-24 첫 실승격 7건용 기록이다(판정 묶음을 그날 이후 judgments에서 찾는다). 이후 리포트는 narrow_rejudge.py를 쓴다.
요약·사람 표본지는 rejudge_report.py.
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
ap.add_argument("--neg", type=int, default=10)
ap.add_argument("--batch", type=int, default=8)
ap.add_argument("--model", default="claude-sonnet-5-5")
ap.add_argument("--limit", type=int, default=0)
a = ap.parse_args()
out = config.ROOT / "data" / "rejudge" / "results.jsonl"
out.parent.mkdir(exist_ok=True)
system = load_prompt("classify_strict")
ph = prompt_hash(system)
done = set()
if out.exists():
    for line in out.read_text(encoding="utf-8").splitlines():
        r = json.loads(line)
        if r["ph"] == ph and r["model"] == a.model:
            done.add((r["qid"], r["post_key"]))
rc = radar_db.open_read()
runs = rc.execute("SELECT r.queue_id, r.report_id, r.ran_at, p.pain FROM promotion_runs r JOIN promotion_queue p"
                  " ON p.id=r.queue_id WHERE r.kind='promote' AND r.status='passed' ORDER BY r.id").fetchall()
c = db.open_read(config.DB_PATH)
tasks = []
rng = random.Random(20261124)
for run in runs:
    rep = c.execute("SELECT report_json, query_json, metrics_json FROM reports WHERE id=?", (run["report_id"],)).fetchone()
    q = json.loads(rep["query_json"])
    hits = [r[0] for r in c.execute("SELECT post_key FROM report_hits WHERE report_id=?", (run["report_id"],))]
    FIRST_RUN = "2026-11-23T19:40"           # 첫 실승격 직전(UTC). 그 뒤 판정만 후보로 본다
    phs = [r[0] for r in c.execute("SELECT DISTINCT pain_hash FROM judgments WHERE created_at>=?", (FIRST_RUN,))]
    # pain_hash는 관련 글 수·적중 집합이 리포트와 정확히 맞는 것으로 고른다
    m = json.loads(rep["metrics_json"])
    match = []
    for h in phs:
        js = c.execute("SELECT post_key, relevant, status FROM judgments WHERE pain_hash=? AND model=?",
                       (h, config.MODEL_CLASSIFY)).fetchall()
        n = sum(1 for j in js if j["relevant"])
        if n == m["n_relevant"] and {j["post_key"] for j in js} <= set(hits):
            match.append(js)
    assert len(match) == 1, (run["pain"], len(match))
    js = match[0]
    pos = sorted(j["post_key"] for j in js if j["relevant"])
    neg = sorted(j["post_key"] for j in js if not j["relevant"] and j["status"] == "ok")
    pick = [(k, 1) for k in pos] + [(k, 0) for k in rng.sample(neg, min(a.neg, len(neg)))]
    rng.shuffle(pick)
    pick = [(k, o) for k, o in pick if (run["queue_id"], k) not in done]
    for i in range(0, len(pick), a.batch):
        tasks.append((run["queue_id"], run["pain"], q["target"], pick[i:i + a.batch]))
if a.limit:
    tasks = tasks[:a.limit]
store = Store(config.DB_PATH)
posts = {}
keys = sorted({k for t in tasks for k, _ in t[3]})
for p in load_posts_by_keys(store, keys):
    posts[p.key] = p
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
