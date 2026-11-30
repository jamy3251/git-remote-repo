// 면 물리. 수치 근거는 spike/FINDINGS.md (서브스텝 8, 다발 집게 모델).
// 하나의 법칙: 집힌 마디는 (마찰계수 x 마디당 조임력) 만큼만 버틴다.
// 단위: m, kg, s, N.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.WTF = root.WTF || {}).Sim = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var G = 9.81;

  var BOWL, STICK;   // create() 에서 content 값으로 채운다

  function create(opts) {
    var type = opts.type; BOWL = opts.bowl; STICK = opts.stick;
    if (!type.seg) type.seg = 0.006; if (!type.r) type.r = 0.003;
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
      muMul: 1, zoneMul: 1, gapMax: 1, lost: 0,                      // 아이템(홈 파인 젓가락 등)이 건드릴 변수
      gapEff: 0.02, toolLen: opts.toolLen || opts.stick.len, burnTemp: opts.burnTemp || 62, pinned: 0, eaten: 0, cuts: 0, between: 0,
      hand: null, handPrev: null,
      temp: new Float32Array(n), topo: 0,
      eatBudget: 0, eatRate: opts.eatRate || 40, eatHeat: 0, eatCount: 0,
      mouth: { x: 0, y: 0.3, z: 0.3, dx: 0, dy: -0.7, dz: -0.7, suck: false, blow: 0, pullR: 0.05, eatR: 0.013, pull: 60 }
    };
    for (var i = 0; i < n; i++) {
      S.active[i] = 1; S.temp[i] = opts.startTemp || 25;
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

  // roll: 도구 축(D) 둘레로 돌린 각. fixed: 간격이 고정된 도구(포크).
  function makeHand(px, py, pz, yaw, pitch, gap, force, roll, fixed) {
    var cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    // D: 끝에서 손 쪽으로. A: 두 짝이 벌어지는 축. B = D x A.
    var D = [sy * cp, sp, cy * cp], A = [cy, 0, -sy];
    var B = [D[1] * A[2] - D[2] * A[1], D[2] * A[0] - D[0] * A[2], D[0] * A[1] - D[1] * A[0]];
    if (roll) {
      var c = Math.cos(roll), s = Math.sin(roll);
      var A2 = [A[0] * c + B[0] * s, A[1] * c + B[1] * s, A[2] * c + B[2] * s];
      B = [B[0] * c - A[0] * s, B[1] * c - A[1] * s, B[2] * c - A[2] * s]; A = A2;
    }
    return { P: [px, py, pz], D: D, A: A, B: B, gap: gap, force: force, fixed: !!fixed };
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
    out.force = a.force + (b.force - a.force) * t; out.fixed = b.fixed;
  }
  function norm(v) { var l = Math.hypot(v[0], v[1], v[2]) || 1; v[0] /= l; v[1] /= l; v[2] /= l; }

  var H = { P: [0, 0, 0], D: [0, 1, 0], A: [1, 0, 0], B: [0, 0, 1], gap: 0.02, force: 0, fixed: false };

  function step(S, dtFrame, hand) {
    if (hand && !S.handPrev) S.handPrev = hand;
    S.eatBudget = S.mouth.suck ? Math.min(3, S.eatBudget + S.eatRate * dtFrame) : 0;
    var sub = S.substeps, dt = dtFrame / sub;
    for (var s = 0; s < sub; s++) {
      var h = null;
      if (hand) { lerpHand(S.handPrev, hand, (s + 1) / sub, H); H.noCut = hand.noCut; h = H; }
      substep(S, dt, h);
    }
    if (hand) S.handPrev = hand;
  }

  function substep(S, dt, h) {
    var x = S.x, xp = S.xp, v = S.v, n = S.n, T = S.type, act = S.active;
    var r = T.r, L = T.seg, i, j, k, a, b, M = S.mouth;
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
      if (M.suck || M.blow > 0) {
        var mx = M.x - x[a], my = M.y - x[a + 1], mz = M.z - x[a + 2];
        var md = Math.hypot(mx, my, mz);
        if (M.suck) {
          if (md < M.eatR && S.eatBudget >= 1) { S.eatBudget--; eat(S, i); continue; }
          if (md < M.pullR) { var f = M.pull * dt / (md + 0.004); v[a] += mx * f; v[a + 1] += my * f; v[a + 2] += mz * f; damp += 8; }
        } else if (md < 0.09) {      // 불기: 입 앞의 면을 밀어낸다
          var fb = 28 * M.blow * dt * (1 - md / 0.09);
          v[a] += M.dx * fb; v[a + 1] += M.dy * fb; v[a + 2] += M.dz * fb;
        }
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
    // 칸마다 목록은 번호가 큰 것부터 쌓인다(i 를 0 부터 넣으며 맨 앞에 끼우므로). 그래서 j > i 인 것만 보려면
    // j 가 i 이하가 되는 순간 그 칸을 그만 보면 된다. 예전엔 끝까지 돌며 j < i 를 하나하나 버렸다. 계산 순서와 결과는 같다.
    var sOf = S.strandOf;
    if (!sOf) { sOf = S.strandOf = new Int32Array(n); for (i = 0; i < n; i++) sOf[i] = (i / nodes) | 0; }
    for (i = 0; i < n; i++) {
      var c0 = cellOf[i]; if (c0 < 0) continue;
      a = i * 3;
      var si = sOf[i];
      for (var oy = -1; oy <= 1; oy++) for (var oz = -1; oz <= 1; oz++) {
        var base = c0 + (oy * hz + oz) * hx;
        for (var ox = -1; ox <= 1; ox++) {
          var j = head[base + ox];
          while (j > i) {
            if (!(j - i <= 2 && sOf[j] === si)) {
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
    var x = S.x, n = S.n, T = S.type, rs = STICK.r, rn = T.r, len = S.toolLen;
    var P = h.P, D = h.D, A = h.A, B = h.B, i, a, qx, qy, qz, t, b, aa;
    var zone = 0.8 * (rs + rn) * S.zoneMul;   // 도구의 폭: 넓적한 도구는 옆으로 더 많이 문다
    var half = S.gapEff * 0.5;

    // 두 짝 사이에 낀 마디 찾기 (이전 간격 기준). flag 비트 2 = 사이에 있음.
    var between = 0, tmin = 1e9, tmax = -1e9;
    for (i = 0; i < n; i++) {
      if (!S.active[i]) continue;
      a = i * 3;
      qx = x[a] - P[0]; qy = x[a + 1] - P[1]; qz = x[a + 2] - P[2];
      t = qx * D[0] + qy * D[1] + qz * D[2];
      var inside = false;
      // 무는 곳은 끝에서 pinLen 까지뿐이다. 자루 전체로 물게 두었을 때는 면이 젓가락 끝이 아니라 자루를 따라 길게 들러붙었다.
      if (t >= -rn && t <= (S.pinLen || len)) {     // 끝에서 면 반지름만큼은 더 문다: 바닥에 붙은 면을 집기 위해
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
    // 폭이 넓은 도구는 같은 수의 마디를 옆으로도 펼친다(zoneMul). 다발은 손이 벌어지는 너비(gapMax)보다 두꺼워질 수 없다:
    // 이 한계가 없을 때 넓적 도구는 '많이 낄수록 더 벌어지고, 벌어질수록 더 끼어' 젓가락이 20cm 넘게 벌어졌다.
    var layers = between ? Math.max(1, between * 2 * rn / (1.6 * S.zoneMul * (tmax - tmin + 2 * rn))) : 0;
    var minGap = Math.min(S.gapMax, 2 * rs + layers * 2 * rn * 0.92);
    // 포크는 간격이 고정이고, 감아서 생긴 힘(force)이 있으면 살 사이의 면을 문다.
    var gap = h.fixed ? h.gap : Math.max(h.gap, minGap);
    S.gapEff = gap; half = gap * 0.5;
    var closed = between > 0 && h.force > 0 && (h.fixed || h.gap <= minGap);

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
    // 꽉 쥐지 않는 한(noCut) 마디를 누르는 힘은 끊김 한계 아래에 머문다: 넘치는 무게는 끊어지지 않고 미끄러진다.
    if (h.noCut && Np > T.breakN * 0.9) Np = T.breakN * 0.9;
    var mu = T.mu * S.muMul;
    var cmax = mu * Np * dt * dt / T.mass;      // 마찰이 한 스텝에 되돌릴 수 있는 최대 거리
    var load = 0, f2 = T.mass / (dt * dt);
    var amax = Math.max(0, half - (rs + rn) * 0.92);

    for (i = 0; i < n; i++) {
      if (!S.active[i]) continue;
      a = i * 3;
      if (S.pin[i]) {
        // 너무 세게 쥐면 끊어진다. 물린 구간의 한쪽 끝에서 한 번만 끊는다:
        // 물린 마디를 전부 끊었을 때는 한두 마디짜리 토막이 국물에 콩알처럼 떠다녔다.
        if (Np > T.breakN && !h.noCut && !S.pin[i + 1]) cut(S, i);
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
    if (!S.seg[i]) return;
    S.seg[i] = 0; S.cuts++; S.topo++;
    crumb(S, i, -1); crumb(S, i + 1, 1);
  }
  // 끊고 남은 쪽이 두 마디 이하면 부스러기로 보고 없앤다(S.lost 에 센다). 면으로 보이지 않고 집을 수도 없다.
  // max: 이 마디 수 이하면 부스러기. swallow: 입에서 생긴 부스러기는 같이 삼킨 것으로 센다.
  function crumb(S, i, dir, max, swallow) {
    var j = i, c = 1;
    max = max || 2;
    while (c <= max && (dir < 0 ? (j > 0 && S.seg[j - 1]) : S.seg[j])) { j += dir; c++; }
    if (c > max) return;
    for (j = i; c > 0; c--, j += dir) if (S.active[j]) { discard(S, j); if (swallow) S.eaten++; else S.lost++; }
  }
  function eat(S, i) {
    var prev = i > 0 && S.seg[i - 1], next = S.seg[i];
    S.active[i] = 0; S.pin[i] = 0; S.seg[i] = 0; if (i > 0) S.seg[i - 1] = 0;
    S.x[i * 3 + 1] = -10; S.eaten++; S.topo++; S.eatCount++; S.eatTemp = (S.eatTemp || 0) + S.temp[i]; S.lastEat = i;     // lastEat: 남은 면 길이를 재는 데 쓴다(물리에는 안 쓴다)
    if (S.temp[i] > S.burnTemp) S.eatHeat += (S.temp[i] - S.burnTemp);
    // 가운데를 먹어 남은 서너 마디짜리 토막은 같이 삼킨다: 그릇에 도로 떨어지면 짧은 토막이 콩알처럼 쌓였다.
    if (prev) crumb(S, i - 1, -1, 3, true);
    if (next) crumb(S, i + 1, 1, 3, true);
  }

  // 버리기(식탁에 흘린 면 등): 먹은 것으로 세지 않는다
  function discard(S, i) {
    S.active[i] = 0; S.pin[i] = 0; S.seg[i] = 0; if (i > 0) S.seg[i - 1] = 0;
    S.x[i * 3 + 1] = -10; S.topo++;
  }

  // 온도: 국물 속에서는 데워지고, 공기 중에서는 식는다. 불면 입 앞에서 빨리 식는다.
  // 반환값: 입 앞(빨려 들어올 거리)에 있는 면의 평균 온도, 없으면 0.
  function thermal(S, dt, o) {
    var x = S.x, M = S.mouth, C = BOWL.R, sum = 0, cnt = 0, near2 = (M.pullR * 1.4) * (M.pullR * 1.4);
    for (var i = 0; i < S.n; i++) {
      if (!S.active[i]) continue;
      var a = i * 3, t = S.temp[i];
      var dx = x[a] - M.x, dy = x[a + 1] - M.y, dz = x[a + 2] - M.z, d2 = dx * dx + dy * dy + dz * dz;
      if (x[a + 1] < BOWL.broth && x[a] * x[a] + x[a + 2] * x[a + 2] < C * C) t += (o.broth - t) * Math.min(1, 3 * dt);
      else {
        var k = o.air; if (M.blow > 0 && d2 < 0.09 * 0.09) k += o.blowK * M.blow;
        if (M.suck && d2 < M.pullR * M.pullR) k += o.suckCool || 0;       // 후루룩 빨아들이면 같이 들어오는 공기로 식는다(그래서 소리를 내며 먹는다)
        t += (o.ambient - t) * Math.min(1, k * dt);
      }
      S.temp[i] = t;
      if (d2 < near2) { sum += t; cnt++; }
    }
    return cnt ? sum / cnt : 0;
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
           thermal: thermal, discard: discard, G: G, mulberry: mulberry };
});
