"""아이템 가능성 판정 프롬프트 비교: 기존(git HEAD) vs 지금 파일, 각 2회.

표본: 승격 큐 30건(기존 프롬프트 예시가 여기서 나옴) + 창업 갤러리 불편(프롬프트 개발에 안 쓴 것).
DB는 읽기만 한다. 결과는 data/rejudge/screen_eval.json.
"""
import json, random, subprocess, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from painpointer import config, db
from painpointer.guard import doc_block, with_doc_rule
from painpointer.llm import LLM, load_prompt
from painpointer.radar import radar_db
from painpointer.radar.promotion import SCREEN_SCHEMA, _screen_doc, clamp_score
from painpointer.textnorm import prompt_hash

ROOT = config.ROOT
OUT = ROOT / "data" / "rejudge" / "screen_eval.json"
N_HELD = 25

old = subprocess.run(["git", "show", "HEAD:./prompts/item_screen.txt"], cwd=ROOT,
                     capture_output=True, text=True, encoding="utf-8", check=True).stdout
prompts = {"old": old, "new": load_prompt("item_screen")}
assert prompts["old"] != prompts["new"], "프롬프트가 같다"

items = []                                           # (id, set, pain, doc)
rc = radar_db.open_read()
for r in rc.execute("SELECT * FROM promotion_queue ORDER BY id"):
    r = dict(r)
    items.append((f"q{r['id']}", "queue", r["pain"], _screen_doc(r).replace(f'id="{r["id"]}"', f'id="q{r["id"]}"')))
c = db.open_read(config.DB_PATH)
seen, held = set(), []
for pain, quote in c.execute(
        "SELECT e.pain, e.quote FROM pain_extracts e JOIN posts p ON p.post_key=e.post_key"
        " WHERE e.status='ok' AND e.pain<>'' AND e.intensity>=2 AND p.board='changup' ORDER BY e.id"):
    k = pain.rstrip(".")[:18]
    if k not in seen:
        seen.add(k)
        held.append((pain, quote))
random.Random(1128).shuffle(held)
for i, (pain, quote) in enumerate(held[:N_HELD]):
    body = f"불편: {pain} | 타깃: (없음) | 인용: {quote}"
    items.append((f"h{i}", "held", pain, doc_block(f"h{i}", body, max_chars=900)))

llm = LLM(config.DB_PATH)
model = config.MODEL_RADAR or config.MODEL_CLASSIFY
res = {"model": model, "items": [{"id": i, "set": s, "pain": p} for i, s, p, _ in items], "runs": {}}
for name, text in prompts.items():
    system = with_doc_rule(text)
    for rep in (1, 2):
        out = {}
        for j in range(0, len(items), 10):
            chunk = items[j:j + 10]
            raw = llm.call("radar_item_screen", model, system, "\n".join(d for *_, d in chunk),
                           schema=SCREEN_SCHEMA, prompt_hash=prompt_hash(system) + f"-eval{rep}",
                           max_tokens=90 * len(chunk) + 80, required=("screens",))
            for x in raw.get("screens") or []:
                route = x.get("route")
                out[str(x.get("id"))] = {"route": route, "score": clamp_score(route, x.get("score")),
                                         "customer": x.get("customer"), "reason": x.get("reason")}
        res["runs"][f"{name}{rep}"] = out
        print(name, rep, len(out), "/", len(items), flush=True)
OUT.write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
print("저장", OUT)
