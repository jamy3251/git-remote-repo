// 스파이크용 면 물리. 폐기 전제 — 본편에서 참조하지 않는다.
// 하나의 법칙: 집힌 마디는 (마찰계수 x 마디당 조임력) 만큼만 버틴다.
// 단위: m, kg, s, N.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NoodleSim = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var G = 9.81;

  var NOODLES = {
    ramen:    { seg: 0.006, r: 0.003, mass: 4e-5, bend: 0.15, mu: 0.45, breakN: 0.50, buoy: 0.85 },
    somen:    { seg: 0.006, r: 0.003, mass: 2.5e-5, bend: 0.05, mu: 0.22, breakN: 0.18, buoy: 0.85 },
    pasta:    { seg: 0.006, r: 0.003, mass: 5e-5, bend: 0.35, mu: 0.18, breakN: 0.80, buoy: 0.0 },
    himokawa: { seg: 0.006, r: 0.003, mass: 1.6e-4, bend: 0.10, mu: 0.30, breakN: 0.60, buoy: 0.80 }
  };

  var BOWL = { R: 0.10, rim: 0.075, broth: 0.045 };
  var STICK = { len: 0.20, r: 0.003 };

  function create(opts) {
    var type = NOODLES[opts.type || 'ramen'];
    var strands = opts.strands, nodes = opts.nodes;
    var n = strands * nodes;
    var S = {
      type: type, n: n, strands: strands, nodes: nodes,
      x: new Float64Array(n * 3), xp: new Float64Array(n * 3), v: new Float64Array(n * 3),
      seg: new Uint8Array(n),        // seg[i]=1 이면 i 와 i+1 이 이어져 있다
      active: new Uint8Array(n),
      contact: new Uint8Array(n),
      pin: new Uint8Array(n), pinT: new Float64Array(n), pinB: new Float64Array(n), pinA: new Float64Array(n),
      slipping: new Uint8Array(n),
      substeps: opts.substeps || 8, iters: opts.iters || 1, collideEvery: opts.collideEvery || 1, tick: 0,
      selfCollide: opts.selfCollide !== false,
      bowl: opts.bowl !== false,
      muMul: 1,                      // 아이템(홈 파인 젓가락 등)이 건드릴 변수
      gapEff: 0.02, pinned: 0, eaten: 0, cuts: 0, between: 0,
      hand: null, handPrev: null,
      mouth: { x: 0, y: 0.16, z: 0.09, on: false }
    };
    for (var i = 0; i < n; i++) {
      S.active[i] = 1;
      S.seg[i] = (i % nodes) < nodes - 1 ? 1 : 0;
    }
    // 공간 해시 (촘촘한 격자 + 건드린 칸만 지우기)
    var cell = type.r * 2;
    S.hc = cell; S.hx = Math.ceil(0.44 / cell); S.hy = Math.ceil(0.56 / cell); S.hz = S.hx;
    S.head = new Int32Array(S.hx * S.hy * S.hz).fill(-1);
    S.next = new Int32Array(n);
    S.cellOf = new Int32Array(n);
    S.touched = new Int32Array(n);
    return S;
  }

  // 그릇 위에서 코일 모양으로 떨어뜨린다
  function dropIntoBowl(S, seed) {
    var rnd = mulberry(seed || 1), L = S.type.seg;
    for (var s = 0; s < S.strands; s++) {
      var cx = (rnd() - 0.5) * 0.06, cz = (rnd() - 0.5) * 0.06;
      var rad = 0.02 + rnd() * 0.03, ph = rnd() * 6.28, y0 = 0.09 + s * 0.004;
      var dth = L / rad;
      for (var k = 0; k < S.nodes; k++) {
        var i = (s * S.nodes + k) * 3, th = ph + k * dth;
        S.x[i] = cx + Math.cos(th) * rad;
        S.x[i + 1] = y0 + k * 0.0012;
        S.x[i + 2] = cz + Math.sin(th) * rad;
      }
    }
    S.xp.set(S.x);
  }

  function mulberry(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  function makeHand(px, py, pz, yaw, pitch, gap, force) {
    var cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    // D: 끝에서 손 쪽으로. A: 두 짝이 벌어지는 축. B = D x A.
    var D = [sy * cp, sp, cy * cp], A = [cy, 0, -sy];
    var B = [D[1] * A[2] - D[2] * A[1], D[2] * A[0] - D[0] * A[2], D[0] * A[1] - D[1] * A[0]];
    return { P: [px, py, pz], D: D, A: A, B: B, gap: gap, force: force };
  }

  function lerpHand(a, b, t, out) {
    for (var k = 0; k < 3; k++) {
      out.P[k] = a.P[k] + (b.P[k] - a.P[k]) * t;
      out.D[k] = a.D[k] + (b.D[k] - a.D[k]) * t;
      out.A[k] = a.A[k] + (b.A[k] - a.A[k]) * t;
    }
    norm(out.D);
    var d = out.A[0] * out.D[0] + out.A[1] * out.D[1] + out.A[2] * out.D[2];
    for (k = 0; k < 3; k++) out.A[k] -= out.D[k] * d;
    norm(out.A);
    out.B[0] = out.D[1] * out.A[2] - out.D[2] * out.A[1];
    out.B[1] = out.D[2] * out.A[0] - out.D[0] * out.A[2];
    out.B[2] = out.D[0] * out.A[1] - out.D[1] * out.A[0];
    out.gap = a.gap + (b.gap - a.gap) * t;
    out.force = a.force + (b.force - a.force) * t;
  }
  function norm(v) { var l = Math.hypot(v[0], v[1], v[2]) || 1; v[0] /= l; v[1] /= l; v[2] /= l; }

  var H = { P: [0, 0, 0], D: [0, 1, 0], A: [1, 0, 0], B: [0, 0, 1], gap: 0.02, force: 0 };

  function step(S, dtFrame, hand) {
    if (hand && !S.handPrev) S.handPrev = hand;
    var sub = S.substeps, dt = dtFrame / sub;
    for (var s = 0; s < sub; s++) {
      var h = null;
      if (hand) { lerpHand(S.handPrev, hand, (s + 1) / sub, H); h = H; }
      substep(S, dt, h);
    }
    if (hand) S.handPrev = hand;
  }

  function substep(S, dt, h) {
    var x = S.x, xp = S.xp, v = S.v, n = S.n, T = S.type, act = S.active;
    var r = T.r, L = T.seg, i, j, k, a, b;
    var C = BOWL.R, rim = BOWL.rim, broth = BOWL.broth;

    // 1. 적분
    for (i = 0; i < n; i++) {
      if (!act[i]) continue;
      a = i * 3;
      var gy = -G, damp = 0.4;
      if (S.bowl && x[a + 1] < broth && x[a] * x[a] + x[a + 2] * x[a + 2] < C * C) {
        gy = -G * (1 - T.buoy); damp = 6;      // 국물 속: 부력과 저항
      }
      if (S.contact[i]) damp += 12;            // 닿아 있으면 마찰 대용 감쇠
      S.contact[i] = 0;
      v[a + 1] += gy * dt;
      if (S.mouth.on) {
        var mx = S.mouth.x - x[a], my = S.mouth.y - x[a + 1], mz = S.mouth.z - x[a + 2];
        var md = Math.hypot(mx, my, mz);
        if (md < 0.012) { eat(S, i); continue; }
        if (md < 0.045) { var f = 60 * dt / md; v[a] += mx * f; v[a + 1] += my * f; v[a + 2] += mz * f; }
      }
      var dm = Math.max(0, 1 - damp * dt);
      v[a] *= dm; v[a + 1] *= dm; v[a + 2] *= dm;
      xp[a] = x[a]; xp[a + 1] = x[a + 1]; xp[a + 2] = x[a + 2];
      x[a] += v[a] * dt; x[a + 1] += v[a + 1] * dt; x[a + 2] += v[a + 2] * dt;
    }

    // 2. 길이 구속 + 굽힘
    for (var it = 0; it < S.iters; it++) {
      for (i = 0; i < n - 1; i++) {
        if (!S.seg[i]) continue;
        dist(x, i, i + 1, L, 1);
        if (it === 0 && S.seg[i + 1]) distMin(x, i, i + 2, L * 2, T.bend);
      }
    }

    // 3. 충돌
    if (S.selfCollide && (S.tick++ % S.collideEvery) === 0) selfCollide(S);
    for (i = 0; i < n; i++) {
      if (!act[i]) continue;
      a = i * 3;
      if (S.bowl) {
        var dx = x[a], dy = x[a + 1] - C, dz = x[a + 2], d = Math.hypot(dx, dy, dz);
        if (x[a + 1] < rim && d < C + 0.012) {
          if (d > C - r) { var q = (C - r) / d; x[a] = dx * q; x[a + 1] = C + dy * q; x[a + 2] = dz * q; S.contact[i] = 1; }
          continue;
        }
      }
      if (x[a + 1] < r) { x[a + 1] = r; S.contact[i] = 1; }
    }

    // 4. 젓가락: 밀어내기 + 집기
    if (h) sticks(S, h, dt);

    // 5. 속도 갱신
    var inv = 1 / dt;
    for (i = 0; i < n; i++) {
      if (!act[i]) continue;
      a = i * 3;
      v[a] = (x[a] - xp[a]) * inv; v[a + 1] = (x[a + 1] - xp[a + 1]) * inv; v[a + 2] = (x[a + 2] - xp[a + 2]) * inv;
    }
  }

  function dist(x, i, j, rest, stiff) {
    var a = i * 3, b = j * 3;
    var dx = x[b] - x[a], dy = x[b + 1] - x[a + 1], dz = x[b + 2] - x[a + 2];
    var d = Math.hypot(dx, dy, dz); if (d < 1e-9) return;
    var c = (d - rest) / d * 0.5 * stiff;
    x[a] += dx * c; x[a + 1] += dy * c; x[a + 2] += dz * c;
    x[b] -= dx * c; x[b + 1] -= dy * c; x[b + 2] -= dz * c;
  }
  function distMin(x, i, j, rest, stiff) {    // 접히는 것만 막는다 (늘어나는 쪽은 길이 구속 담당)
    var a = i * 3, b = j * 3;
    var dx = x[b] - x[a], dy = x[b + 1] - x[a + 1], dz = x[b + 2] - x[a + 2];
    var d = Math.hypot(dx, dy, dz); if (d < 1e-9 || d >= rest) return;
    var c = (d - rest) / d * 0.5 * stiff;
    x[a] += dx * c; x[a + 1] += dy * c; x[a + 2] += dz * c;
    x[b] -= dx * c; x[b + 1] -= dy * c; x[b + 2] -= dz * c;
  }

  function selfCollide(S) {
    var x = S.x, n = S.n, hc = S.hc, hx = S.hx, hy = S.hy, hz = S.hz;
    var head = S.head, next = S.next, cellOf = S.cellOf, touched = S.touched, nt = 0;
    var i, a, ic = 1 / hc, nodes = S.nodes, d2min = (S.type.r * 2) * (S.type.r * 2), dmin = S.type.r * 2;
    for (i = 0; i < n; i++) {
      cellOf[i] = -1;
      if (!S.active[i]) continue;
      a = i * 3;
      var cx = Math.floor((x[a] + 0.22) * ic), cy = Math.floor((x[a + 1] + 0.02) * ic), cz = Math.floor((x[a + 2] + 0.22) * ic);
      if (cx < 1 || cy < 1 || cz < 1 || cx >= hx - 1 || cy >= hy - 1 || cz >= hz - 1) continue;
      var c = (cy * hz + cz) * hx + cx;
      cellOf[i] = c; next[i] = head[c]; if (head[c] < 0) touched[nt++] = c; head[c] = i;
    }
    for (i = 0; i < n; i++) {
      var c0 = cellOf[i]; if (c0 < 0) continue;
      a = i * 3;
      for (var oy = -1; oy <= 1; oy++) for (var oz = -1; oz <= 1; oz++) {
        var base = c0 + (oy * hz + oz) * hx;
        for (var ox = -1; ox <= 1; ox++) {
          var j = head[base + ox];
          while (j >= 0) {
            if (j > i && !(j - i <= 2 && ((i / nodes) | 0) === ((j / nodes) | 0))) {
              var b = j * 3, dx = x[b] - x[a], dy = x[b + 1] - x[a + 1], dz = x[b + 2] - x[a + 2];
              var d2 = dx * dx + dy * dy + dz * dz;
              if (d2 < d2min && d2 > 1e-12) {
                var d = Math.sqrt(d2), q = (d - dmin) / d * 0.5 * 0.6;
                x[a] += dx * q; x[a + 1] += dy * q; x[a + 2] += dz * q;
                x[b] -= dx * q; x[b + 1] -= dy * q; x[b + 2] -= dz * q;
              }
            }
            j = next[j];
          }
        }
      }
    }
    for (i = 0; i < nt; i++) head[touched[i]] = -1;
  }

  function sticks(S, h, dt) {
    var x = S.x, n = S.n, T = S.type, rs = STICK.r, rn = T.r, len = STICK.len;
    var P = h.P, D = h.D, A = h.A, B = h.B, i, a, qx, qy, qz, t, b, aa;
    var zone = 0.8 * (rs + rn);
    var half = S.gapEff * 0.5;

    // 두 짝 사이에 낀 마디 찾기 (이전 간격 기준). flag 비트 2 = 사이에 있음.
    var between = 0, tmin = 1e9, tmax = -1e9;
    for (i = 0; i < n; i++) {
      if (!S.active[i]) continue;
      a = i * 3;
      qx = x[a] - P[0]; qy = x[a + 1] - P[1]; qz = x[a + 2] - P[2];
      t = qx * D[0] + qy * D[1] + qz * D[2];
      var inside = false;
      if (t >= 0 && t <= len) {
        b = qx * B[0] + qy * B[1] + qz * B[2];
        aa = qx * A[0] + qy * A[1] + qz * A[2];
        inside = Math.abs(b) <= zone && Math.abs(aa) < half;
      }
      if (inside) { between++; S.slipping[i] = 2; if (t < tmin) tmin = t; if (t > tmax) tmax = t; }
      else { S.pin[i] = 0; S.slipping[i] = 0; }
    }
    S.between = between;
    // 다발 두께 추정: 낀 마디 수를 젓가락 길이 방향으로 펼쳤을 때 몇 겹인가.
    // 한 겹만 허용했을 때는 60가닥 그릇에서 조임력과 무관하게 2가닥만 집혔다.
    var layers = between ? Math.max(1, between * 2 * rn / (1.6 * (tmax - tmin + 2 * rn))) : 0;
    var minGap = 2 * rs + layers * 2 * rn * 0.92;
    var gap = Math.max(h.gap, minGap);
    S.gapEff = gap; half = gap * 0.5;
    var closed = between > 0 && h.gap <= minGap && h.force > 0;

    var count = 0;
    for (i = 0; i < n; i++) {
      if (S.slipping[i] !== 2) continue;
      if (closed) {
        if (!S.pin[i]) {
          a = i * 3;
          qx = x[a] - P[0]; qy = x[a + 1] - P[1]; qz = x[a + 2] - P[2];
          S.pinT[i] = qx * D[0] + qy * D[1] + qz * D[2];
          S.pinB[i] = qx * B[0] + qy * B[1] + qz * B[2];
          S.pinA[i] = qx * A[0] + qy * A[1] + qz * A[2];
          S.pin[i] = 1;
        }
        count++;
      } else S.pin[i] = 0;
    }
    S.pinned = count;
    var Np = count ? h.force / count : 0;
    var mu = T.mu * S.muMul;
    var cmax = mu * Np * dt * dt / T.mass;      // 마찰이 한 스텝에 되돌릴 수 있는 최대 거리
    var load = 0, f2 = T.mass / (dt * dt);
    var amax = Math.max(0, half - (rs + rn) * 0.92);

    for (i = 0; i < n; i++) {
      if (!S.active[i]) continue;
      a = i * 3;
      if (S.pin[i]) {
        if (Np > T.breakN) cut(S, i);            // 너무 세게 쥐면 끊어진다
        qx = x[a] - P[0]; qy = x[a + 1] - P[1]; qz = x[a + 2] - P[2];
        t = qx * D[0] + qy * D[1] + qz * D[2];
        b = qx * B[0] + qy * B[1] + qz * B[2];
        var et = S.pinT[i] - t, eb = S.pinB[i] - b, e = Math.hypot(et, eb);
        load += e * f2;
        if (e <= cmax) { t = S.pinT[i]; b = S.pinB[i]; S.slipping[i] = 0; }
        else {                                   // 미끄러짐: 운동마찰만큼만 따라가고 닻을 옮긴다
          var kk = cmax * 0.8 / e; t += et * kk; b += eb * kk;
          S.pinT[i] = t; S.pinB[i] = b; S.slipping[i] = 1;
        }
        aa = S.pinA[i]; if (aa > amax) aa = amax; else if (aa < -amax) aa = -amax;
        x[a] = P[0] + D[0] * t + B[0] * b + A[0] * aa;
        x[a + 1] = P[1] + D[1] * t + B[1] * b + A[1] * aa;
        x[a + 2] = P[2] + D[2] * t + B[2] * b + A[2] * aa;
        continue;
      }
      S.slipping[i] = 0;
      // 집히지 않은 마디는 젓가락 두 짝에서 밀려난다
      for (var sgn = -1; sgn <= 1; sgn += 2) {
        var ox = P[0] + A[0] * half * sgn, oy = P[1] + A[1] * half * sgn, oz = P[2] + A[2] * half * sgn;
        qx = x[a] - ox; qy = x[a + 1] - oy; qz = x[a + 2] - oz;
        t = qx * D[0] + qy * D[1] + qz * D[2];
        if (t < 0) t = 0; else if (t > len) t = len;
        qx -= D[0] * t; qy -= D[1] * t; qz -= D[2] * t;
        var d = Math.hypot(qx, qy, qz), m = rs + rn;
        if (d < m && d > 1e-9) { var p = (m - d) / d; x[a] += qx * p; x[a + 1] += qy * p; x[a + 2] += qz * p; }
      }
    }
    S.load = load;                 // 지금 마찰이 버텨야 하는 힘(N)
    S.capacity = mu * h.force;     // 마찰이 버틸 수 있는 힘(N)
  }

  function cut(S, i) {
    if (S.seg[i]) { S.seg[i] = 0; S.cuts++; }
  }
  function eat(S, i) {
    S.active[i] = 0; S.pin[i] = 0; S.seg[i] = 0; if (i > 0) S.seg[i - 1] = 0;
    S.x[i * 3 + 1] = -10; S.eaten++;
  }

  function stats(S) {
    var x = S.x, v = S.v, maxStretch = 0, maxSpeed = 0, bad = 0, L = S.type.seg;
    for (var i = 0; i < S.n; i++) {
      if (!S.active[i]) continue;
      var a = i * 3;
      if (!isFinite(x[a] + x[a + 1] + x[a + 2])) { bad++; continue; }
      var sp = Math.hypot(v[a], v[a + 1], v[a + 2]); if (sp > maxSpeed) maxSpeed = sp;
      if (S.seg[i]) {
        var d = Math.hypot(x[a + 3] - x[a], x[a + 4] - x[a + 1], x[a + 5] - x[a + 2]) / L;
        if (d > maxStretch) maxStretch = d;
      }
    }
    return { maxStretch: maxStretch, maxSpeed: maxSpeed, bad: bad };
  }

  return { create: create, step: step, dropIntoBowl: dropIntoBowl, makeHand: makeHand, stats: stats,
           NOODLES: NOODLES, BOWL: BOWL, STICK: STICK, G: G, mulberry: mulberry };
});
