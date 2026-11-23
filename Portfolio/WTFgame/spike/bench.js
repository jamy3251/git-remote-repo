// 헤드리스 측정. 실행: node spike/bench.js
const NS = require('./sim.js');
const DT = 1 / 60;
const now = () => Number(process.hrtime.bigint()) / 1e6;

function settled(type, strands, nodes, opts = {}) {
  const S = NS.create({ type, strands, nodes, ...opts });
  NS.dropIntoBowl(S, 7);
  for (let f = 0; f < 240; f++) NS.step(S, DT, null);
  return S;
}

// ---------- A. 성능 ----------
function perf() {
  console.log('\n[A] 성능 — 프레임당 시뮬 시간(ms), 가라앉힌 뒤 300프레임');
  console.log('가닥x마디  입자수  서브  자기충돌  평균    p95     최대');
  for (const [st, nd] of [[60, 32], [100, 32]])
    for (const sub of [4, 8])
      for (const sc of [1, 2, 0]) {
        const S = settled('ramen', st, nd, { substeps: sub, selfCollide: sc > 0, collideEvery: sc || 1 });
        const t = [];
        for (let f = 0; f < 300; f++) { const a = now(); NS.step(S, DT, null); t.push(now() - a); }
        t.sort((a, b) => a - b);
        const avg = t.reduce((a, b) => a + b) / t.length;
        console.log(`${(st + 'x' + nd).padEnd(9)}  ${String(st * nd).padEnd(6)}  ${sub}     ${['끔', '매번', '격번'][sc]}    ` +
          `${avg.toFixed(2).padEnd(6)}  ${t[285].toFixed(2).padEnd(6)}  ${t[299].toFixed(2)}`);
      }
}

// ---------- B. 안정성 ----------
function stability() {
  console.log('\n[B] 안정성 — 그릇에 떨어뜨리고 10초');
  console.log('면        서브x반복 늘어남(낙하중/가라앉은뒤) 정지시 최대속도(m/s)  NaN  그릇 밖 마디');
  for (const type of Object.keys(NS.NOODLES))
    for (const [sub, iters, ce] of [[4, 1, 1], [8, 1, 1], [8, 1, 2], [16, 1, 1]]) {
      const S = NS.create({ type, strands: 60, nodes: 32, substeps: sub, iters, collideEvery: ce });
      NS.dropIntoBowl(S, 7);
      let worst = 0, worstLate = 0;
      for (let f = 0; f < 600; f++) { NS.step(S, DT, null); const m = NS.stats(S).maxStretch; worst = Math.max(worst, m); if (f > 240) worstLate = Math.max(worstLate, m); }
      const s = NS.stats(S);
      let out = 0;
      for (let i = 0; i < S.n; i++) if (Math.hypot(S.x[i * 3], S.x[i * 3 + 2]) > NS.BOWL.R) out++;
      console.log(`${type.padEnd(9)} ${(sub + (ce > 1 ? ' 격번' : '')).padEnd(6)} ${(worst.toFixed(3) + '/' + worstLate.toFixed(3)).padEnd(12)}  ${s.maxSpeed.toFixed(4).padEnd(20)}  ${s.bad}    ${out}`);
    }
}

// ---------- C. 집기 법칙: 버팀/미끄러짐 경계가 mu*N = 하중 과 맞는가 ----------
function hang(type, forceMul, accel) {
  const T = NS.NOODLES[type];
  const S = NS.create({ type, strands: 1, nodes: 32, bowl: false, selfCollide: false });
  for (let k = 0; k < 32; k++) { S.x[k * 3] = 0; S.x[k * 3 + 1] = 0.6 - k * T.seg; S.x[k * 3 + 2] = 0; }
  S.xp.set(S.x);
  const W = 32 * T.mass * NS.G;
  const Fstar = W * (1 + accel / NS.G) / T.mu;
  const F = Fstar * forceMul;
  let hy = 0.6, hv = 0;
  // 처음 8초는 2배로 쥐어(3배는 히모카와가 끊어진다) 출렁임을 가라앉히고(1~2초로는 하중이 0.86~1.16배로 출렁인다), 1초에 걸쳐 목표 힘으로 푼다
  for (let f = 0; f < 780; f++) {
    const k = f < 480 ? 2 : f < 540 ? 2 + (forceMul - 2) * (f - 480) / 60 : forceMul;
    if (accel && f >= 600 && f < 630) hv += accel * DT;     // 0.5초간 위로 가속
    else if (accel && f >= 630) hv = Math.max(0, hv - accel * DT);
    hy += hv * DT;
    NS.step(S, DT, NS.makeHand(-0.02, hy, 0, Math.PI / 2, 0, 0.011, Fstar * k));
  }
  return { Fstar, F, drop: hy - S.x[1], pinned: S.pinned };
}
function gripLaw() {
  console.log('\n[C] 집기 법칙 — 한 가닥을 맨 윗마디로 매달기. 예측 경계 F* = 하중 / 마찰계수');
  console.log('면        상황      F/F*   F(N)     처짐(mm)  판정     예측');
  let wrong = 0, total = 0;
  for (const type of Object.keys(NS.NOODLES))
    for (const accel of [0, 5])
      for (const m of [0.5, 0.9, 0.97, 1.03, 1.1, 1.3, 2]) {
        const r = hang(type, m, accel);
        const held = r.drop < 0.004, pred = m > 1;
        total++; if (held !== pred) wrong++;
        console.log(`${type.padEnd(9)} ${(accel ? '들어올림' : '정지').padEnd(6)}  ${m.toFixed(2)}   ${r.F.toFixed(4)}   ` +
          `${(r.drop * 1000).toFixed(1).padEnd(8)}  ${held ? '버팀' : '놓침'}     ${pred ? '버팀' : '놓침'}${held !== pred ? '  <-- 불일치' : ''}`);
      }
  console.log(`예측과 불일치: ${wrong}/${total}`);
}

