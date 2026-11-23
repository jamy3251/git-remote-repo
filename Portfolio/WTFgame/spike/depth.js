// 집는 깊이에 따라 한 번에 몇 가닥이 올라오는가 (다발 모델 확인)
const NS = require('./sim.js'); const DT = 1/60;
function run(type, depth, force, muMul) {
  const S = NS.create({ type, strands: 60, nodes: 32 }); NS.dropIntoBowl(S, 7);
  for (let f = 0; f < 240; f++) NS.step(S, DT, null);
  let top = 0; for (let i = 0; i < S.n; i++) top = Math.max(top, S.x[i*3+1]);
  S.muMul = muMul;
  let y = 0.12, gap = 0.02, F = 0, peakPinned = 0;
  for (let f = 0; f < 36+24+80+90; f++) {
    if (f < 36) y = 0.12 + (depth - 0.12) * (f + 1) / 36;
    else if (f < 60) { gap = 0.02 - 0.016 * (f - 35) / 24; F = force * (f - 35) / 24; }
    else if (f < 140) y += 0.15 * DT * (0.2 - depth) / 0.2 * 1.6;
    NS.step(S, DT, NS.makeHand(0, y, 0, 0, 50 * Math.PI / 180, gap, F));
    if (f === 60) peakPinned = S.pinned;
  }
  const held = new Set(); let up = 0;
  for (let i = 0; i < S.n; i++) { if (S.pin[i]) held.add((i / S.nodes) | 0); if (S.x[i*3+1] > NS.BOWL.rim + 0.02) up++; }
  return `${type.padEnd(9)} 깊이 ${(depth*1000).toFixed(0).padStart(2)}mm  조임 ${force.toFixed(2)}  마찰x${muMul}  더미높이 ${(top*1000).toFixed(0)}mm  닫힐때 집힌마디 ${String(peakPinned).padStart(3)}  끝까지 잡은가닥 ${String(held.size).padStart(2)}  올라온마디 ${String(up).padStart(3)}  끊김 ${S.cuts}`;
}
for (const type of ['ramen', 'himokawa'])
  for (const depth of [0.03, 0.02, 0.01])
    for (const [force, mu] of [[0.2, 1], [0.6, 1], [1.5, 1], [1.5, 2]]) console.log(run(type, depth, force, mu));
