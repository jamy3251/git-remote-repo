"""좁은 기준 표본 채점 비교: 사람 채점지(narrow_sample.csv) vs 기존·좁은 haiku·좁은 sonnet 판정(narrow_pred.json).

python scripts/narrow_score.py  (narrow_eval.py 다음, 사람이 csv 넷째 칸에 o/x/?를 채운 뒤)
일치·정밀·재현(Wilson 95% 구간), McNemar, 불편별 건수, 어긋난 글 목록을 출력한다. 파일은 쓰지 않는다.
2026-11-24 결과: 44~59번이 전부 o라 정답지로 못 씀 → 우열 미정.
"""
import collections, csv, io, json, math, random, sys
from pathlib import Path
D = Path(__file__).resolve().parents[1] / "data" / "rejudge"
raw = (D / "narrow_sample.csv").read_bytes()
for e in ("utf-8-sig", "cp949"):
    try: t = raw.decode(e); break
    except UnicodeDecodeError: pass
rows = list(csv.reader(io.StringIO(t)))[1:]
P = {r["n"]: r for r in json.loads((D / "narrow_pred.json").read_text(encoding="utf-8"))}
H = {int(r[0]): r[3].strip().lower() for r in rows}
print(e, len(H), collections.Counter(H.values()), "불편 어긋남", sum(P[int(r[0])]["pain"] != r[1] for r in rows))
print("층별", {s: collections.Counter(h for n, h in H.items() if P[n]["stratum"] == s) for s in ("rel", "irr", "new")})
h4, s5 = "claude-haiku-4-5", "claude-sonnet-5-5"
F = {"기존": lambda r: r["old"], "좁은haiku": lambda r: r[h4]["same"], "좁은sonnet": lambda r: r[s5]["same"]}
def wil(k, n, z=1.96):
    if not n: return "-"
    p = k / n; d = 1 + z*z/n; c = (p + z*z/2/n)/d; h = z*math.sqrt(p*(1-p)/n + z*z/4/n/n)/d
    return f"{k}/{n}={p:.0%}[{max(0,c-h):.0%}-{min(1,c+h):.0%}]"
V = [(P[n], h == "o") for n, h in H.items() if h in ("o", "x")]
def show(name, S, names):
    print("\n##", name, "n", len(S), "o", sum(y for _, y in S), "전부x 일치", sum(not y for _, y in S))
    for m in names:
        f = F[m]; tp = sum(bool(f(r)) and y for r, y in S); fp = sum(bool(f(r)) and not y for r, y in S); fn = sum(not f(r) and y for r, y in S)
        a = sum(bool(f(r)) == y for r, y in S)
        print(m, "일치", wil(a, len(S)), "정밀", wil(tp, tp+fp), "재현", wil(tp, tp+fn), "F1", round(2*tp/max(1, 2*tp+fp+fn), 2))
R7 = [x for x in V if x[0]["stratum"] != "new"]
show("7개 불편", R7, F); show("관련층만", [x for x in R7 if x[0]["stratum"] == "rel"], F)
show("새 불편", [x for x in V if x[0]["stratum"] == "new"], list(F)[1:]); show("전체", V, list(F)[1:])
for a, b in (("기존", "좁은haiku"), ("기존", "좁은sonnet"), ("좁은haiku", "좁은sonnet")):
    S = R7 if a == "기존" else V
    x = sum((bool(F[a](r)) == y) and (bool(F[b](r)) != y) for r, y in S); z = sum((bool(F[a](r)) != y) and (bool(F[b](r)) == y) for r, y in S)
    n = x + z; p = min(1, 2*sum(math.comb(n, i) for i in range(min(x, z)+1))/2**n) if n else 1
    print("McNemar", a, b, x, z, round(p, 3))
print("\n불편별(관련층)")
for q in dict.fromkeys(r["qid"] for r, _ in V):
    S = [(r, y) for r, y in V if r["qid"] == q and r["stratum"] != "irr"]
    if S: print(S[0][0]["pain"][:20], "n", len(S), "o", sum(y for _, y in S), {m: sum(bool(F[m](r)) for r, _ in S) for m in F}, S[0][0]["size"])
for r, y in V:
    if (r[h4]["same"] != y) or (r[s5]["same"] != y):
        txt = next(x[2] for x in rows if int(x[0]) == r["n"]).replace("\n", " ")[:110]
        print(r["n"], "사람", "o" if y else "x", "|기존", r["old"], "|h", r[h4]["label"], r[h4]["same"], "|s", r[s5]["label"], r[s5]["same"], "|", r["stratum"], r["pain"][:16], "|", txt)