// ---------- D. 그릇에서 집어 올리기: 변수에 따라 결과가 갈리는가 ----------
function grab(base, o) {
  const S = NS.create({ type: o.type, strands: 60, nodes: 32 });
  S.x.set(base.x); S.xp.set(base.x);
  S.muMul = o.muMul;
  const rnd = NS.mulberry(o.seed);
  const ph = [rnd() * 6, rnd() * 6, rnd() * 6];
  const pitch = 50 * Math.PI / 180;
  let y = 0.12, gap = 0.02, force = 0, t = 0;
  const liftFrames = Math.round((0.20 - o.depth) / o.lift / DT);
  const total = 36 + 24 + liftFrames + 60;
  for (let f = 0; f < total; f++, t += DT) {
    if (f < 36) y = 0.12 + (o.depth - 0.12) * (f + 1) / 36;
    else if (f < 60) { gap = 0.02 - 0.016 * (f - 35) / 24; force = o.force * (f - 35) / 24; }
    else if (f < 60 + liftFrames) y += o.lift * DT;
    const a = o.tremor;
    const tx = a * (Math.sin(t * 31 + ph[0]) + 0.5 * Math.sin(t * 67 + ph[1]));
    const tz = a * (Math.sin(t * 27 + ph[2]) + 0.5 * Math.sin(t * 59 + ph[0]));
    const ty = a * 0.6 * Math.sin(t * 43 + ph[1]);
    NS.step(S, DT, NS.makeHand(tx, y + ty, tz, 0, pitch, gap, force));
  }
  const held = new Set();
  let up = 0;
  for (let i = 0; i < S.n; i++) {
    if (S.pin[i]) held.add((i / S.nodes) | 0);
    if (S.active[i] && S.x[i * 3 + 1] > NS.BOWL.rim + 0.02) up++;
  }
  return { strands: held.size, up, cuts: S.cuts, stretch: NS.stats(S).maxStretch };
}
function grabSweep() {
  console.log('\n[D] 그릇에서 집어 올리기 — 60가닥, 깊이 3cm, 시드 3개 평균');
  console.log('면        조임(N)  마찰배수  떨림(mm)  올림(m/s)  잡은가닥  올라온마디  끊김  최대늘어남');
  for (const type of ['ramen', 'somen', 'himokawa']) {
    const base = settled(type, 60, 32);
    for (const force of [0.05, 0.2, 0.6, 1.5])
      for (const [muMul, tremor, lift] of [[1, 0.004, 0.6], [1, 0.004, 0.15], [1, 0, 0.15], [2, 0, 0.15]]) {
        let st = 0, up = 0, cuts = 0, str = 0;
        for (let seed = 1; seed <= 3; seed++) {
          const r = grab(base, { type, force, muMul, tremor, lift, depth: 0.03, seed });
          st += r.strands; up += r.up; cuts += r.cuts; str = Math.max(str, r.stretch);
        }
        console.log(`${type.padEnd(9)} ${force.toFixed(2).padEnd(7)}  ${String(muMul).padEnd(8)}  ${(tremor * 1000).toFixed(0).padEnd(8)}  ` +
          `${lift.toFixed(2).padEnd(9)}  ${(st / 3).toFixed(1).padEnd(8)}  ${(up / 3).toFixed(0).padEnd(10)}  ${(cuts / 3).toFixed(1).padEnd(4)}  ${str.toFixed(2)}`);
      }
  }
}

const which = process.argv[2] || 'ABCD';
if (which.includes('A')) perf();
if (which.includes('B')) stability();
if (which.includes('C')) gripLaw();
if (which.includes('D')) grabSweep();
