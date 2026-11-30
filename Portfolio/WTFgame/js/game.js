// 입력, 머리와 손, 화상·숨, 판정, 차림표·가게·저장, 프레임.
(function (root) {
  'use strict';
  var WTF = root.WTF, C = WTF.Content, Sim = WTF.Sim, R = WTF.Render, A = WTF.Audio;
  var q = new URLSearchParams(location.search), DEMO = q.has('demo'), FAST = q.get('demo') === 'fast';
  var DT = 1 / 60;
  // 사람 시험(?test=A|B, &p=참가자): 같은 라면에서 한 입 방식 둘을 비교한다. 돌발·변종·가게·혜택·상처·구경꾼은 끈다.
  var TEST = /^[AB]$/.test(q.get('test') || '') ? q.get('test') : null, isB = TEST === 'B';
  function el(id) { return document.getElementById(id); }

  var state = 'boot', S, levelKey, level, type, tool, mods, gapOpen, forceMax, time = 0, t = 0, frames = 0;
  var hand, target, head, keys = {}, btnL = false, btnR = false, lastHand;
  var breath, burn, stun, stunKind = '', burns, coughs, spilled, spillT, mouthTemp, lastCuts, eatSmooth;
  var mouthW = new THREE.Vector3(), dirW = new THREE.Vector3(), tmp = new THREE.Vector3();

  // ---------- 저장 ----------
  var save = { crowd: 1, voice: 1, coins: 0, owned: {}, on: {}, best: {}, pure: {}, cleared: {}, trophy: {}, invited: {}, stars: {}, tries: {}, bowls: 0, music: 1 };
  function load() { try { var j = JSON.parse(localStorage.getItem('wtf.save') || 'null'); if (j) for (var k in save) if (j[k] != null) save[k] = j[k]; } catch (e) {} }
  function persist() { if (DEMO || TEST) return; try { localStorage.setItem('wtf.save', JSON.stringify(save)); } catch (e) {} }

  var run = null;
  function boonById(id) { return C.ITEMS.concat(C.BOONS).filter(function (x) { return x.id === id; })[0]; }
  function calcMods() {
    var m = { mu: 1, tremor: 1, steady: 0, breakN: 1, air: 1, mouth: 1, rate: 1, breath: 1, noSpill: 0, wide: 1, span: 1, power: 1, water: 0, count: 0 };
    m.ice = 0; m.pickleHot = 0; m.lava = 0;
    m.pickles = 0; m.soggy = 1; m.heal = 1; m.portion = 1; m.hot = 0; m.scoreMul = 1; m.speedMul = 1; m.perfectMul = 1; m.goodMul = 1; m.coinMul = 1;
    function use(it) { for (var k in it.mod) { if (k === 'steady' || k === 'noSpill') m[k] = 1; else if (k === 'water') m[k] = Math.max(m[k], it.mod[k]); else if (k === 'pickles' || k === 'hot' || k === 'ice' || k === 'pickleHot' || k === 'lava') m[k] += it.mod[k]; else m[k] *= it.mod[k]; } }
    C.ITEMS.forEach(function (it) { if (save.on[it.id] && m.count < slots()) { m.count++; use(it); } });
    if (run) run.boons.forEach(function (id) { var it = boonById(id); if (it && !save.on[id]) use(it); });      // 이번 판에 고른 보상
    if ((DEMO || TEST) && q.get('boons')) q.get('boons').split(',').forEach(function (id) { var it = boonById(id); if (it) use(it); });      // 시험용: ?boons=sauce,pickler
    return m;
  }

  function rollVariant(L, seed) {
    var r = { tags: [], hard: 0, mu: 1, mass: 1, breakN: 1, soggy: 1, tau: 1, temp: 0, strands: 1, garnish: 1, gloss: 0 };
    if (!seed) return r;
    var rnd = Sim.mulberry((seed * 2654435761) >>> 0), tr = Math.min(9, L.tier), k = 0.6 + tr * 0.12, pBad = 0.35 + tr * 0.07, pool = C.VARIANTS.filter(function (v) { return !L.pool || L.pool.indexOf(v.id) >= 0; }), n, V, side, key;
    for (n = 0; n < 2; n++) {
      V = pool.splice(Math.floor(rnd() * pool.length), 1)[0]; side = rnd() < pBad ? V.hard : V.easy;
      r.tags.push(L.cold && V.id === 'heat' ? (side === V.hard ? '얼음이 적다' : '얼음 넉넉') : side[0]); if (side === V.hard) r.hard++;
      for (key in side[1]) {
        var v = side[1][key] * (side === V.hard ? k : 1);
        if (key === 'temp') r.temp += (L.cold ? -v * 0.4 : v); else if (key === 'gloss') r.gloss += v; else r[key] *= 1 + v;
      }
    }
    return r;
  }
  function newGame(key) {
    levelKey = key; level = C.LEVELS[key];
    if (run) level = Object.assign({}, level, { tier: run.stage });      // 한 판에서는 몇 번째 그릇인지가 곧 난이도다
    if (ev) level = Object.assign({}, level, ev.over || {});       // 대회는 그릇 조건을 덮어쓴다
    mods = calcMods(); tool = level.tool;
    // 시험용 ?hand=steady: 손목 안정 밴드와 가벼운 장갑을 낀 손(손떨림 0.1배, 출렁임 없음). 기본 손의 떨림·출렁임이 집기를 막는지 사람 손으로 비교한다
    if (q.get('hand') === 'steady') { mods.tremor = 0.1; mods.steady = 1; }
    type = Object.assign({}, C.NOODLES[level.type]); type.breakN *= mods.breakN;
    // 그날의 상태: 같은 음식도 매번 다르게 나온다(봇과 자체 시험에서는 ?roll=씨앗 을 줄 때만)
    roll = rollVariant(level, run && run.rollSeed ? run.rollSeed : (DEMO || q.has('auto') || TEST) ? (q.get('roll') ? +q.get('roll') : 0) : (Date.now() % 100000) + 1);
    type.mu *= roll.mu; type.mass *= roll.mass; type.breakN *= roll.breakN;
    mut = run ? run.mut : null;
    if (!run && q.get('mut')) mut = C.MUTATE.list.filter(function (x) { return x.id === q.get('mut'); })[0] || null;
    if (mut) {             // 변종 면: 면의 생김새와 성질을 바꾼다
      var mm = mut.m;
      if (mm.drawW) { type.drawW *= mm.drawW; type.drawT *= mm.drawW; } if (mm.mass) type.mass *= mm.mass; if (mm.bend) type.bend *= mm.bend;
      if (mm.mu) type.mu *= mm.mu; if (mm.breakN) type.breakN *= mm.breakN; if (mm.curl) { type.curl = mm.curl; type.curlFreq = 0.5; }
      if (mm.color) type.color = mm.color; type.rainbow = !!mm.rainbow; type.spicy = !!mm.spicy;
    }
    level = Object.assign({}, level, { brothTemp: level.brothTemp + roll.temp, strands: Math.round(level.strands * roll.strands), soggy: [level.soggy[0] * roll.soggy, level.soggy[1] * roll.soggy],
      garnish: level.garnish ? { color: level.garnish.color, count: Math.round(level.garnish.count * roll.garnish) } : level.garnish, gloss: roll.gloss + (mut && mut.m.gloss ? 1 : 0), tauK: (level.tauK || 1) * roll.tau });
    FL = Object.assign({}, C.FAIL, level.fail || {});
    if (mut && mut.m.strands) level = Object.assign({}, level, { strands: Math.max(6, Math.round(level.strands * mut.m.strands)) });
    if (run && isBoss(run.stage)) level = Object.assign({}, level, { strands: Math.round(level.strands * C.RUN.boss.portion) });
    if (mods.portion !== 1 || mods.hot) level = Object.assign({}, level, { strands: Math.round(level.strands * mods.portion), brothTemp: level.brothTemp + (level.cold ? 0 : mods.hot) });      // 판 보상의 대가
    // 가닥 수 상한: 보스(1.6배)·실국수(1.6배)·곱빼기(1.3배)가 겹치면 130가닥을 넘어 물리만 한 프레임 25ms(데스크톱 기준)가 걸렸다
    if (level.strands > C.MAX_STRANDS) level = Object.assign({}, level, { strands: C.MAX_STRANDS });
    chaos = null; chaosN = 0; chaosPts = 0; boilAdd = 0; R.flyAt = null; document.body.classList.remove('blackout'); document.body.classList.remove('phone'); nextChaos = (run && run.stage >= 1 && !q.has('nochaos')) || q.has('chaos') ? (q.has('chaos') ? 6 : 6 + Math.random() * 6) : 1e9;
    hotPts = 0; danger = null; failWhy = null; endWhy = null; bite = { n: 0, tsum: 0, heat: 0, idle: 0, sp: 0 }; bites = [0, 0, 0]; combo = 0; bestCombo = 0;
    coach = TEST ? (testN === 0 ? 0 : -1) : (!DEMO && !q.has('auto') && key === 'ramen' && !save.runs && !save.cleared.ramen && !ev) ? 0 : -1; coachT = 0;
    lung = C.SLURP.lungStart; slurp = { cm: 0, h: 0, n: 0, idle: 0 }; slurpStats = { n: 0, cuts: 0, over: 0, best: 0, full: 0, lungSum: 0, score: 0 }; testT = { grip: null, eat: null };     // 첫 라면은 한 단계씩 알려 준다
    var T = tool === 'fork' ? C.FORK : C.STICK;
    S = Sim.create({ type: type, bowl: { R: C.BOWL.R, rim: C.BOWL.rim, broth: level.broth }, stick: { len: T.len, r: T.r },
                     strands: level.strands, nodes: level.nodes, substeps: 8,
                     startTemp: level.brothTemp, burnTemp: C.HEAT.burnTemp, eatRate: C.MOUTH.rate * mods.rate * (isB ? C.SLURP.rateK : 1) });
    S.pinLen = tool === 'fork' ? 0 : C.HAND.pinLen;
    toolKey = (TEST || DEMO) && q.get('tool') ? q.get('tool') : save.tool || 'sticks'; if (!C.TOOLS[toolKey]) toolKey = 'sticks';
    S.muMul = mods.mu; S.zoneMul = zoneBase(); iceLeft = mods.ice; pickleBoost = false; S.gapMax = C.HAND.gapOpen * mods.span * 1.5;   // 다발은 손 너비의 1.5배까지 밀어 벌린다 R.wide = mods.wide; R.span = tool === 'fork' ? mods.span : 1;
    gapOpen = C.HAND.gapOpen * mods.span; forceMax = C.HAND.forceMax * mods.power;
    S.mouth.pullR = C.MOUTH.pullR * mods.mouth; S.mouth.eatR = C.MOUTH.eatR * mods.mouth; S.mouth.pull = C.MOUTH.pull;
    Sim.dropIntoBowl(S, 7);
    for (var f = 0; f < 200; f++) Sim.step(S, DT, null);     // 그릇에 가라앉힌 채로 시작한다
    R.setLevel(level); R.buildNoodles(S);
    hand = { x: 0.04, y: 0.09, z: 0.02, vx: 0, vy: 0, vz: 0, yaw: C.HAND.yaw0, roll: 0, wind: 0, gap: gapOpen, force: 0, yT: 0.09 };
    target = { x: 0.04, z: 0.02, nx: 0, ny: 0 }; aim[0] = 0.04; aim[2] = 0.02;
    head = { u: C.HEAD.start, uT: C.HEAD.start, x: 0, xT: 0 };     // 처음부터 그릇에 조금 다가가 있다
    breath = 1; burn = 0; stun = 0; burns = 0; coughs = 0; spilled = 0; mouthTemp = 0; lastCuts = 0; eatSmooth = 0;
    throat = 0; chokes = 0; timedOut = false; gripOn = false; hadCatch = false; emptyT = 0;
    soggyWarned = false; sip = null; sipsLeft = level.type === 'pasta' ? 0 : C.BROTH.sips; R.brothLevel(0);
    pickles = C.SIDE.pickle.n + mods.pickles + perk('pickle'); var sgk = mods.soggy * (1 + 0.06 * perk('soggy')); level.soggy = [level.soggy[0] * sgk, level.soggy[1] * sgk]; sips = mods.water; R.pickles(pickles); R.water(mods.water ? 1 : -1);
    spillT = new Float32Array(S.n); time = 0; frames = 0; tasteSum = 0; tasteN = 0; brothNow = level.brothTemp; S.eatTemp = 0;
    introT = ((DEMO || q.has('auto') || TEST) && !q.has('intro')) ? 0 : C.HEAD.intro.hold + C.HEAD.intro.fly; S.handPrev = null; btnL = btnR = false;
    bot.ph = 0; bot.f = 0; bot.x = 0; bot.z = 0; bot.tries = 0;
    lastHand = driveTool(DT, false, false, 0);
    var fk = tool === 'fork';
    el('l-force').textContent = fk ? '감은 힘' : '쥐는 힘';
    el('k-strip').textContent = isB ? 'WASD 이동 · Q 내리기 · 클릭 집기 · E 올리기 · F 불기(폐 비우기) · Space 후루룩 · 오른쪽 클릭 끊기' : 'WASD 이동 · Q 내리기 · ' + (fk ? '클릭 감기' : '클릭 집기') + ' · E 올리기 · F 불기 · Space 먹기 · 3 국물';

    el('k-l').textContent = fk ? '누르는 동안 감기' : '집기 / 놓기';
    el('k-r').textContent = isB ? '끊기 (점수 확정)' : fk ? '털어내기' : '꽉 쥐기 (끊어질 수 있다)';
  }

  // ---------- 머리와 입 ----------
  function driveHead(dt) {
    var H = C.HEAD, cam = R.cam;
    if (state === 'play' && !DEMO) {
    }
    var k = Math.min(1, H.smooth * dt);
    head.u += (head.uT - head.u) * k; head.x += (head.xT - head.x) * k;
    // 흔들림은 난수 대신 시간의 함수: 난수였을 때는 입 위치가 달라져 같은 봇이 라면을 4:23~5:23 으로 다르게 깼다.
    var u = head.u, sh = (stun > 0 ? 0.006 * Math.min(1, stun) : 0) + (chaos && (chaos.id === 'quake' || chaos.id === 'cat' || chaos.id === 'boss' || chaos.id === 'sneeze') ? (chaos.id === 'quake' ? 0.012 : 0.02) * Math.min(1, chaos.t * 2) : 0);
    cam.position.set(H.up[0] + (H.close[0] - H.up[0]) * u + head.x + Math.sin(t * 97) * 0.5 * sh,
                     H.up[1] + (H.close[1] - H.up[1]) * u + Math.sin(t * 131 + 1) * 0.5 * sh,
                     H.up[2] + (H.close[2] - H.up[2]) * u);
    cam.lookAt(head.x * 0.5, 0.04, 0); cam.updateMatrixWorld();
    mouthW.set(H.mouthLocal[0], H.mouthLocal[1], H.mouthLocal[2]).applyMatrix4(cam.matrixWorld);
    cam.getWorldDirection(dirW);
    var M = S.mouth; M.x = mouthW.x; M.y = mouthW.y; M.z = mouthW.z; M.dx = dirW.x; M.dy = dirW.y; M.dz = dirW.z;
    // 먹는 동안 고개가 끄덕이고, 빨아들일 때 앞으로 조금 쏠린다(보이기만 한다: 입 위치는 위에서 이미 정했다)
    if (state === 'play' && sip) { var sk = Math.sin(Math.min(1, sip.t / C.BROTH.dur) * Math.PI); cam.position.y -= sk * 0.06; cam.position.z -= sk * 0.03; cam.lookAt(head.x * 0.5, 0.04 - sk * 0.03, -sk * 0.04); cam.updateMatrixWorld(); }   // 그릇에 입을 댄다
    if (state === 'play') { cam.position.y += Math.sin(t * 15) * 0.0035 * eatSmooth; cam.position.addScaledVector(dirW, (M.suck ? 0.006 : 0) + eatSmooth * 0.004); cam.updateMatrixWorld(); }
  }

  // ---------- 손 ----------
  function floorAt(x, z) {            // 도구 끝이 내려갈 수 있는 가장 낮은 높이
    var B = C.BOWL, r2 = x * x + z * z, lim = B.R * 0.955;
    if (r2 < lim * lim) return B.R - Math.sqrt(B.R * B.R - r2) + 0.003;   // 바닥에 깔린 면까지 닿아야 한다 (4mm 띄웠을 때는 못 집었다)
    return r2 < (B.R + 0.02) * (B.R + 0.02) ? B.rim + 0.008 : 0.006;
  }
  // 그릇과 식탁의 높이(도구가 뚫고 지나갈 수 없는 면)
  function solidAt(x, z) {
    var B = C.BOWL, r2 = x * x + z * z, rim2 = B.R * B.R - (B.rim - B.R) * (B.rim - B.R);
    if (r2 < rim2) return B.R - Math.sqrt(B.R * B.R - r2);
    return r2 < (Math.sqrt(rim2) + 0.009) * (Math.sqrt(rim2) + 0.009) ? B.rim + 0.006 : 0;
  }
  // 도구 끝이 (x, z)에 있을 때 내려갈 수 있는 가장 낮은 높이. 끝만이 아니라 자루도 그릇 전에 걸린다.
  // (끝만 막았을 때는 손 앞쪽 가장자리에서 자루가 그릇을 뚫고 지나갔다.)
  // 도구의 기울기: 그릇 안에서는 세워서 찌르고, 입 쪽으로 올릴수록 눕힌다.
  // (계속 세워 두면 입 앞에서 자루가 눈 옆으로 빠져 화면에 안 보이고, 면만 허공에 떠 보였다.)
  function pitchNow() {
    var fk = tool === 'fork', lo = level.broth + 0.04, k = Math.max(0, Math.min(1, (hand.y - lo) / Math.max(0.03, S.mouth.y - 0.03 - lo)));
    return (fk ? C.HAND.forkPitch : C.HAND.pitch) * (1 - k) + C.HAND.pitchUp * k;
  }
  function toolFloor(x, z) {
    var fl = floorAt(x, z), fk = tool === 'fork', pitch = pitchNow(), yaw = hand.yaw;
    var cp = Math.cos(pitch), dx = Math.sin(yaw) * cp, dy = Math.sin(pitch), dz = Math.cos(yaw) * cp;
    for (var s = 0.015; s < 0.17; s += 0.015) { var need = solidAt(x + dx * s, z + dz * s) + 0.005 - dy * s; if (need > fl) fl = need; }
    return fl;
  }
  var ray = new THREE.Vector3();
  function moveHand(dt) {             // 사람 입력 → 손 위치
    var P = C.HAND, ks = mods.steady ? P.steadySpring : P.spring, kd = mods.steady ? P.steadyDamp : P.damp;
    // 젓가락은 키보드로 움직인다: W A S D 로 앞뒤 좌우, Q 로 내리고 E 로 올린다. 마우스는 집고 놓는 데만 쓴다.
    // (마우스로 가리키고 누르면 손이 알아서 내려가 집던 방식은 "너무 쉽고, 오르내리는 게 체감이 안 된다"는 말을 들었다.)
    var y0 = level.broth + 0.012, M = S.mouth;
    // 누르고 있을수록 빨라진다: 짧게 누르면 미세하게, 길게 누르면 빠르게
    var hv = ((keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0)) * (chaos && chaos.id === 'mirror' ? -1 : 1), hz = (keys.KeyS ? 1 : 0) - (keys.KeyW ? 1 : 0), hy = (keys.KeyE ? 1 : 0) - (keys.KeyQ ? 1 : 0);
    holdH = (hv || hz) ? holdH + dt : 0; holdY = hy ? holdY + dt : 0;
    var spH = P.keySpeed[0] + (P.keySpeed[1] - P.keySpeed[0]) * Math.min(1, holdH / P.ramp), spY = P.liftSpeed[0] + (P.liftSpeed[1] - P.liftSpeed[0]) * Math.min(1, holdY / P.ramp);
    if (sip) hy = hv = hz = 0;
    hand.yT += hy * spY * dt;
    // 들어 올릴수록 손이 입 쪽으로 온다: 올리기만 하면 집은 면이 입 앞에 닿는다.
    var up = Math.max(0, Math.min(1, (hand.y - (y0 + 0.03)) / Math.max(0.02, M.y - 0.012 - (y0 + 0.03)))); up = up * up * (3 - 2 * up);
    // 떠 있는 동안에는 지금 손 자리가 곧 내려갈 자리다: 내리면 그 자리에서 곧장 아래로 온다.
    // (처음 집었던 자리를 기억해 두고 그리로 돌아가게 했을 때는, 입 앞에서 내리면 그릇 안쪽으로 훅 밀려가 "놓고 싶은 곳보다 앞으로 간다"는 말을 들었다.)
    if (up > 0.02) { aim[0] = hand.x; aim[2] = hand.z; }
    aim[0] = Math.max(-P.xRange, Math.min(P.xRange, aim[0] + hv * spH * dt)); aim[1] = y0;
    aim[2] = Math.max(P.zMin, Math.min(P.zMax, aim[2] + hz * spH * dt));
    target.x = aim[0] + (M.x - aim[0]) * up; target.z = aim[2] + (M.z - 0.004 - aim[2]) * up;
    aimRaw[0] = hand.x; aimRaw[1] = hand.z;                // 곁들임(단무지, 물)은 젓가락이 그 위에 있을 때 누른다
    hand.vx += (ks * (target.x - hand.x) - kd * hand.vx) * dt;
    hand.vz += (ks * (target.z - hand.z) - kd * hand.vz) * dt;
    hand.x += hand.vx * dt; hand.z += hand.vz * dt;
    // 높이: 휠 한 칸에 정해진 만큼 오르내린다(목표 높이). 손은 그 높이로 부드럽게 따라간다.
    var fl = toolFloor(hand.x, hand.z);
    // 목표 높이를 바닥에 딱 맞춰 자르지 않는다: 그릇 전 위에서 휠을 내리면 목표가 전 높이에 묶여, 안으로 들어가도 내려가지 않았다.
    if (hand.sink) hand.yT = Math.min(hand.yT, hand.y) - P.grip.sink * dt;       // 집으려고 누른 동안 면에 닿을 때까지 내려간다
    else if (hand.wasSink) hand.yT = hand.y;                                     // 잡았으면 그 높이에서 멈춘다
    hand.wasSink = hand.sink;
    // 면을 문 채로 Space 나 F 를 누르면 손이 입 앞까지 올라온다: 먹으려고 눌렀는데 면이 입에 안 닿아 아무 일도 없던 것을 막는다.
    if (P.assistRaise && (keys.Space || keys.KeyF) && S.pinned > 0 && stun <= 0) hand.yT = Math.max(hand.yT, S.mouth.y - 0.004);
    hand.yT = Math.max(-0.05, Math.min(S.mouth.y + 0.012, hand.yT));
    hand.y += (hand.yT - hand.y) * Math.min(1, P.liftEase * dt);
    if (hand.y < fl) hand.y = fl;
  }
  // 도구: tighten/loosen 은 버튼, turn 은 Q(-1)/E(+1). 사람과 봇이 같은 함수를 쓴다.
  function driveTool(dt, tighten, loosen, turn) {
    var P = C.HAND, a = P.tremor * mods.tremor, f = P.tremorFreq;
    var tx = a * (Math.sin(t * f[0]) + 0.5 * Math.sin(t * f[1] + 1));
    var tz = a * (Math.sin(t * f[2] + 2) + 0.5 * Math.sin(t * f[3]));
    var ty = a * 0.6 * Math.sin(t * f[4] + 4);
    if (tool === 'fork') {
      // 포크: 살 사이에 면이 있을 때 돌리면 감긴다. 감은 바퀴 수가 곧 무는 힘이다.
      if (tighten && !turn) turn = 1;                // 왼쪽 버튼을 누르고 있으면 돌려 감는다 (Q/E 로도 돌릴 수 있다)
      hand.roll += turn * P.spinRate * dt;
      if (S.between > 0) hand.wind += turn * P.spinRate * dt / 6.2832; else hand.wind *= Math.max(0, 1 - 1.5 * dt);
      if (loosen || stun > 0) hand.wind *= Math.max(0, 1 - 12 * dt);       // 오른쪽 버튼: 털어내기. 놀라면 놓친다
      hand.force = Math.min(forceMax, Math.abs(hand.wind) * P.windForce * mods.power);
      var hf = Sim.makeHand(hand.x + tx, hand.y + ty, hand.z + tz, hand.yaw, pitchNow(), C.FORK.gap * mods.span, hand.force, hand.roll, true); hf.noCut = true; return hf;
    }
    // 젓가락: 왼쪽 버튼을 누르고 있는 동안 집고, 떼면 놓는다. 힘은 손이 알아서 맞춘다:
    //   들고 있는 무게를 버틸 만큼(여유 grip.margin 배)만 쥐되, 끊어지는 한계의 grip.safe 배를 넘기지 않는다.
    //   그래서 너무 많이 물면 끊어지는 게 아니라 흘러내린다. 오른쪽 버튼을 같이 누르면 한계를 넘겨 꽉 쥔다(끊어질 수 있다).
    // (처음에는 버튼으로 힘을 직접 채우고 풀게 했다. 사람이 해 보니 1~2초 눌러야 겨우 잡혀서 "안 집힌다"는 말을 들었다.)
    hand.yaw += turn * -P.yawRate * dt;
    var G = P.grip;
    if (stun > 0 || !tighten) {
      if (hand.force > 0) hand.force = Math.max(0, hand.force - G.release * dt);
      else hand.gap = Math.min(gapOpen, hand.gap + P.openRate * mods.span * dt);
      hand.sink = false;
    } else {
      // 누르면 먼저 면에 닿을 때까지 손이 내려가고(sink), 젓가락 사이에 면이 들어오면 그때 오므린다.
      // (높이를 정확히 맞춘 뒤에 눌러야만 잡혔을 때는 사람 손으로 거의 못 잡았다.)
      var closing = hand.force > 0 || hand.gap < gapOpen - 1e-4;
      hand.sink = G.sink > 0 && !closing && S.between < G.catchMin && hand.y > toolFloor(hand.x, hand.z) + 0.003;
      if (!hand.sink) hand.gap = Math.max(0.004, hand.gap - P.closeRate * mods.span * dt);
      if (hand.gap < S.gapEff - 1e-5 || hand.gap <= 0.0061) {
        var need = (S.load || 0) * G.margin / (type.mu * mods.mu) + G.base, safe = S.pinned * type.breakN * G.safe;
        var goal = loosen ? forceMax : Math.min(forceMax, Math.max(G.base, Math.min(need, safe)));
        if (hand.force < goal) hand.force = Math.min(goal, hand.force + G.up * mods.power * dt);
        else hand.force = loosen ? hand.force : Math.max(goal, hand.force - G.down * dt);
        if (!loosen && S.pinned && hand.force > safe) hand.force = Math.max(G.base * 0.3, safe);     // 물린 면이 줄면 바로 힘을 뺀다
      }
    }
    // 움직이는 쪽으로 젓가락이 살짝 쏠린다(손목이 따라오는 느낌)
    hand.lean = (hand.lean || 0) + (Math.max(-0.26, Math.min(0.26, (hand.vx - hand.vz) * 1.1)) - (hand.lean || 0)) * Math.min(1, 9 * dt);
    var hs = Sim.makeHand(hand.x + tx, hand.y + ty, hand.z + tz, hand.yaw + hand.lean, pitchNow() - Math.max(-0.12, Math.min(0.12, hand.vz * 0.5)), hand.gap, hand.force); hs.noCut = !loosen; return hs;
  }

  // ---------- 자동 플레이 (?demo): 사람 대신 한 그릇을 끝까지 돌려 보는 검증용 ----------
  var bot = { ph: 0, f: 0, x: 0, z: 0, tries: 0 };
  var BOT_FORCE = { ramen: 1.2, somen: 0.6, himokawa: 2.0 };
  function driveBot() {
    var M = S.mouth, f = bot.f++, y, x, z, k, tighten = false, loosen = false, turn = 0, fk = tool === 'fork';
    head.uT = 1; keys.Space = false; keys.KeyF = false;
    var dx = bot.x, dz = bot.z, depth = floorAt(dx, dz) + 0.001, mx = M.x, my = M.y + 0.012, mz = M.z - 0.004;
    // 봇도 아이템을 쓴다: 끊김 한계가 오르면 더 세게 쥐고, 마찰이 오르면 더 빨리 옮기고, 식으면 바로 빤다.
    var want = +q.get('force') || Math.min(forceMax, (BOT_FORCE[levelKey] || 1.2) * mods.breakN * mods.wide * mods.span), grabF = fk ? 130 : 40;
    var mv = Math.round(110 / Math.sqrt(mods.mu));
    if (bot.ph === 4) {            // 다 풀고 벌린 다음에 내려간다 (쥔 채로 더미에 꽂으면 끝의 한두 마디만 물려 끊어진다)
      x = mx; y = my; z = mz;
      if (fk || hand.gap >= gapOpen - 1e-4) { bot.ph = 0; bot.f = 0; }
    } else if (bot.ph === 0) {     // 내려가기
      k = Math.min(1, f / 40); x = dx; z = dz; y = 0.14 + (depth - 0.14) * k;
      if (f >= 45) { bot.ph = 1; bot.f = 0; }
    } else if (bot.ph === 1) {     // 조이기 / 감기
      x = dx; z = dz; y = depth;
      if (fk) turn = 1; else tighten = true;
      if (f >= grabF) { bot.ph = 2; bot.f = 0; }
    } else if (bot.ph === 2) {     // 입 앞으로 옮기기
      k = Math.min(1, f / mv); k = k * k * (3 - 2 * k);
      x = dx + (mx - dx) * k; z = dz + (mz - dz) * k; y = depth + (my - depth) * k;
      if (!fk) tighten = true;
      if (f >= mv + 10) { bot.ph = 3; bot.f = 0; bot.cool = 0; }
    } else {                        // 식히고 빨기
      x = mx; y = my; z = mz; if (!fk) tighten = true;
      var coolTo = q.has('perfect') ? C.HEAT.burnTemp - 1 : C.HEAT.burnTemp - 4;        // ?perfect: 식히자마자 먹는 봇(완벽한 한 입이 가능한지 잰다)
      if (!bot.cool && f >= 8 && (f >= 50 || mouthTemp < coolTo)) bot.cool = f;
      if (!bot.cool) keys.KeyF = true; else if (breath > 0.2 && stun <= 0 && throat < 0.8) keys.Space = true;
      if (bot.cool && f > bot.cool + 20 && (S.pinned === 0 || f > 420)) {
        bot.ph = 4; bot.f = 0; var rr = Sim.mulberry(++bot.tries * 31 + 5);
        var cx = 0, cz = 0, cn = 0;            // 남은 면의 무게중심 근처를 노린다
        for (var i = 0; i < S.n; i++) if (S.active[i] && S.x[i * 3 + 1] < C.BOWL.rim) { cx += S.x[i * 3]; cz += S.x[i * 3 + 2]; cn++; }
        var sp = bot.tries % 3 ? 0.03 : 0.09;
        bot.x = (cn ? cx / cn : 0) + (rr() - 0.5) * sp; bot.z = (cn ? cz / cn : 0) + (rr() - 0.5) * sp;
        if (fk) hand.wind = 0;
      }
    }
    hand.x = x; hand.z = z; hand.y = Math.max(y, toolFloor(x, z)); hand.yT = hand.y;      // 봇도 그릇을 뚫지 못한다
    return driveTool(DT, tighten, loosen, turn);
  }

  // ---------- 한 프레임의 규칙 ----------
  function tick() {
    t += DT; frames++;
    driveHead(DT);
    var h;
    if (DEMO) h = driveBot();
    else {
      moveHand(DT);
      // 젓가락은 한 번 누르면 쥐고 있고(gripOn), 다시 누르면 놓는다. 문 면이 다 없어지거나 빈 채로 오므렸으면 저절로 벌어진다.
      // (누르고 있어야 쥐는 방식에서는 버튼을 누른 채 휠과 Space 를 같이 써야 해서, 놓치고 숨만 닳는 일이 잦았다.)
      // 물고 있던 면을 다 먹었으면(또는 다 놓쳤으면) 젓가락을 벌리고 그릇 위로 도로 내려놓는다.
      if (tool !== 'fork' && gripOn) {
        if (S.pinned > 0) { hadCatch = true; emptyT = 0; }
        else { emptyT += DT; if ((hadCatch && emptyT > 0.3) || (!hand.sink && emptyT > 0.9)) { if (hadCatch) hand.yT = level.broth + C.HAND.restY; gripOn = false; hadCatch = false; emptyT = 0; } }
      } else if (tool === 'fork') {
        if (S.pinned > 0) { hadCatch = true; emptyT = 0; }
        else if (hadCatch) { emptyT += DT; if (emptyT > 0.3) { hand.yT = level.broth + C.HAND.restY; hand.wind = 0; hadCatch = false; emptyT = 0; } }
      }
      h = driveTool(DT, tool === 'fork' ? btnL : gripOn, btnR, 0);
    }
    lastHand = h;
    var M = S.mouth, Hh = C.HEAT, Br = C.BREATH;
    M.suck = !!keys.Space && stun <= 0 && (isB || breath > 0) && !sip;
    if (sip) {             // 국물을 마시는 중: 그릇을 들어 입에 댄다
      sip.t += DT;
      if (sip.t >= C.BROTH.dur) endSip();
    }
    M.blow = stun > 0 && stunKind === 'cough' ? 1 : (keys.KeyF && stun <= 0 && !M.suck && (isB ? lung > 0 && !slurp.cm : breath > 0) && !(ev && ev.noBlow) ? 1 : 0);      // B: 면을 문 채로는 못 분다
    if (keys.KeyF && ev && ev.noBlow && !DEMO && idleSuck >= 0) { toast('불기 금지'); idleSuck = -3; }

    var before = S.eatCount;
    Sim.step(S, DT, h);
    brothNow = Hh.ambient + (level.brothTemp - Hh.ambient) * Math.exp(-time / (C.TASTE.tau * (level.tauK || 1)));
    brothNow = Math.min(99, brothNow + boilAdd);       // 국물은 시간이 갈수록 식는다
    mouthTemp = Sim.thermal(S, DT, { broth: brothNow, ambient: Hh.ambient, air: Hh.air * mods.air, blowK: Hh.blowK, suckCool: Hh.suckCool });
    R.steamK = level.cold ? 0 : Math.max(0.06, (brothNow - 42) / 40);       // 식을수록 김이 잦아든다
    var ate = S.eatCount - before;
    if (TEST) { if (testT.grip == null && S.pinned >= 3) testT.grip = time; if (testT.eat == null && ate > 0) testT.eat = time; }
    if (isB) slurpStep(ate, ate ? S.eatTemp / ate : 0, M);
    if (ate > 0) {
      tasteSum += ate * tasteOf(S.eatTemp / ate); tasteN += ate;
      if (bite.n === 0) bite.sp = spilled;
      bite.n += ate; bite.tsum += S.eatTemp; bite.heat += S.eatHeat * Hh.perDegree; bite.idle = 0; S.eatTemp = 0;
    } else if (bite.n > 0) { bite.idle += DT; if (bite.idle > 0.45) rateBite(); }
    // 목: 쉬지 않고 삼키면 차오른다. 가득 차면 목에 걸린다.
    throat = Math.max(0, throat + ate * C.THROAT.perNode / mods.rate * scarMul('choke') - (danger ? 0 : C.THROAT.decay * DT));
    if (throat >= 1 && !danger) { danger = { kind: 'choke', t: scarWindow('choke', FL.chokeWindow) }; chokes++; A.play('cough'); say('choke'); crowd('choke', 1); }       // 목이 막혔다: 물을 못 마시면 끝
    if (ev && ev.limit && time > ev.limit) { timedOut = true; finish(); return; }
    eatSmooth += ((S.eatCount - before > 0 ? 1 : (M.suck ? 0.25 : 0)) - eatSmooth) * 0.2;

    burn = Math.max(0, burn + S.eatHeat * Hh.perDegree * (type.spicy ? 1.7 : 1) * scarMul('burn') - (danger ? 0 : Hh.decay * mods.heal * DT)); S.eatHeat = 0;
    if (stun > 0) stun -= DT;
    else if (M.suck) breath -= Br.suck * mods.breath * DT * (mouthTemp > 0 ? 1 : 0.1);       // 입 앞에 면이 없으면 숨이 거의 닳지 않는다(헛빨다 사레 들리던 것을 막는다)
    else if (M.blow) breath -= Br.blow * mods.breath * DT;
    else breath = Math.min(1, breath + Br.regen * DT);
    if (isB) breath = 1;            // B 는 숨 대신 폐(lung)를 쓴다
    if (stun <= 0) {
      if (burn >= 1 && !danger) { danger = { kind: 'burn', t: scarWindow('burn', FL.burnWindow) }; burns++; A.play('burn'); say('burn'); crowd('burn', 1); }             // 혀를 데었다: 단무지나 물로 못 식히면 끝
      else if (breath <= 0) { stun = Br.stun; stunKind = 'cough'; breath = Br.after; coughs++; toast('콜록콜록'); A.play('cough'); say('cough'); crowd('cough', 0.9); }
    }
    if (S.cuts > lastCuts) { lastCuts = S.cuts; A.play('cut'); }
    if (keys.Space && !DEMO && S.pinned === 0 && mouthTemp === 0 && stun <= 0) { idleSuck += DT; if (idleSuck > 0.5) { toast('먼저 집어라'); idleSuck = -3; } } else if (idleSuck > 0) idleSuck = 0; else if (idleSuck < 0) idleSuck += DT;
    if (S.pinned >= 3 && !caught) { caught = true; A.play('catch'); R.catchT = 1; } else if (S.pinned === 0) caught = false;      // 면이 걸린 순간을 소리와 고리로 알린다

    // 식탁에 흘린 면. 높이 12mm 아래에서 그릇 안쪽 면이 있는 곳은 반지름 48mm 까지다. 그 밖은 식탁이다.
    // (그릇 반지름으로 판정했을 때는 곡면 밑으로 들어간 면이 흘림으로 안 잡혀 영영 남았다.)
    var x = S.x, lim = 0.05 * 0.05, lost = 0;
    for (var i = 0; i < S.n; i++) {
      if (!S.active[i]) continue;
      var a = i * 3;
      if (x[a + 1] < 0.012 && x[a] * x[a] + x[a + 2] * x[a + 2] > lim && !S.pin[i]) {
        spillT[i] += DT; if (spillT[i] > C.SPILL.grace) { Sim.discard(S, i); spilled++; lost++; }
      } else spillT[i] = 0;
    }
    if (lost) { A.play('spill'); if (lost > 6) { say('spill'); crowd('spill', 0.7); } }
    if (M.suck && eatSmooth > 0.6) say('slurp');
    if (!soggyWarned && soggyNow() < 0.95) { soggyWarned = true; say('soggy'); }
    if (!DEMO) coachStep();
    chaosStep();
    // 목숨은 하나. 위기(혀·목)는 정해진 시간 안에 풀어야 하고, 흘림과 붇기는 한도를 넘는 순간 끝난다.
    if (danger) {
      danger.t -= DT; stun = Math.max(stun, 0.15); stunKind = danger.kind === 'burn' ? 'burn' : 'cough';
      if (DEMO) { if (danger.kind === 'burn') eatPickle(); else drink(); }
      if (danger.kind === 'burn' ? burn < 0.8 : throat < 0.6) { if (!DEMO) toast(danger.kind === 'burn' ? '살았다. 혀가 얼얼하다' : '살았다. 목이 따갑다'); danger = null; stun = 0.3; }
      else if (danger.t <= 0) {      // 일상에서는 데거나 목이 막혀도 식사가 끝나지 않는다. 아파서(켁켁거려서) 한동안 못 먹을 뿐이다
        var dk = danger.kind; danger = null; stun = FL.hurtStun; stunKind = dk === 'burn' ? 'burn' : 'cough';
        if (dk === 'burn') burn = FL.hurtAfter; else throat = FL.hurtAfter;
        if (!DEMO) toast(dk === 'burn' ? '아파서 잠깐 못 먹는다' : '켁켁... 잠깐 쉰다');
      }
    }
    if (q.has('forcespill') && time > (+q.get('forcespill') || 5) && !forced) { forced = true; spilled = Math.ceil(S.n * 0.2); }      // 시험용: 흘림 실패를 일부러 낸다
    // 흘림은 식사를 끝내지 않는다(창피하고 덜 먹을 뿐). 흘린 만큼 먹은 양이 줄어 점수로 갚는다.
    // 그릇의 시계: 면이 다 불어 터지면(냉면은 얼음이 다 녹으면) 더는 못 먹고 그릇을 내려놓는다.
    // 한 판에서는 그것만으로 지지 않는다. 그때까지 먹은 만큼 점수를 받고, 누적이 목표에 못 미칠 때만 진다(D-002 첫째 안).
    // 한 그릇 도전(연습·시험)에서는 다 못 먹고 남긴 것이니 실패다.
    if (time > level.soggy[1] * FL.soggyOver || (FL.warmFail && brothNow > FL.warmFail)) { endWhy = time > level.soggy[1] * FL.soggyOver ? 'soggy' : 'warm'; if (!run) failWhy = endWhy; finish(); return; }

    time += DT;
    if ((S.eaten + spilled + S.lost) / S.n >= level.done) finish();      // 그릇이 비면 끝난다. 흘려서 비운 것은 finish 에서 실패로 가른다
  }

  // 한 입 평가: 2 완벽, 1 좋다, 0 아쉽다. 바로 알려 줘야 다음 한 입을 고쳐 먹는다.
  // 그릇 점수. 먹는 중에도 같은 식으로 보여 준다(지금 끝나면 몇 점인지)
  function bowlScore(total, taste) {
    var SC = C.SCORE;
    var ateK = Math.min(1, S.eaten / S.n / level.done);      // 다 못 먹고 내려놓았으면 먹은 만큼만
    return Math.round(((SC.base + SC.perTier * level.tier) * ateK + Math.max(0, level.grades[1][1] - total) * SC.speed * mods.speedMul + bites[2] * SC.perfect * mods.perfectMul + bites[1] * SC.good * mods.goodMul + bestCombo * SC.combo + taste * SC.taste + hotPts * (type.spicy ? 2 : 1)) * mods.scoreMul * (mut ? mut.score : 1) * (run && isBoss(run.stage) ? C.RUN.boss.score : 1));
  }
  // 뜨끈함(0~1): 데기 직전에 가까울수록 크다. 찬 음식은 차가울수록.
  // ---------- 돌발 상황 ----------
  // 비상 물병: 한 판에 정해진 횟수만큼 끝날 위기를 넘긴다
  // 상처: 한 판에서 데거나 목이 막힐 때마다 남는다. 같은 위기가 더 빨리 차오르고(gain), 수습할 시간이 짧아진다(window).
  function scarN(kind) { if (!C.SCAR.on) return 0; return kind === 'burn' ? (run ? run.burns : 0) + burns : (run ? run.chokes || 0 : 0) + chokes; }
  function scarMul(kind) { return 1 + C.SCAR.gain * scarN(kind); }
  function scarWindow(kind, base) { return Math.max(C.SCAR.minWindow, base - C.SCAR.window * scarN(kind)); }
  function scarLabel(id, n) { var e = el(id); if (e) { var t = n ? '상처 ' + n : ''; if (e.textContent !== t) e.textContent = t; } }
  function revive(why) {
    if (!run || !(run.revives > 0)) return false;
    run.revives--; danger = null; stun = 0.6; burn = 0; throat = 0;
    if (why === 'spill') FL = Object.assign({}, FL, { spillPct: FL.spillPct + 10, apronPct: FL.apronPct + 10 });
    if (why === 'soggy') level.soggy = [level.soggy[0] + 30, level.soggy[1] + 30];
    if (why === 'warm') FL = Object.assign({}, FL, { warmFail: FL.warmFail + 6 });
    toast('비상 물병! 살았다 (' + run.revives + '개 남음)'); bubble('살았다...'); A.play('gulp'); crowd('chaos', 1);
    return true;
  }
  function kick(cx, cz, r, vy, vh) {        // (cx, cz) 둘레 r 안의 면을 튀긴다
    var x = S.x, v = S.v;
    for (var i = 0; i < S.n; i++) {
      if (!S.active[i]) continue; var a = i * 3, dx = x[a] - cx, dz = x[a + 2] - cz;
      if (dx * dx + dz * dz > r * r) continue;
      v[a] += (Math.random() - 0.5) * vh; v[a + 1] += vy * (0.5 + Math.random()); v[a + 2] += (Math.random() - 0.5) * vh;
    }
  }
  function startChaos() {
    var L = C.CHAOS.list.filter(function (x) { return !(level.cold && x.id === 'boil'); }), E = L[Math.floor(Math.random() * L.length)];      // 냉면이 끓으면 그냥 실패라 뺀다
    if (q.get('chaos') && q.get('chaos') !== '1') E = L.filter(function (x) { return x.id === q.get('chaos'); })[0] || E;
    chaos = { id: E.id, t: E.dur, dur: E.dur, ok: true };
    chaosN++; toast(E.title); bubble(E.say); A.play('cough'); crowd('chaos', 1);
    if (E.id === 'sneeze') { kick(hand.x, hand.z, 0.05, 1.2, 1.6); if (S.pinned) gripOn = false; }
    if (E.id === 'boss') { hand.vx += (Math.random() - 0.5) * 1.2; hand.vz -= 0.9; }
    if (E.id === 'cat') { kick(0, 0, 0.09, 0.5, 0.9); }
    if (E.id === 'blackout') document.body.classList.add('blackout');
    if (E.id === 'phone') document.body.classList.add('phone');
    if (E.id === 'greasy') S.muMul = mods.mu * 0.45;
    if (E.id === 'fly') chaos.ok = false;
    if (E.id === 'tiny') { S.pinLen = C.HAND.pinLen * 0.45; S.zoneMul = zoneBase() * 0.6; }
    if (E.id === 'flip') { kick(0, 0, 0.1, 1.1, 1.4); hand.vy = 0; }
  }
  function endChaos() {
    var c = chaos; chaos = null;
    document.body.classList.remove('blackout'); document.body.classList.remove('phone'); S.muMul = mods.mu; R.flyAt = null;
    S.pinLen = tool === 'fork' ? 0 : C.HAND.pinLen; S.zoneMul = zoneBase();
    if (c.id === 'fly' && !c.ok) { tasteSum -= 30; toast('파리 앉은 면을 먹었다... 맛 감점'); }
    else if (!danger && !failWhy) { chaosPts += C.CHAOS.bonus; hotPts += C.CHAOS.bonus; }
    var ev2 = C.CHAOS; nextChaos = time + Math.max(ev2.minGap, ev2.every[0] + Math.random() * (ev2.every[1] - ev2.every[0]) - ((run && run.stage) || 0) * ev2.faster) / (run && isBoss(run.stage) ? C.RUN.boss.chaos : 1);
  }
  function chaosStep() {
    if (!chaos) { if (time >= nextChaos && !danger && stun <= 0 && !sip) startChaos(); return; }
    chaos.t -= DT;
    if (chaos.id === 'quake' && frames % 6 === 0) kick(0, 0, 0.1, 0.25, 0.5);
    if (chaos.id === 'alive' && frames % 4 === 0) kick(0, 0, 0.1, 0.18, 0.9);
    if (chaos.id === 'boil') boilAdd = Math.min(15, boilAdd + 4 * DT);
    if (chaos.id === 'fly') { R.flyAt = [hand.x, Math.max(level.broth, hand.y - 0.01), hand.z]; if (keys.KeyF) { chaos.ok = true; chaos.t = Math.min(chaos.t, 0.2); } }
    if (chaos.id === 'phone' && chaos.hang) chaos.t = 0;
    if (chaos.id === 'hiccup' && frames % 70 === 0) { hand.vz -= 0.35; hand.yT += 0.02; bubble('딸꾹!'); A.play('plop'); }
    if (chaos.id === 'wind') { var wv = S.v; for (var wi = 0; wi < S.n; wi++) if (S.active[wi] && S.x[wi * 3 + 1] > level.broth + 0.01) wv[wi * 3] += 0.9 * DT; }
    if (chaos.t <= 0) endChaos();
  }
  function hotK(temp) {
    var H = C.HOT, k = level.cold ? (C.TASTE.chill[1] - temp) / (C.TASTE.chill[1] - 2) : (temp - H.from) / (C.HEAT.burnTemp - H.from);
    return Math.pow(Math.max(0, Math.min(1, k)), H.curve);
  }
  function rateBite() {
    var B = C.BITE, n = bite.n, avg = bite.tsum / Math.max(1, n), r;
    if (n >= C.BITE.min) biteLog.push(Math.round(avg) + '/' + bite.heat.toFixed(2) + '/' + n);
    if (n >= B.min) {
      var okT = level.cold ? avg <= C.TASTE.chill[0] + 4 : avg >= C.TASTE.warm[1], perfT = level.cold ? avg <= C.TASTE.chill[0] : avg >= B.perfectTemp && bite.heat < B.perfectHeat;
      r = (perfT && n >= S.n * B.biteBig && spilled === bite.sp) ? 2 : (okT && bite.heat < B.okHeat) ? 1 : 0;
      bites[r]++; combo = r ? combo + 1 : 0; if (combo > bestCombo) bestCombo = combo;
      var hk = hotK(avg), size = Math.min(1, n / (S.n * B.biteBig)), hp = Math.round(C.HOT.max * hk * size);   // 아슬아슬하게 먹은 만큼
      if (bite.heat >= B.okHeat) hp = mods.lava ? Math.round(C.HOT.max * 2 * size) : 0;           // 데었으면 없다(용암 면치기면 2배)
      if (pickleBoost) { hp *= 2; pickleBoost = false; }                                           // 단무지 장인: 단무지 다음 한 입
      hotPts += hp;
      var why = r === 2 ? '' : bite.heat >= B.okHeat ? ' (뜨거웠다)' : !okT ? (level.cold ? ' (미지근했다)' : ' (식었다)') : spilled !== bite.sp ? ' (흘렸다)' : n < S.n * B.biteBig ? ' (적었다)' : bite.heat >= B.perfectHeat ? ' (조금 뜨거웠다)' : '';
      if (!DEMO && !isB) { var be = el('bite'); be.textContent = ['아쉽다', '좋다', '완벽'][r] + why + (hp > 0 ? '  +' + hp + ' 뜨끈' : '') + (combo > 1 ? '  ' + combo + '연속' : ''); be.className = 'hud r' + r + ' show'; biteT = 1.3; if (r === 2) { A.play('perfect'); say('perfect'); crowd('perfect', 0.45); } else if (combo >= 3) { say('combo'); crowd('combo', 0.5); } if (hp >= 20) crowd('hot', 0.6); }
    }
    bite.n = 0; bite.tsum = 0; bite.heat = 0; bite.idle = 0;
  }
  var biteT = 0, biteLog = [];
  // 첫 그릇 안내: 한 단계가 되면 다음 말을 띄운다
  var COACH = ['WASD 로 면 위로', 'Q 로 내리기', '클릭해서 집기', 'E 로 입까지', 'F 로 불기 (입이 연두가 될 때까지)', 'Space 로 먹기', '좋다! 혀가 뜨거우면 1 (단무지)'];
  var COACH_B = ['WASD 로 면 위로', 'Q 로 내리기', '클릭해서 집기', 'E 로 입까지', 'F 로 불어서 폐 비우기', 'Space 를 누르는 동안 후루룩', '폐가 차기 전에 오른쪽 클릭으로 끊기'];
  function coachStep() {
    if (coach < 0) return;
    var CL = isB ? COACH_B : COACH;
    if (coachT === 0) { coachX = hand.x + hand.z; coachE = S.eaten; }
    coachT += DT;
    var ok = coach === 0 ? Math.abs(hand.x + hand.z - coachX) > 0.03 : coach === 1 ? hand.y < level.broth + 0.02 : coach === 2 ? S.pinned > 2 : coach === 3 ? hand.y > S.mouth.y - 0.035 :
             coach === 4 ? (isB ? lung < 0.3 : mouthTemp > 0 && mouthTemp < C.HEAT.burnTemp) : coach === 5 ? S.eaten - coachE > 20 : isB ? slurpStats.cuts + slurpStats.full > 0 || coachT > 8 : coachT > 5;
    if (coach === 3 && S.pinned === 0 && coachT > 0.5) { coach = 1; coachT = 0; return; }          // 놓쳤으면 다시 내리기부터
    if (ok) { coach = coach >= CL.length - 1 ? -1 : coach + 1; coachT = 0; }
  }
  // 한 입의 맛(0~1): 따뜻할수록, 덜 불었을수록 맛있다
  function tasteOf(temp) {
    var T = C.TASTE, w = temp >= T.warm[1] ? 1 : temp <= T.warm[0] ? T.cold : T.cold + (1 - T.cold) * (temp - T.warm[0]) / (T.warm[1] - T.warm[0]);
    if (level.cold) w = temp <= T.chill[0] ? 1 : temp >= T.chill[1] ? T.cold : 1 - (1 - T.cold) * (temp - T.chill[0]) / (T.chill[1] - T.chill[0]);     // 찬 음식은 거꾸로다
    return w * soggyNow();
  }
  function soggyNow() { var g = level.soggy, T = C.TASTE; return time <= g[0] ? 1 : time >= g[1] ? T.soggyMin : 1 - (1 - T.soggyMin) * (time - g[0]) / (g[1] - g[0]); }
  function score() {
    var P = C.PENALTY, spillPct = spilled / S.n * 100;
    var pen = (mods.noSpill ? 0 : spillPct * P.spillPct) + burns * P.burn + coughs * P.cough + chokes * P.choke, total = time + pen, grade = 'C';
    for (var i = 0; i < level.grades.length; i++) if (total <= level.grades[i][1]) { grade = level.grades[i][0]; break; }
    var taste = tasteN ? tasteSum / tasteN : 1, fail = !!failWhy, bn = bites[0] + bites[1] + bites[2], perfect = bn ? bites[2] / bn : 0;
    var hardN = roll ? roll.hard : 0;
    if (fail) grade = '꽝';
    return { total: total, pen: pen, grade: grade, spillPct: spillPct, taste: taste, tasteMul: C.TASTE.pay[0] + (C.TASTE.pay[1] - C.TASTE.pay[0]) * taste, fail: fail,
             perfect: perfect, skillMul: 1 + C.BITE.payBonus * perfect, rollMul: 1 + 0.1 * hardN };
  }
  function clock(s) { var m = Math.floor(s / 60), r = s - m * 60; return m + ':' + (r < 10 ? '0' : '') + r.toFixed(1); }

  function finish() {
    if (chaos) { document.body.classList.remove('blackout'); document.body.classList.remove('phone'); chaos = null; R.flyAt = null; }
    state = 'result'; keys = {}; btnL = btnR = false; var bad = failWhy || endWhy; A.play(bad ? 'cough' : 'done'); if (!DEMO) say(bad ? 'fail' : 'done');
    var sc = score(), pure = mods.count === 0, best = save.best[levelKey], isBest = !(best <= sc.total);
    if (bite.n > 0) rateBite();
    if (TEST) { if (isB && slurp.cm && !sc.fail) bankSlurp(false); testEnd(sc); return; }
    var pay = Math.round(C.PAY[sc.grade] * level.pay * (pure ? C.PAY.pure : 1) * sc.tasteMul * sc.skillMul * sc.rollMul), rank = 0, stamp = sc.grade, got = 0, had = save.stars[levelKey] || 0;
    if (ev) {            // 대회: 등급 대신 등수, 보수 대신 상금(맛이 곱해진다)
      rank = timedOut || sc.fail ? 0 : 1 + (ev.rivals || []).filter(function (r) { return r[1] < sc.total; }).length;
      pay = rank ? Math.round((ev.prize[rank - 1] || 0) * sc.tasteMul) : 0; stamp = rank ? rank + '등' : '실패';
      if (rank && !(save.trophy[ev.id] <= rank)) save.trophy[ev.id] = rank;
      isBest = false;
    } else if (sc.fail) { pay = 0; isBest = false; }
    else {
      save.bowls = (save.bowls || 0) + 1;
      if (isBest) save.best[levelKey] = +sc.total.toFixed(2);
      if (pure && !(save.pure[levelKey] <= sc.total)) save.pure[levelKey] = +sc.total.toFixed(2);
      save.cleared[levelKey] = 1;
      // 도장 셋: 비웠다 / A 기준 안에 / 데지 않고 절반 넘게 완벽하게
      got = 1 | (sc.total <= level.grades[1][1] ? 2 : 0) | (burns === 0 && sc.perfect >= C.BITE.starPerfect ? 4 : 0);
      save.stars[levelKey] = had | got;
    }
    var bowlPts = 0;
    if (run) {            // 한 판: 돈은 판이 끝날 때 한꺼번에. 여기서는 점수만 쌓는다
      pay = 0;
      if (!sc.fail) {
        var SC = C.SCORE;
        bowlPts = bowlScore(sc.total, sc.taste);
      }
      run.total += bowlPts; run.passed = !sc.fail && run.total >= quota(run.stage); run.why = sc.fail ? WHY[failWhy][0] : run.passed ? '' : '시청자가 떠났다 (목표 점수 미달' + (endWhy ? ', ' + WHY[endWhy][0] : '') + ')';
      run.log.push(levelKey + ':' + bowlPts);
      var rs2 = run.stats = run.stats || { burns: 0, coughs: 0, spill: 0, n: 0, chaos: 0, perfect: 0, hot: 0, boss: 0, muts: 0, time: 0, bowls: 0 };
      rs2.burns += burns; rs2.coughs += coughs + chokes; rs2.spill += spilled; rs2.n += S.n; rs2.chaos += chaosN; rs2.perfect += bites[2]; rs2.hot += hotPts - chaosPts;
      if (!sc.fail) { rs2.bowls++; rs2.time += time; if (isBoss(run.stage)) rs2.boss++; if (mut) rs2.muts++; }
      checkBowlGoals(sc);
    } else if (!ev) { pay = Math.round(pay / 3); checkBowlGoals(sc); }       // 연습은 돈을 조금만 준다(돈은 한 판에서 번다)
    save.coins += pay; persist(); unlock();
    el('r-kicker').textContent = (run ? (run.stage + 1) + '번째 · ' : '') + (ev ? ev.title : level.title) + (pure && !ev && !run ? ' · 맨손' : '');
    el('r-grade').textContent = stamp; el('r-grade').classList.toggle('word', stamp.length > 1);
    el('r-total').textContent = clock(sc.total);
    el('r-rows').innerHTML =
      (sc.fail ? row('실패', WHY[failWhy][0]) + row('추천', itemName(WHY[failWhy][1])) : '') +
      row('먹은 양', Math.round(S.eaten / S.n * 100) + '%') +
      (sc.spillPct >= 0.5 ? row('흘림', sc.spillPct.toFixed(0) + '%') : '') +
      (burns ? row('데임', burns + '번') : '') + (coughs ? row('사레', coughs + '번') : '') + (chokes ? row('목 막힘', chokes + '번') : '') +
      (sc.pen >= 0.5 ? row('벌점', '+' + sc.pen.toFixed(0) + '초') : '') +
      row('한 입', '완벽 ' + bites[2] + ' · 좋다 ' + bites[1] + (bestCombo > 1 ? ' · ' + bestCombo + '연속' : '')) +
      (hotPts - chaosPts ? row('뜨끈 점수', '+' + (hotPts - chaosPts)) : '') + (chaosN ? row('돌발 상황', chaosN + '번' + (chaosPts ? ' · 버팀 +' + chaosPts : '')) : '') +
      (!ev && !sc.fail ? row('도장', stampRow(got, had)) : '') +
      row('맛', tasteWord(sc.taste)) +
      (ev ? (ev.rivals ? ev.rivals.map(function (r) { return row(r[0], clock(r[1])); }).join('') : row('제한', clock(ev.limit))) : row('최고', isBest ? (best ? '새 기록 −' + (best - sc.total).toFixed(1) + '초' : '첫 기록') : best ? clock(best) : '-')) +
      (run ? row('그릇 점수', '+' + bowlPts) + row('누적', run.total + ' / 목표 ' + quota(run.stage)) : row(ev ? '상금' : '번 돈', pay + '냥'));
    var acts = el('result').querySelectorAll('.acts button');
    if (run) { acts[0].textContent = run.passed ? (run.stage === C.RUN.quota.length - 1 ? '완주! 한 바퀴 더 (R)' : '다음 그릇 (R)') : '판 끝 (R)'; acts[1].textContent = '그만두기 (M)'; }
    else { acts[0].textContent = '다시 (R)'; acts[1].textContent = '차림표 (M)'; }
    if (gotGoals.length) { el('r-rows').innerHTML += gotGoals.map(function (g) { return row('도전 과제', g); }).join(''); gotGoals = []; }
    show('result');
  }
  // 실패한 까닭과, 그때 도움이 됐을 물건
  var WHY = { burn: ['데었다', 'water'], choke: ['목이 막혔다', 'water'], spill: ['너무 흘렸다', 'apron'], soggy: ['면이 불었다', 'gulp'], half: ['반도 못 먹었다', 'grip'], warm: ['얼음이 녹았다', 'gulp'] };
  function itemName(id) { var it = C.ITEMS.filter(function (x) { return x.id === id; })[0]; return it ? it.name : ''; }
  var STARS = ['비움', 'A 이상', '안 데고 완벽 반 이상'];
  function stampRow(got, had) { return STARS.map(function (t, i) { var on = (got | had) & (1 << i); return '<i class="st' + (on ? ' on' : '') + ((got & (1 << i)) && !(had & (1 << i)) ? ' new' : '') + '" title="' + t + '"></i>'; }).join(''); }
  function tasteWord(v) { return v > 0.9 ? '최고' : v > 0.72 ? '괜찮다' : soggyNow() < 0.8 ? '불었다' : '식었다'; }
  function row(a, b) { return '<div class="row"><span>' + a + '</span><b>' + b + '</b></div>'; }

  // ---------- 차림표와 가게 ----------
  function unlocked(i) { var k = C.ORDER[i]; return i === 0 || save.cleared[k] || (save.reached && save.reached[k]); }      // 연습은 한 판에서 가 본 그릇만
  var shopMsg = '';
  function gradeOf(L, sec) { for (var i = 0; i < L.grades.length; i++) if (sec <= L.grades[i][1]) return L.grades[i][0]; return 'C'; }
  // ---------- 해금 ----------
  function perk(id) { return (save.perks || {})[id] || 0; }
  function perkCost(P) { return Math.round(P.cost * Math.pow(P.grow, perk(P.id))); }
  function reach() { return (save.bestRun && save.bestRun.stage) || 0; }
  function slots() { var n = 1; C.UNLOCK.slots.forEach(function (s) { if (reach() >= s[0]) n = s[1]; }); return n; }
  function isOpen(it) { return (it.at || 0) <= reach(); }
  function unlockList() {          // 지금 열린 것들의 이름표(새로 열린 것을 알리는 데 쓴다)
    var r = reach(), L = [];
    if (r >= C.UNLOCK.shop) L.push('shop'); if (r >= C.UNLOCK.practice) L.push('practice');
    L.push('slots' + slots());
    C.ITEMS.concat(C.BOONS).forEach(function (it) { if (isOpen(it)) L.push(it.id); });
    return L;
  }
  function unlockName(k) {
    if (k === 'shop') return '가게'; if (k === 'practice') return '연습'; if (/^slots/.test(k)) return '물건 칸 ' + k.slice(5) + '개';
    var it = boonById(k); return it ? (C.ITEMS.indexOf(it) >= 0 ? '물건 · ' : '보상 · ') + it.name : k;
  }
  function drawMenu() {
    var r = reach(), SL = slots();
    document.body.classList.toggle('fresh', r < C.UNLOCK.shop);                 // 처음: 큰 버튼 하나만
    document.body.classList.toggle('no-practice', r < C.UNLOCK.practice);
    el('m-coins').textContent = save.coins + '냥';
    el('m-music').textContent = save.music ? '음악 켜짐' : '음악 꺼짐';
    el('m-tool').textContent = '도구: ' + C.TOOLS[save.tool && C.TOOLS[save.tool] ? save.tool : 'sticks'].name;
    el('m-voice').textContent = save.voice ? '목소리 켜짐' : '목소리 꺼짐';
    el('m-levels').innerHTML = C.ORDER.map(function (k, i) {
      var L = C.LEVELS[k], open = unlocked(i), b = save.best[k], p = save.pure[k];
      return '<button class="lv' + (open ? '' : ' locked') + '" data-level="' + k + '"' + (open ? '' : ' disabled') + '>' +
        '<span class="no">' + '一二三四五六七八'[i] + '</span><span class="nm">' + L.title + '</span><span class="pay">' + (open ? '보수 ' + L.pay.toFixed(1) + '배' : '') + '</span>' +
        (open ? '<span class="gate">' + L.gate + '</span>' : '') +
        (open ? '<span class="gd">' + L.grades.slice(0, 3).map(function (g) { return '<b>' + g[0] + '</b> ' + clock(g[1]).replace(/\.\d$/, ''); }).join('   ') + '</span><span class="gd">추천 · ' + L.tips.slice(0, 2).map(itemName).join(', ') + '</span>' : '') +
        '<span class="rc">' + (open ? stampRow(0, save.stars[k] || 0) : '') + (b ? clock(b) + ' ' + gradeOf(L, b) : '') + (p ? ' · 맨손 ' + clock(p) : '') + '' + '</span></button>';
    }).join('');
    var onC = C.ITEMS.filter(function (x) { return save.on[x.id]; }).length;
    el('m-note').textContent = shopMsg || ('착용 ' + onC + ' / ' + SL + ' · 칸은 더 멀리 가면 늘어난다');
    var gs = save.goals || {}, opn = C.GOALS.filter(function (g) { return !gs[g.id]; });
    el('m-goals').innerHTML = '<h3>도전 과제 <i>' + (C.GOALS.length - opn.length) + ' / ' + C.GOALS.length + '</i></h3>' + opn.slice(0, 3).map(function (g) { return '<div class="goal"><span>' + g.text + '</span><b>' + g.coins + '냥</b></div>'; }).join('');
    var tn = Object.keys(save.titles || {}).length;
    var br = save.bestRun; el('m-best').textContent = br ? '최고 ' + br.stage + '번째 그릇 · ' + br.score + '점 · ' + (save.runs || 0) + '판 · 칭호 ' + tn + '/' + C.TITLES.length : '';
    el('m-crowd').textContent = save.crowd ? '구경꾼 있음' : '구경꾼 없음';
    var tro = C.EVENTS.filter(function (E) { return save.trophy[E.id]; }).map(function (E) { return E.title + ' ' + save.trophy[E.id] + '등'; });
    el('m-trophy').textContent = tro.length ? '받은 상: ' + tro.join(' · ') : '';
    var PK = C.PERKS.filter(function (P) { return P.at <= r; });
    el('m-perks').innerHTML = PK.length ? '<h3>단골 혜택</h3><div class="grp">' + PK.map(function (P) {
      var lv = perk(P.id), full = lv >= P.max, cost = perkCost(P), can = save.coins >= cost;
      return '<button class="it perk' + (full ? ' own' : '') + (!full && !can ? ' poor' : '') + '" data-perk="' + P.id + '"' + (full ? ' disabled' : '') + '><span class="nm">' + P.name + ' <i>' + lv + '/' + P.max + '</i></span><span class="ds">' + P.desc + '</span><span class="pr">' + (full ? '다 올림' : cost + '냥') + '</span></button>';
    }).join('') + '</div>' : '';
    var nextAt = Math.min.apply(null, C.ITEMS.filter(function (it) { return !isOpen(it); }).map(function (it) { return it.at; }).concat([99]));
    el('m-shop').innerHTML = C.KINDS.map(function (kd) {
      var list = C.ITEMS.filter(function (it) { return it.kind === kd[0] && (isOpen(it) || it.at <= nextAt); }); if (!list.length) return '';
      return '<h4>' + kd[1] + '</h4><div class="grp">' + list.map(function (it) {
        if (!isOpen(it) && it.at > nextAt) return '';             // 다음 단계 것만 ??? 로 살짝 보여 준다
        if (!isOpen(it)) return '<button class="it lockd" disabled><span class="nm">???</span><span class="ds">' + it.at + '번째 그릇에 가면</span><span class="pr"></span></button>';
        var own = save.owned[it.id], on = save.on[it.id], can = save.coins >= it.price, nw = !own && !(save.seen || {})[it.id];
        return '<button class="it' + (on ? ' on' : '') + (own ? ' own' : '') + (!own && !can ? ' poor' : '') + '" data-item="' + it.id + '">' +
          '<span class="nm">' + it.name + (nw ? ' <em>새것</em>' : '') + '</span><span class="ds">' + it.desc + '</span>' +
          '<span class="pr">' + (own ? (on ? '착용' : '보관') : it.price + '냥') + '</span></button>';
      }).join('') + '</div>';
    }).join('');
  }
  function menu() { unlock(); state = 'menu'; head.uT = 0.25; drawMenu(); show('menu'); A.music('menu'); }
  el('menu').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    if (b.id === 'm-voice') { save.voice = save.voice ? 0 : 1; A.setVoice(!!save.voice); if (save.voice) say('start'); persist(); drawMenu(); return; }
    if (b.dataset.perk) {
      var P = C.PERKS.filter(function (x) { return x.id === b.dataset.perk; })[0], c2 = perkCost(P);
      if (perk(P.id) < P.max && save.coins >= c2) { save.coins -= c2; save.perks = save.perks || {}; save.perks[P.id] = perk(P.id) + 1; A.init(); A.play('buy'); persist(); }
      drawMenu(); return;
    }
    if (b.id === 'm-tool') { var tk = Object.keys(C.TOOLS), ti = tk.indexOf(save.tool || 'sticks'); save.tool = tk[(ti + 1) % tk.length]; persist(); drawMenu(); return; }
    if (b.id === 'm-crowd') { save.crowd = save.crowd ? 0 : 1; persist(); drawMenu(); return; }
    if (b.id === 'm-music') { save.music = save.music ? 0 : 1; A.setMusic(!!save.music); persist(); drawMenu(); return; }
    if (b.id === 'm-run') { startRun(); return; }
    if (b.dataset.level) { A.init(); start(b.dataset.level); return; }
    var id = b.dataset.item, it = C.ITEMS.filter(function (x) { return x.id === id; })[0]; if (!it) return;
    var onN = C.ITEMS.filter(function (x) { return save.on[x.id]; }).length; shopMsg = '';
    var SL = slots(); save.seen = save.seen || {}; save.seen[id] = 1;
    if (save.owned[id]) { if (!save.on[id] && onN >= SL) shopMsg = SL + '칸뿐이다. 하나 벗어라.'; else save.on[id] = save.on[id] ? 0 : 1; }
    else if (save.coins >= it.price) { save.coins -= it.price; save.owned[id] = 1; save.on[id] = onN < SL ? 1 : 0; A.init(); A.play('buy'); }
    persist(); drawMenu();
  });

  // ---------- 인터페이스 ----------
  function show(name) {
    ['menu', 'result', 'pause', 'invite', 'stage', 'boon', 'runend'].forEach(function (n) { el(n).classList.toggle('show', n === name); });
    document.body.classList.toggle('playing', name === null);
  }
  var toastT = 0;
  function toast(msg) { var e = el('toast'); e.textContent = msg; e.classList.add('show'); toastT = 1.4; }
  function setBar(id, v, warn) { var e = el(id); e.style.width = Math.max(0, Math.min(100, v * 100)).toFixed(1) + '%'; e.parentNode.classList.toggle('warn', !!warn); }

  function hud() {
    var left = 1 - S.eaten / S.n, np = S.pinned ? hand.force / S.pinned : 0;
    el('h-time').textContent = clock(time);
    el('h-left').textContent = '' + Math.round((1 - left) / level.done * 100) + '%';
    setBar('b-left', (1 - left) / level.done);
    var sg = soggyNow(), hb = el('h-broth');
    var off = level.cold ? brothNow > C.TASTE.chill[1] - 4 : brothNow < C.TASTE.warm[1];
    hb.textContent = '국물 ' + Math.round(brothNow) + '도' + (sg < 0.999 ? (sg < 0.75 ? ' · 불었다' : ' · 붇는 중') : '');
    hb.classList.toggle('cold', off && !level.cold);
    setBar('b-force', hand.force / forceMax);
    var hf = toolFloor(hand.x, hand.z); setBar('b-height', (hand.y - hf) / Math.max(0.05, S.mouth.y - hf));
    R.aim = [hand.x, Math.max(level.broth - C.ART.brothDrop, hf - 0.003) + 0.002, hand.z];
    var ratio = S.capacity ? S.load / S.capacity : 0;
    setBar('b-hold', S.pinned ? ratio : 0, S.pinned && ratio > 0.8);
    setBar('b-break', S.pinned ? np / type.breakN : 0, S.pinned && np / type.breakN > 0.8);
    el('h-pinned').textContent = S.pinned ? '문 면 ' + S.pinned + '마디' : '문 면 없음';
    setBar('b-breath', isB ? Math.min(1, lung) : breath, isB ? lung > 0.8 : breath < 0.25); setBar('b-throat', throat, throat > 0.7);
    if (danger) { var te = el('toast'); te.textContent = (danger.kind === 'burn' ? '데었다! 1 · 2' : '막혔다! 2') + '  ' + Math.max(0, danger.t).toFixed(1); te.classList.add('show'); toastT = 0.25; }
    el('h-roll').textContent = [roll && roll.tags.length ? roll.tags.join(' · ') : '', toolKey !== 'sticks' && tool !== 'fork' ? C.TOOLS[toolKey].name : '', mods.ice ? '얼음 ' + iceLeft + ' (4)' : '', pickleBoost ? '다음 한 입 뜨끈 2배' : ''].filter(Boolean).join(' · ');
    var ce = el('coach'); ce.textContent = coach >= 0 ? (isB ? COACH_B : COACH)[coach] : ''; ce.classList.toggle('show', coach >= 0);
    var rs = el('runscore');
    if (run) {             // 한 판: 이번 그릇 점수(지금 끝나면)와 목표까지 남은 점수를 늘 보여 준다
      var now = bowlScore(time, tasteN ? tasteSum / tasteN : 1), need = quota(run.stage) - run.total, ok = now >= need;
      rs.innerHTML = '<b>+' + now + '</b> <span>목표까지 ' + Math.max(0, need) + '</span>'; rs.className = 'hud' + (ok ? ' ok' : '');
    } else if (isB) { rs.innerHTML = '<b>' + slurpStats.score + '</b> <span>점</span>'; rs.className = 'hud'; }
    else if (rs.innerHTML) rs.innerHTML = '';
    var rc = el('race');
    if (ev && ev.rivals) {           // 대회: 나와 상대의 진행을 나란히 보여 준다
      var me = Math.min(1, (1 - left) / level.done), rows = [['나', me, 1]].concat(ev.rivals.map(function (r, i) { return [r[0], Math.min(1, time / r[1] * (1 + 0.05 * Math.sin(time * 0.13 + i * 2.1))), 0]; }));
      rows.sort(function (a, b) { return b[1] - a[1]; });
      rc.innerHTML = rows.map(function (r, i) { return '<div class="rv' + (r[2] ? ' me' : '') + '"><span>' + (i + 1) + '</span><b>' + r[0] + '</b><div class="bar"><i style="width:' + (r[1] * 100).toFixed(1) + '%"></i></div></div>'; }).join('');
    } else if (ev && ev.limit) rc.innerHTML = '<div class="rv me"><b>남은 시간</b> ' + clock(Math.max(0, ev.limit - time)) + '</div>';
    else if (rc.innerHTML) rc.innerHTML = '';
    setBar('b-burn', burn, burn > 0.7); scarLabel('s-burn', scarN('burn')); scarLabel('s-throat', scarN('choke'));
    var hot = mouthTemp > C.HEAT.burnTemp;
    var cold = mouthTemp > 0 && (level.cold ? mouthTemp > C.TASTE.chill[0] + 3 : mouthTemp < C.TASTE.warm[1]), ht = el('h-temp');
    var hkNow = mouthTemp ? hotK(mouthTemp) : 0;
    ht.textContent = mouthTemp ? Math.round(mouthTemp) + '도 ' + (hot ? '불어라' : hkNow > 0.55 ? '아슬아슬! +' + Math.round(C.HOT.max * hkNow) : hkNow > 0.05 ? '뜨끈 +' + Math.round(C.HOT.max * hkNow) : cold ? '식었다' : '지금') : '';
    ht.className = 'hud ' + (mouthTemp ? (hot ? 'hot' : cold ? 'cold' : 'good') : '');
    tmp.copy(mouthW).project(R.cam);      // 입 표시: 입의 실제 위치를 화면에 투영한다
    var m = el('mouth'); m.style.left = ((tmp.x * 0.5 + 0.5) * 100).toFixed(2) + '%'; m.style.top = ((-tmp.y * 0.5 + 0.5) * 100).toFixed(2) + '%';
    ht.style.left = m.style.left; ht.style.top = m.style.top;
    var se = el('slurp');
    if (isB) { se.innerHTML = '<div class="lung' + (lung > 0.8 ? ' warn' : '') + '"><i style="width:' + (Math.min(1, lung) * 100).toFixed(0) + '%"></i></div>' + (slurp.cm ? '<b>+' + slurpPts(slurp, pickleBoost) + '</b> ' + slurp.cm.toFixed(0) + 'cm · 남은 ' + tailCm().toFixed(0) + 'cm' : '<span>폐</span>'); se.style.left = m.style.left; se.style.top = m.style.top; } var sy = el('say'); sy.style.left = m.style.left; sy.style.top = m.style.top;
    m.classList.toggle('suck', S.mouth.suck); m.classList.toggle('blow', S.mouth.blow > 0);
    // 입의 색이 온도다: 뜨거우면 붉고 떨리고, 먹기 좋으면 연두, 식으면 푸르다. 삼키는 동안은 오물거린다.
    m.style.color = m.style.borderColor = mouthTemp ? (hot ? '#e2553c' : cold ? '#9fc3e6' : '#b9e08e') : 'rgba(241,233,218,.55)';
    m.classList.toggle('has', mouthTemp > 0); m.classList.toggle('hot', hot && !S.mouth.blow); m.classList.toggle('chew', eatSmooth > 0.4 && !hot);
  }

  // ---------- 입력 ----------
  // 플레이 중에는 마우스를 화면에 가둔다(포인터 잠금). 커서 대신 면 위의 고리가 가리키는 곳이다.
  // (가두지 않았을 때는 커서가 창 밖으로 나가 조작이 끊겼다.) Esc 를 누르면 브라우저가 잠금을 풀고, 그때 게임은 멈춘다.
  function lock() { var c = document.querySelector('canvas'); if (c && c.requestPointerLock && !DEMO) { try { var pr = c.requestPointerLock(); if (pr && pr.catch) pr.catch(function () {}); } catch (e) {} } }
  function unlock() { if (document.pointerLockElement && document.exitPointerLock) document.exitPointerLock(); }
  document.addEventListener('pointerlockchange', function () {
    locked = !!document.pointerLockElement;
    if (!locked && state === 'play' && !DEMO) { state = 'pause'; show('pause'); }
  });
  function resume() { state = 'play'; show(null); lock(); }
  el('pause').addEventListener('click', function () { if (state === 'pause') resume(); });
  function start(key, keepEvent, inRun) { if (!keepEvent) ev = null; if (!inRun) run = null; newGame(key); el('chat').innerHTML = ''; setTimeout(function () { if (run && isBoss(run.stage)) crowd('boss', 1); else if (mut) crowd('mut', 1); else crowd('start', 0.9); }, 900); if (!DEMO) setTimeout(function () { say('start'); }, 400); if (!DEMO) { save.tries[key] = (save.tries[key] || 0) + 1; persist(); } state = 'play'; show(null); A.music('play'); lock(); }
  // 대회 참가: 참가비를 내고 시작한다. 돈이 모자라면 차림표로 돌아간다.
  // 초대장: 결과 화면을 떠나려는 순간 끼어든다
  var inviteE = null;
  function pendingInvite() {
    for (var i = 0; i < C.EVENTS.length; i++) {
      var E = C.EVENTS[i], last = save.invited[E.id];
      if ((save.bowls || 0) >= E.after && (!E.need || save.cleared[E.need]) && (last == null || save.bowls - last >= 4)) return E;
    }
    return null;
  }
  function showInvite(E) {
    inviteE = E; state = 'invite'; save.invited[E.id] = save.bowls || 0; persist();
    el('i-from').textContent = '초대장 · ' + E.from;
    el('i-title').textContent = E.title; el('i-blurb').textContent = E.blurb;
    el('i-prize').textContent = '상금 ' + E.prize.map(function (v, i) { return (E.prize.length > 1 ? (i + 1) + '등 ' : '') + v + '냥'; }).join(' · ');
    show('invite'); A.play('buy');
  }
  el('stage').addEventListener('click', function (e) { var b = e.target.closest('button'); if (b && b.dataset.opt != null) beginStage(+b.dataset.opt); });
  el('boon').addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; if (b.id === 'b-reroll' && run && run.rerolls > 0) { run.rerolls--; showBoons(); return; } if (b.dataset.boon != null) pickBoon(+b.dataset.boon); });
  el('runend').addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; if (b.dataset.act === 'copy') { copyRunLog(b); return; } if (b.dataset.act === 'again') startRun(); else menu(); });
  el('invite').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b || !inviteE) return;
    if (b.dataset.act === 'go') { ev = inviteE; A.init(); start(ev.level, true); } else menu();
  });
  // ---------- 한 판의 흐름: 그릇 소개 → 먹기 → 결과 → 보상 고르기 → 다음 그릇 ... → 판 끝 ----------
  // 목표 점수: 정해진 일곱 개 뒤로는 그릇마다 lapStep 씩 오른다
  function quota(st) { var Q = C.RUN.quota; return st < Q.length ? Q[st] : Q[Q.length - 1] + (st - Q.length + 1) * C.RUN.lapStep; }
  function isBoss(st) { var B = C.RUN.boss; return B.at.indexOf(st) >= 0 || (st > 6 && (st - 6) % B.every === 0); }
  function newRun() { return { stage: 0, total: 0, boons: [], log: [], passed: false, burns: 0, bare: calcMods().count === 0, revives: perk('revive'), rerolls: perk('reroll'), left: C.ORDER.slice(1), seed: (DEMO && q.get('roll') ? +q.get('roll') : Date.now() % 100000) + 7, opts: [] }; }
  function startRun() { A.init(); run = newRun(); showStage(); }
  // 도전 과제: 이루는 순간 돈을 주고 알린다
  function goal(id) {
    save.goals = save.goals || {}; if (save.goals[id] || DEMO) return;
    var G = C.GOALS.filter(function (g) { return g.id === id; })[0]; if (!G) return;
    save.goals[id] = 1; save.coins += G.coins; persist(); gotGoals.push(G.text + ' +' + G.coins + '냥'); A.play('perfect');
  }
  var gotGoals = [];
  function checkBowlGoals(sc) {
    if (sc.fail) return;
    if (bites[2] >= 5) goal('perfect5');
    if (bestCombo >= 6) goal('combo6');
    if (levelKey === 'ramen' && sc.total <= 40) goal('fast');
    if (!run || !run.passed) return;
    var reached = run.stage + 1, risky = run.boons.filter(function (id) { var b = boonById(id); return b && b.cost; }).length, bare = run.bare && calcMods().count === 0;
    run.burns += burns; run.chokes = (run.chokes || 0) + chokes;
    if (reached >= 3) goal('reach3'); if (reached >= 5) goal('reach5'); if (reached >= 7) goal('clear');
    if (reached >= 3 && risky >= 2) goal('risky');
    if (reached >= 4 && run.burns === 0) goal('nodmg');
    if (bare && reached >= 3) goal('bare3'); if (bare && reached >= 7) goal('clearbare');
  }
  // 다음 그릇 고르기: 첫 그릇은 라면. 그 뒤로는 남은 그릇 가운데 쉬운 쪽 셋에서 둘을 뽑아 보여 준다(그날 상태까지 미리 보인다).
  // 같은 길이 반복되지 않게 하고, 어느 쪽이 내 물건과 맞는지 고르는 선택을 만든다.
  function showStage() {
    var rnd = Sim.mulberry(run.seed + run.stage * 101), opts;
    if (run.stage === 0) opts = ['ramen'];
    else {
      if (!run.left.length) run.left = C.ORDER.slice();           // 한 바퀴를 다 돌면 다시 채운다
      var pool = run.left.slice().sort(function (a, b) { return C.LEVELS[a].tier - C.LEVELS[b].tier; }).slice(0, 3);
      opts = []; while (opts.length < Math.min(2, pool.length)) opts.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
    }
    run.opts = opts.map(function (k, i) { var sd = run.seed * 7 + run.stage * 13 + i * 3 + 1, mr = Sim.mulberry(sd * 31 + 5), MU = C.MUTATE;
      var mut = run.stage >= 1 && (mr() < MU.chance || q.get('mut')) ? (MU.list.filter(function (x) { return x.id === q.get('mut'); })[0] || MU.list[Math.floor(mr() * MU.list.length)]) : null;
      return { key: k, seed: sd, mut: mut, roll: rollVariant(Object.assign({}, C.LEVELS[k], { tier: run.stage }), sd) }; });
    state = 'stage'; unlock();
    var lap = Math.floor(run.stage / C.ORDER.length);
    el('st-no').textContent = (lap ? (lap + 1) + '바퀴 · ' : '') + (run.stage + 1) + '번째 그릇';
    el('st-goal').textContent = '목표 누적 ' + quota(run.stage) + '점 · 지금 ' + run.total + '점';
    el('st-boss').textContent = isBoss(run.stage) ? '보스 · ' + C.RUN.boss.names[Math.floor(run.stage / 3) % C.RUN.boss.names.length] + ' — 양 많고, 난리 나고, 점수 1.5배' : '';
    el('st-boons').textContent = run.boons.length ? '가진 보상: ' + run.boons.map(function (id) { return boonById(id).name; }).join(', ') : '';
    el('st-opts').innerHTML = run.opts.map(function (o, i) { var L = C.LEVELS[o.key];
      return '<button data-opt="' + i + '"><b>' + L.title + '</b><span class="g">' + L.gate + '</span>' + (o.mut ? '<span class="mut">' + o.mut.name + ' · ' + o.mut.desc + '</span>' : '') + '<span class="t">' + o.roll.tags.join(' · ') + '</span>' + (run.opts.length > 1 ? '<i>' + (i + 1) + ' 키</i>' : '') + '</button>'; }).join('');
    show('stage');
    // 고를 게 하나뿐이면 누를 필요 없이 잠깐 보여 주고 바로 들어간다
    if (run.opts.length === 1) { var st0 = run.stage; setTimeout(function () { if (run && state === 'stage' && run.stage === st0) beginStage(0); }, DEMO ? 0 : 1300); }
  }
  function beginStage(i) {
    if (!run || state !== 'stage') return;
    var o = run.opts[i || 0]; if (!o) return;
    run.cur = o.key; run.rollSeed = o.seed; run.mut = o.mut; run.left = run.left.filter(function (k) { return k !== o.key; });
    save.reached = save.reached || {}; save.reached[o.key] = 1; persist();
    start(o.key, false, true);
  }
  var boonPick = [], lastRunLog = '';
  function showBoons() {
    var pool = C.ITEMS.concat(C.BOONS).filter(function (it) { return isOpen(it) && !save.on[it.id] && run.boons.indexOf(it.id) < 0; }), rnd = Sim.mulberry((Date.now() % 9973) + run.stage * 31);
    boonPick = [];
    while (boonPick.length < C.RUN.choices + perk('cards') && pool.length) boonPick.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
    if (!boonPick.length) { run.stage++; showStage(); return; }       // 고를 보상이 다 떨어지면 바로 다음 그릇
    state = 'boon';
    el('b-cards').innerHTML = boonPick.map(function (it, i) { return '<button data-boon="' + i + '"><b>' + it.name + '</b><span>' + it.desc + '</span>' + (it.cost ? '<em>' + it.cost + '</em>' : '') + '</button>'; }).join('');
    el('b-reroll').textContent = run.rerolls > 0 ? '다시 뽑기 (' + run.rerolls + ')' : ''; el('b-reroll').style.display = run.rerolls > 0 ? '' : 'none';
    show('boon');
  }
  function pickBoon(i) { var it = boonPick[i]; if (!it) return; run.boons.push(it.id); run.stage++; showStage(); }
  function runTitle(reached, cleared) {
    var st = run.stats || { burns: 0, coughs: 0, spill: 0, n: 1, chaos: 0, perfect: 0, hot: 0, boss: 0, muts: 0, time: 0, bowls: 0 };
    var v = { burns: st.burns, coughs: st.coughs, spillPct: st.spill / Math.max(1, st.n) * 100, chaos: st.chaos, perfect: st.perfect, hot: st.hot, boss: st.boss, muts: st.muts,
              stage: reached, avgTime: st.bowls ? st.time / st.bowls : 999, bare: run.bare && calcMods().count === 0 };
    for (var i = 0; i < C.TITLES.length; i++) {
      var T = C.TITLES[i], ok = T.test.split('&&').every(function (c) {
        if (c === 'true') return true; if (c === 'bare') return v.bare;
        var m = /^(\w+)(>=|<=)(\d+)$/.exec(c); return m && (m[2] === '>=' ? v[m[1]] >= +m[3] : v[m[1]] <= +m[3]);
      });
      if (ok) return T;
    }
    return C.TITLES[C.TITLES.length - 1];
  }
  function endRun(cleared) {
    cleared = cleared || !!run.cleared;
    var before = unlockList();
    var coins = Math.round((Math.floor(run.total / C.RUN.coinPer) + (cleared ? C.RUN.clearBonus : 0)) * calcMods().coinMul * (1 + 0.1 * perk('coin'))), reached = run.stage + (cleared ? 1 : run.passed ? 1 : 0);
    var best = save.bestRun || { stage: 0, score: 0 }, nb = run.total > best.score;
    goal('first');
    save.coins += coins; save.bestRun = { stage: Math.max(best.stage, reached), score: Math.max(best.score, run.total) }; save.runs = (save.runs || 0) + 1; persist();
    state = 'runend'; unlock();
    el('re-head').textContent = (cleared ? '완주! · ' : '') + reached + '번째 그릇까지';
    el('re-rows').innerHTML = (run.why && !cleared ? row('끝난 까닭', run.why) : '') + row('점수', run.total + (nb ? ' (최고!)' : '')) + row('번 돈', coins + '냥') +
      row('최고 기록', save.bestRun.stage + '번째 · ' + save.bestRun.score + '점') + gotGoals.map(function (g) { return row('도전 과제', g); }).join(''); gotGoals = [];
    var t = runTitle(reached, cleared); save.titles = save.titles || {}; var newT = !save.titles[t.id]; save.titles[t.id] = 1; persist();
    el('re-title').innerHTML = '<span>칭호</span><b>' + t.name + '</b>' + (newT ? '<em>처음!</em>' : '');
    crowd(cleared ? 'clear' : 'fail', 1);
    var fresh = unlockList().filter(function (k) { return before.indexOf(k) < 0; });
    el('re-new').innerHTML = fresh.length ? '<h3>새로 열렸다</h3>' + fresh.map(function (k) { return '<span>' + unlockName(k) + '</span>'; }).join('') : '';
    show('runend'); A.play(cleared ? 'done' : 'buy');
    lastRunLog = run.log.join(' ');
    var st = run.stats || {};
    testLog = ['후루룩 기록', new Date().toLocaleString('ko-KR'), (save.runs || 0) + '번째 판', (cleared ? '완주 ' : '') + reached + '번째 그릇까지 · ' + run.total + '점',
      run.why && !cleared ? '끝난 까닭: ' + run.why : '', '그릇별: ' + lastRunLog, '보상: ' + (run.boons.join(',') || '없음'), '물건 ' + calcMods().count + '개',
      '데임 ' + (st.burns || 0) + ' · 사레 ' + (st.coughs || 0) + ' · 돌발 ' + (st.chaos || 0) + ' · 완벽 ' + (st.perfect || 0) + ' · 그릇 평균 ' + (st.bowls ? Math.round(st.time / st.bowls) + '초' : '-'),
      '화면 ' + innerWidth + 'x' + innerHeight].filter(Boolean).join(String.fromCharCode(10));
    var cb = document.querySelector('#runend .re-copy'); if (cb) cb.textContent = '기록 복사';
    run = null;
  }
  var testLog = '';
  function copyRunLog(b) {
    var done = function () { b.textContent = '복사했다'; };
    try { navigator.clipboard.writeText(testLog).then(done, fallback); } catch (e) { fallback(); }
    function fallback() { var t = document.createElement('textarea'); t.value = testLog; document.body.appendChild(t); t.select(); try { document.execCommand('copy'); done(); } catch (e) {} t.remove(); }
  }
  function leaveResult(wantAgain) {
    if (TEST) { testRestart(); return; }
    if (run) {
      if (wantAgain && run.passed) { if (run.stage === C.RUN.quota.length - 1) { run.cleared = true; goal('clear'); } showBoons(); }
      else endRun(false);
      return;
    }
    var E = !ev && !DEMO && pendingInvite();
    if (E) { showInvite(E); return; }
    if (wantAgain && !ev) start(levelKey); else menu();
  }
  addEventListener('mousemove', function (e) {
    if (!target) return;
    if (locked) {
      target.nx = Math.max(-0.96, Math.min(0.96, target.nx + e.movementX / innerWidth * 2));
      target.ny = Math.max(-0.96, Math.min(0.96, target.ny - e.movementY / innerHeight * 2));
    } else { target.nx = e.clientX / innerWidth * 2 - 1; target.ny = 1 - e.clientY / innerHeight * 2; }
  });
  addEventListener('wheel', function (e) { if (state !== 'play') return; var up = e.deltaY < 0;      // 지금 높이에서부터 센다: 바닥에 닿은 뒤 굴린 칸이 쌓여 올릴 때 헛돌지 않게
    hand.yT = (up ? Math.max(hand.yT, hand.y) : Math.min(hand.yT, hand.y)) + (up ? 1 : -1) * C.HAND.wheel; }, { passive: true });
  // 곁들임: 단무지는 혀와 목을 조금 달래고, 물(가게에서 산 경우)은 화상과 목메임을 바로 가라앉힌다
  function eatPickle() {
    if (pickles <= 0) { if (!DEMO) toast('단무지 없음'); return; }
    var P = C.SIDE.pickle; pickles--; burn = Math.max(0, burn - P.burn);
    R.pickles(pickles); A.play('crunch'); toast('아삭'); say('pickle');
    if (mods.pickleHot) { pickleBoost = true; bubble('다음 한 입 뜨끈 2배'); }
  }
  // 국물 한 모금(3): 목이 풀리고 맛이 오른다. 뜨거우면 덴다.
  function sipBroth() {
    if (sip || stun > 0) return;
    if (sipsLeft <= 0) { if (!DEMO) toast(level.type === 'pasta' ? '국물 없음' : '국물 다 마심'); return; }
    sip = { t: 0 }; A.play('gulp');
  }
  function endSip() {
    var B = C.BROTH; sip = null; sipsLeft--;
    throat = Math.max(0, throat - B.throat);
    if (danger && danger.kind === 'choke') throat = 0;                   // 목이 막혔을 때 국물로도 넘긴다
    if (brothNow > B.burnFrom) burn += (brothNow - B.burnFrom) * B.burnPer;
    else if (level.cold) burn = Math.max(0, burn - 0.3);                  // 찬 국물은 혀를 식힌다
    tasteSum += B.taste * tasteOf(brothNow); tasteN += B.taste;
    R.brothLevel((C.BROTH.sips - sipsLeft) * B.drop);
    if (!DEMO) { toast(brothNow > B.burnFrom ? '앗, 국물 뜨거!' : '캬아'); say(brothNow > B.burnFrom ? 'brothHot' : 'broth'); }
  }
  // 얼음 한 조각(4): 입 앞 면을 한 번에 식힌다. 입 앞에 면이 없으면 쓰지 않은 것으로 친다.
  function useIce() {
    if (!mods.ice) return;
    if (iceLeft <= 0) { toast('얼음 다 썼다'); return; }
    var M = S.mouth, r = M.pullR * C.ICE.reach, n = 0;
    for (var i = 0; i < S.n; i++) {
      if (!S.active[i]) continue;
      var a = i * 3, dx = S.x[a] - M.x, dy = S.x[a + 1] - M.y, dz = S.x[a + 2] - M.z;
      if (dx * dx + dy * dy + dz * dz < r * r) { S.temp[i] = Math.max(C.HEAT.ambient, S.temp[i] - C.ICE.drop); n++; }
    }
    if (!n) { toast('입 앞에 면이 없다'); return; }
    iceLeft--; A.play('crunch'); toast('얼음! ' + iceLeft + '개 남음');
  }
  function zoneBase() { return mods.wide * C.HAND.catchZone * (tool === 'fork' ? 1 : C.TOOLS[toolKey].zone); }
  var iceLeft = 0, pickleBoost = false, toolKey = 'sticks';
  function drink() {
    if (!mods.water) { if (!DEMO) toast('물 없음'); return; }
    if (sips <= 0) { if (!DEMO) toast('물 다 마심'); return; }
    sips--; burn = 0; throat = 0;
    R.water(sips / mods.water); A.play('gulp'); toast('물 한 모금');
  }
  function near(o) { return Math.hypot(aimRaw[0] - o.x, aimRaw[1] - o.z) < o.r; }
  addEventListener('mousedown', function (e) {
    if (state !== 'play') return;
    if (introT > 0) { introT = 0; return; }
    if (chaos && chaos.id === 'phone') { chaos.hang = true; return; }
    if (e.button === 2) { if (isB) { cutSlurp(); return; } btnR = true; return; }
    if (e.button !== 0) return;
    if (!DEMO && near(C.SIDE.pickle)) { eatPickle(); return; }       // 고리를 단무지 접시나 물잔에 대고 누르면 먹고 마신다
    if (!DEMO && near(C.SIDE.water)) { drink(); return; }
    if (tool === 'fork') btnL = true; else gripOn = !gripOn;
  });
  addEventListener('mouseup', function (e) { if (e.button === 0) btnL = false; if (e.button === 2) btnR = false; });
  addEventListener('contextmenu', function (e) { e.preventDefault(); });
  addEventListener('blur', function () { keys = {}; btnL = btnR = false; if (state === 'play' && !DEMO) { state = 'pause'; show('pause'); } });
  addEventListener('keydown', function (e) {
    if (e.code === 'Space' || e.code === 'Tab') e.preventDefault();
    keys[e.code] = true;
    if (e.code === 'KeyH') el('help').classList.toggle('hide');
    if (e.code === 'Escape' || e.code === 'KeyP') {
      if (state === 'play') { state = 'pause'; show('pause'); unlock(); } else if (state === 'pause' && e.code === 'KeyP') resume();
    }
    if (e.code === 'KeyR' && state === 'result') leaveResult(true); else if (e.code === 'KeyR' && state === 'pause' && !run) start(levelKey, !!ev);
    if (e.code === 'KeyM' && state === 'result') leaveResult(false); else if (e.code === 'KeyM' && state === 'pause') { if (run) { run.why = '그만뒀다'; endRun(false); } else menu(); }
    if ((e.code === 'Enter' || e.code === 'Space' || e.code === 'Digit1') && state === 'stage') beginStage(0); else if (e.code === 'Digit2' && state === 'stage') beginStage(1);
    if (e.code === 'Digit1' && state === 'play') eatPickle(); if (e.code === 'Digit2' && state === 'play') drink(); if (e.code === 'Digit3' && state === 'play') sipBroth(); if (e.code === 'Digit4' && state === 'play') useIce();
  });
  addEventListener('keyup', function (e) { keys[e.code] = false; });
  el('result').addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; if (TEST && b.dataset.act === 'copy') { testCopy(b); return; } leaveResult(b.dataset.act === 'again'); });

  // ---------- 프레임 ----------
  var last = 0, acc = 0;
  // 느린 기기: 먹는 중 프레임이 slowMs 보다 오래 걸리는 상태가 slowFor 초 이어지면 화면 품질을 한 단계 내린다(?q= 로 고정하면 안 바꾼다)
  var slowEma = 16, slowT = 0, QA = { slowMs: 26, slowFor: 2.5 };
  function watchSpeed(ms) {
    if (q.get('q') !== null || DEMO || R.quality >= 2 || document.hidden) return;
    slowEma += (Math.min(ms, 100) - slowEma) * 0.1;      // 한 번 크게 끊긴 프레임(셰이더 준비 등)이 혼자 판정을 좌우하지 않게 100ms 로 자른다
    slowT = slowEma > QA.slowMs ? slowT + Math.min(ms, 250) / 1000 : 0;      // 실제로 흐른 시간으로 센다(게임 dt 는 0.05 로 잘려 느린 기기일수록 늦게 걸렸다)
    if (slowT > QA.slowFor) {
      slowT = 0; slowEma = 16; R.setQuality(R.quality + 1);
      try { localStorage.setItem('wtf.q', String(R.quality)); } catch (e) {}
      toast(R.quality === 1 ? '화면 품질을 조금 낮췄다' : '화면 품질을 낮췄다');
    }
  }
  function frame(now) {
    var dt = Math.min(0.05, (now - last) / 1000);
    if (state === 'play' && introT <= 0) watchSpeed(now - last);
    last = now;
    if (state === 'play' && introT > 0) {          // 시작 연출: 등 뒤에서 보다가 그 사람의 눈으로 들어간다. 그동안 시계는 멈춰 있다.
      var I = C.HEAD.intro, p = 1 - Math.max(0, Math.min(1, introT / I.fly)); p = p * p * (3 - 2 * p);
      introT -= dt; t += dt; driveHead(0);
      var cp = R.cam.position, ex = cp.x, ey = cp.y, ez = cp.z;
      cp.set(I.from[0] + (ex - I.from[0]) * p, I.from[1] + (ey - I.from[1]) * p, I.from[2] + (ez - I.from[2]) * p);
      R.cam.lookAt(0, 0.04 + 0.16 * (1 - p), 0); R.cam.updateMatrixWorld(); R.personK = 1 - p; R.aim = null;
      document.body.classList.toggle('intro', introT > 0.25);
      if (keys.Space) introT = 0;
    } else if (state === 'play' && !FAST) {
      R.personK = 0; document.body.classList.remove('intro');
      acc += dt; var n = 0;
      while (acc >= DT && n < 2) { tick(); acc -= DT; n++; if (state !== 'play') break; }
      if (acc > DT) acc = 0;          // 느린 기기에서는 따라잡지 않고 게임이 느려진다
    } else if (state !== 'play') { t += dt; driveHead(dt); }
    if (sayT > 0) { sayT -= dt; if (sayT <= 0) el('say').classList.remove('show'); }
    if (biteT > 0) { biteT -= dt; if (biteT <= 0) el('bite').classList.remove('show'); }
    if (toastT > 0) { toastT -= dt; if (toastT <= 0) el('toast').classList.remove('show'); }
    A.frame(state === 'play' ? eatSmooth : 0, state === 'play' ? S.mouth.blow : 0, t);
    R.frame(S, lastHand, t, state === 'play' && stun > 0 ? Math.min(1, stun) : 0);
    R.pip = C.ART.pip && state === 'play' && introT <= 0 && !!S && (hand.y > level.broth + 0.085 || S.mouth.suck || S.mouth.blow > 0 || eatSmooth > 0.15);
    document.body.classList.toggle('pip', !!R.pip);
    if (R.splash) { if (state === 'play' && t - plopT > 0.12) { A.play('plop'); plopT = t; } R.splash = 0; }
    if (state === 'play' && frames % 3 === 0) hud();
    requestAnimationFrame(frame);
  }

  var soggyWarned = false, sayT = 0;
  // 말하고, 말한 글자를 입 위 말풍선에 잠깐 띄운다
  function bubble(t) { if (DEMO) return; var e = el('say'); e.textContent = t; e.classList.add('show'); sayT = 1.4; }
  function say(kind) { var t = A.say(kind); if (t && !DEMO) { var e = el('say'); e.textContent = t; e.classList.add('show'); sayT = 1.1 + t.length * 0.06; } }
  var holdH = 0, holdY = 0, sip = null, sipsLeft = 0;
  var gripOn = false, hadCatch = false, emptyT = 0, pickles = 0, sips = 0, aimRaw = [0, 0];
  var boilAdd = 0;
  var mut = null, forced = false;
  // ---------- 구경꾼 채팅 ----------
  var chatT = 0;
  function crowd(kind, p) {
    if (DEMO || !save.crowd || Math.random() > (p == null ? 0.8 : p)) return;
    var L = C.CROWD.lines[kind]; if (!L) return;
    var box = el('chat'), d = document.createElement('div'), nm = C.CROWD.names[Math.floor(Math.random() * C.CROWD.names.length)];
    d.innerHTML = '<b>' + nm + '</b> ' + L[Math.floor(Math.random() * L.length)];
    box.appendChild(d); while (box.children.length > 6) box.removeChild(box.firstChild);
    chatT = 0;
  }
  var hotPts = 0, chaos = null, nextChaos = 1e9, chaosN = 0, chaosPts = 0;
  var bite = null, bites = [0, 0, 0], combo = 0, bestCombo = 0, coach = -1, coachT = 0, coachX = 0, coachE = 0;
  var danger = null, failWhy = null, endWhy = null, roll = null, FL = C.FAIL;
  var idleSuck = 0, ev = null, throat = 0, chokes = 0, timedOut = false;
  var hist = [], plopT = 0, caught = false, introT = 0, brothNow = 0, tasteSum = 0, tasteN = 0, locked = false, aim = [0, 0, 0];
  // ---------- B: 후~ 후루룩 끊기 ----------
  var lung = 0.5, slurp = { cm: 0, h: 0, n: 0, idle: 0 }, slurpStats = { n: 0, cuts: 0, over: 0, best: 0, full: 0, lungSum: 0, score: 0 };
  function slurpPts(s, boost) { var heat = (s.n ? s.h / s.n : 0) * (boost ? 2 : 1); return Math.round(s.cm * (1 + heat) * (1 + s.cm / C.SLURP.lenK)); }
  // 입에 들어가고 있는 면 토막의 남은 길이(cm): 마지막으로 먹은 마디 옆에 붙어 있는 마디 수
  function tailCm() {
    var i = S.lastEat, best = 0, k, c, st;
    if (i == null) return 0; st = (i / S.nodes) | 0;
    k = i + 1; c = 0; if (k < S.n && S.active[k] && ((k / S.nodes) | 0) === st) { c = 1; while (S.seg[k] && k + 1 < S.n && S.active[k + 1]) { k++; c++; } } best = c;
    k = i - 1; c = 0; if (k >= 0 && S.active[k] && ((k / S.nodes) | 0) === st) { c = 1; while (k > 0 && S.seg[k - 1] && S.active[k - 1]) { k--; c++; } } if (c > best) best = c;
    return best * C.SLURP.segCm;
  }
  function slurpStep(ate, avgT, M) {
    var SL = C.SLURP;
    var hk = hotK(avgT); if (mods.lava && avgT > C.HEAT.burnTemp) hk = 2;      // 용암 면치기: 데는 온도 위도 점수
    if (ate > 0 && M.suck) { slurp.cm += ate * SL.segCm; slurp.h += hk * ate; slurp.n += ate; slurp.idle = 0; }
    if (M.suck) lung += (mouthTemp > 0 ? SL.suck : SL.idle) * DT + (ate > 0 ? ate * SL.segCm * SL.perCm : 0);
    else if (M.blow && stun <= 0) lung = Math.max(0, lung - SL.blow * DT);
    else if (!slurp.cm) lung += (SL.lungStart - lung) * SL.rest * DT;          // 가만있으면 보통 숨으로 돌아온다
    if (slurp.cm > 0) {
      if (lung >= 1) { slurpCough(); return; }
      if (ate > 0 && slurp.cm >= SL.minCm && tailCm() === 0) { bankSlurp(true); return; }      // 면 끝까지 다 빨았다
      if (mouthTemp === 0 && S.pinned === 0) { slurp.idle += DT; if (slurp.idle > SL.lostAfter) bankSlurp(false); }      // 문 면이 없어졌으면 먹은 만큼 확정
    } else if (lung > 1) lung = 1;
  }
  function slurpCough() {
    var SL = C.SLURP, lost = slurp.cm; slurpStats.over++; coughs++;
    slurp = { cm: 0, h: 0, n: 0, idle: 0 }; stun = SL.coughStun; stunKind = 'cough'; lung = SL.coughLung;
    if (!DEMO) { toast('콜록! ' + Math.round(lost) + 'cm 날아갔다'); A.play('cough'); say('cough'); }
  }
  function bankSlurp(full) {
    var pts = slurpPts(slurp, pickleBoost); pickleBoost = false; if (full) pts = Math.round(pts * (1 + C.SLURP.fullBonus));
    slurpStats.score += pts; slurpStats.n++; if (full) slurpStats.full++; if (slurp.cm > slurpStats.best) slurpStats.best = slurp.cm;
    if (!DEMO) { var be = el('bite'); be.textContent = (full ? '완면! ' : '') + '+' + pts + ' · ' + slurp.cm.toFixed(0) + 'cm'; be.className = 'hud r' + (full ? 2 : 1) + ' show'; biteT = 1.3; if (full) A.play('perfect'); }
    slurp = { cm: 0, h: 0, n: 0, idle: 0 };
  }
  function cutSlurp() {
    if (state !== 'play' || !slurp.cm || stun > 0) return;
    slurpStats.cuts++; slurpStats.lungSum += lung; A.play('cut'); bankSlurp(false);
  }
  // ---------- 사람 시험 기록 ----------
  // 기기 안(localStorage wtf.test)에 시도마다 한 줄씩 쌓는다. 결과 화면의 "기록 복사"가 전부를 표로 복사한다.
  var testN = 0, testT = { grip: null, eat: null }, testShown = 0;
  function testLoad() { try { return JSON.parse(localStorage.getItem('wtf.test') || '[]'); } catch (e) { return []; } }
  function testSave(L) { try { localStorage.setItem('wtf.test', JSON.stringify(L)); } catch (e) {} }
  var TEST_COLS = ['p', 'v', 'tool', 'boons', 'n', 'at', 'grip', 'eat', 'end', 'dur', 'eaten', 'spill', 'burns', 'coughs', 'chokes', 'restart', 'perfect', 'good', 'meh', 'score', 'slurps', 'cuts', 'over', 'full', 'best', 'lungCut'];
  function testEnd(sc) {
    var L = testLoad(), f1 = function (v) { return v == null ? null : +v.toFixed(1); };
    testN++;
    var r = { p: q.get('p') || '-', v: TEST, tool: toolKey + (q.get('hand') === 'steady' ? '+steady' : ''), boons: q.get('boons') || '', n: testN, at: new Date().toISOString().slice(0, 19), grip: f1(testT.grip), eat: f1(testT.eat), end: failWhy || endWhy || 'clear',
              dur: f1(time), eaten: Math.round(S.eaten / S.n * 100), spill: Math.round(sc.spillPct), burns: burns, coughs: coughs, chokes: chokes, restart: null };
    if (isB) Object.assign(r, { score: slurpStats.score, slurps: slurpStats.n, cuts: slurpStats.cuts, over: slurpStats.over, full: slurpStats.full, best: f1(slurpStats.best), lungCut: slurpStats.cuts ? +(slurpStats.lungSum / slurpStats.cuts).toFixed(2) : null });
    else Object.assign(r, { perfect: bites[2], good: bites[1], meh: bites[0] });
    L.push(r); testSave(L); testShown = performance.now();
    el('r-kicker').textContent = '라면 · ' + testN + '번째';
    el('r-grade').textContent = sc.fail ? '꽝' : '완식'; el('r-grade').classList.add('word');
    el('r-total').textContent = clock(time);
    el('r-rows').innerHTML = (sc.fail ? row('끝난 까닭', WHY[failWhy][0]) : '') + row('먹은 양', r.eaten + '%') +
      (isB ? row('점수', r.score) + row('최장 면치기', r.best + 'cm') + (r.full ? row('완면', r.full + '번') : '') + (r.over ? row('뿜음', r.over + '번') : '')
           : row('한 입', '완벽 ' + bites[2] + ' · 좋다 ' + bites[1]) + (coughs ? row('사레', coughs + '번') : '')) +
      (burns ? row('데임', burns + '번') : '') + (chokes ? row('목 막힘', chokes + '번') : '');
    var acts = el('result').querySelectorAll('.acts button');
    acts[0].textContent = '다시 (R)'; acts[1].textContent = '기록 복사'; acts[1].dataset.act = 'copy';
    show('result'); unlock();
  }
  function testRestart() {
    var L = testLoad(), last = L[L.length - 1];
    if (last && last.restart == null && testShown) { last.restart = +((performance.now() - testShown) / 1000).toFixed(1); testSave(L); }
    start('ramen');
  }
  function testCopy(b) {
    var L = testLoad(), txt = TEST_COLS.join('\t') + '\n' + L.map(function (r) { return TEST_COLS.map(function (c) { return r[c] == null ? '' : r[c]; }).join('\t'); }).join('\n');
    var done = function () { b.textContent = '복사했다 (' + L.length + '줄)'; };
    try { navigator.clipboard.writeText(txt).then(done, function () { fallback(); }); } catch (e) { fallback(); }
    function fallback() { var ta = document.createElement('textarea'); ta.value = txt; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (e) {} ta.remove(); done(); }
  }
  WTF.debug = function () {
    if (hist.length < Math.floor(time / 60) + 1) hist.push(S.eaten);
    return { level: levelKey, hist: hist, state: state, time: +time.toFixed(1), eaten: S.eaten, spilled: spilled, n: S.n, burns: burns, coughs: coughs,
             cuts: S.cuts, hot: hotPts, bites: bites.join('/'), bl: biteLog.slice(0, 8).join(' '), why: failWhy || '', tags: roll ? roll.tags.join('/') : '', pinned: S.pinned, force: +hand.force.toFixed(2), total: state === 'result' ? clock(score().total) : '', grade: state === 'result' ? score().grade : '' };
  };

  function boot() {
    var c = document.createElement('canvas');
    if (!root.THREE || !(c.getContext('webgl2') || c.getContext('webgl'))) { el('fatal').classList.add('show'); return; }
    load(); A.setMusic(!!save.music);
    if (q.get('items') === 'all') C.ITEMS.forEach(function (it) { save.on[it.id] = 1; });
    else if (DEMO && q.get('items') === 'best') { save.on = {}; (C.LEVELS[q.get('level')] || C.LEVELS.ramen).tips.forEach(function (id) { save.on[id] = 1; }); }      // 그 그릇에 어울리는 네 가지
    else if (DEMO) { save.on = {}; (q.get('items') || '').split(',').forEach(function (id) { if (id && id !== 'none') save.on[id] = 1; }); }   // items=grip,band 처럼 골라 켤 수 있다
    A.setVoice(!!save.voice && !DEMO);
    R.init();
    var qs = q.get('q'), qsave = null; try { qsave = localStorage.getItem('wtf.q'); } catch (e) {}
    R.setQuality(qs !== null ? +qs : qsave !== null ? +qsave : 0);
    if (TEST) { save.on = {}; save.perks = {}; save.crowd = 0; document.querySelector('#body .pair span').textContent = isB ? '폐' : '숨'; document.body.classList.add('test'); }
    var lv = TEST ? 'ramen' : C.LEVELS[q.get('level')] ? q.get('level') : 'ramen';
    if (q.get('event')) { ev = C.EVENTS.filter(function (x) { return x.id === q.get('event'); })[0] || null; if (ev) lv = ev.level; }
    newGame(lv);
    if (TEST) { state = 'pause'; el('pause').querySelector('h2').textContent = '라면 한 그릇'; el('pause').querySelector('p').textContent = '클릭하면 시작'; el('pause').querySelector('.keys-line').textContent = ''; show('pause'); }
    else if (DEMO || q.has('auto')) { state = 'play'; show(null); } else menu();
    if (q.get('perks')) { save.perks = {}; q.get('perks').split(',').forEach(function (p) { var kv = p.split(':'); save.perks[kv[0]] = +kv[1] || 1; }); }
    if (DEMO && q.has('run')) { run = newRun(); showStage(); }
    if (q.has('stageview')) { run = newRun(); run.stage = +q.get('stageview') || 2; run.total = 460; run.boons = ['grip', 'slow']; run.left = ['somen', 'kalguksu', 'pasta', 'naeng', 'himokawa']; showStage(); }
    if (q.has('boonview')) { run = { stage: 1, total: 300, boons: [], log: [], passed: true }; showBoons(); if (q.get('boonview')) { boonPick = q.get('boonview').split(',').map(boonById); el('b-cards').innerHTML = boonPick.map(function (it, i) { return '<button data-boon="' + i + '"><b>' + it.name + '</b><span>' + it.desc + '</span>' + (it.cost ? '<em>' + it.cost + '</em>' : '') + '</button>'; }).join(''); } }
    if (q.get('reach')) { save.bestRun = { stage: +q.get('reach'), score: 0 }; save.runs = 1; save.coins = +q.get('coins') || 0; drawMenu(); }      // 화면 확인용
    if (q.has('runendview')) { run = newRun(); run.stage = 2; run.total = 400; run.why = '목표 점수 미달'; endRun(false); }
    if (q.get('invite')) showInvite(C.EVENTS.filter(function (x) { return x.id === q.get('invite'); })[0] || C.EVENTS[0]);
    requestAnimationFrame(function (now) { last = now; frame(now); });
    if (q.has('bench')) {             // 그리기 비용 측정: 면 갱신 + 장면 + 후처리. 프레임마다 GPU 완료를 기다린다.
      var gl = document.querySelector('canvas').getContext('webgl2'), ts = [], sim = [], t0, k;
      for (k = 0; k < 200; k++) { t0 = performance.now(); tick(); sim.push(performance.now() - t0); }
      for (k = 0; k < 140; k++) { t0 = performance.now(); R.frame(S, lastHand, t + k / 60, 0); gl.finish(); ts.push(performance.now() - t0); }
      ts = ts.slice(20).sort(function (a, b) { return a - b; }); sim.sort(function (a, b) { return a - b; });
      var ext = gl.getExtension('WEBGL_debug_renderer_info');
      document.title = 'BENCH q' + R.quality + ' ' + innerWidth + 'x' + innerHeight + ' draw_avg=' + (ts.reduce(function (a, b) { return a + b; }) / ts.length).toFixed(2) + ' draw_p95=' + ts[113].toFixed(2) +
        ' sim_med=' + sim[100].toFixed(2) + ' sim_p95=' + sim[190].toFixed(2) + ' | ' + (ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '?');
      return;
    }
    if (q.has('chattest')) { state = 'play'; show(null); ['start', 'burn', 'cough', 'chaos', 'perfect', 'spill'].forEach(function (k) { crowd(k, 1); }); hud(); return; }
    if (q.has('saytest')) { A.init(); state = 'play'; show(null); say(q.get('saytest')); hud(); return; }      // 말풍선 모양 확인용
    if (q.has('selftest')) {          // 사람 입력 흉내: 커서·휠·버튼 이벤트를 실제 처리 경로로 넣고 한 입을 먹어 본다 (?auto&selftest)
      var W = innerWidth, H = innerHeight, log = [], d = WTF.debug;
      var mm = function (x, y) { dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y })); };
      var wh = function (v) { dispatchEvent(new WheelEvent('wheel', { deltaY: v })); };
      var key = function (c, on) { dispatchEvent(new KeyboardEvent(on ? 'keydown' : 'keyup', { code: c })); };
      var runFor = function (sec) { for (var i = 0; i < sec * 60; i++) tick(); };
      var sx = +q.get('sx') || 0.5, sy = +q.get('sy') || 0.5, dip = q.has('dip') ? +q.get('dip') : 16;
      key('KeyQ', true); runFor(1.4); key('KeyQ', false); runFor(0.2);
      log.push('yT=' + hand.yT + ' fl=' + toolFloor(hand.x, hand.z).toFixed(3) + ' fa=' + floorAt(hand.x, hand.z).toFixed(3) + ' yaw=' + hand.yaw); log.push('down y=' + hand.y.toFixed(3) + ' x=' + hand.x.toFixed(3) + ' z=' + hand.z.toFixed(3) + ' between=' + S.between);
      dispatchEvent(new MouseEvent('mousedown', { button: 0 })); runFor(0.9);
      log.push('grip pinned=' + S.pinned + ' force=' + hand.force.toFixed(2));
      key('KeyE', true); runFor(1.9); key('KeyE', false);
      runFor(0.8); log.push('lift pinned=' + S.pinned + ' y=' + hand.y.toFixed(3) + ' z=' + hand.z.toFixed(3) + ' mouth=' + S.mouth.y.toFixed(3) + ',' + S.mouth.z.toFixed(3) + ' temp=' + Math.round(mouthTemp));
      key('KeyF', true); runFor(1.0); key('KeyF', false); key('Space', true); runFor(2.5); key('Space', false);
      runFor(1.2); log.push('rest y=' + hand.y.toFixed(3) + ' grip=' + gripOn);
      var th0 = throat, sl0 = sipsLeft; key('Digit3', true); key('Digit3', false); runFor(1.2); log.push('sip ' + sl0 + '->' + sipsLeft + ' throat ' + th0.toFixed(2) + '->' + throat.toFixed(2) + ' burn=' + burn.toFixed(2));
      log.push('eat eaten=' + S.eaten + ' pinned=' + S.pinned + ' burns=' + burns + ' spilled=' + spilled + ' cuts=' + S.cuts);
      dispatchEvent(new MouseEvent('mouseup', { button: 0 })); runFor(0.3); hud(); R.frame(S, lastHand, t, 0);
      document.title = log.join(' | '); document.body.setAttribute('data-done', '1'); return;
    }
    if (FAST) (function pump() {      // 화면 주사율을 기다리지 않고 규칙만 빠르게 돌린다
      if (run) {               // ?run: 봇이 한 판을 끝까지 돈다(보상은 첫째 것을 고른다)
        if (run.stage >= (+q.get('maxstage') || 9) && state === 'stage') { run.why = '봇 측정 끝'; endRun(false); }
        try { if (state === 'stage') beginStage(0); else if (state === 'result') leaveResult(true); else if (state === 'boon') pickBoon(Math.max(0, boonPick.findIndex(function (b) { return !b.cost; }))); } catch (err) { document.title = 'ERR ' + err.message + ' @ ' + String(err.stack).slice(0, 300); return; }
        if (!run) { document.title = 'RUNEND ' + lastRunLog + ' | ' + el('re-rows').textContent; document.body.setAttribute('data-done', '1'); return; }
      }
      for (var i = 0; i < 20 && state === 'play'; i++) tick();
      document.title = JSON.stringify(WTF.debug());
      if (run && state !== 'runend') document.title = JSON.stringify({ run: run.log.join(' '), total: run.total, stage: run.stage, state: state });
      if ((state === 'play' && time < (+q.get('stop') || 900)) || (run && state !== 'runend' && state !== 'play') || (run && state === 'play' && time < (+q.get('stop') || 1e9))) setTimeout(pump, 2);
      else {
        // 멈춘 시점에서 몇십 프레임은 화면까지 같이 돌린다: 방울처럼 그리기 쪽에서만 움직이는 것을 캡처로 확인하려고.
        for (var k = 0; k < 45 && state === 'play'; k++) { tick(); R.frame(S, lastHand, t, 0); }
        if (state === 'play') hud();
        if (q.has('rdbg')) document.title = JSON.stringify(R.dbg);
        if (q.has('hdbg')) document.title = JSON.stringify({ P: lastHand.P, D: lastHand.D, yaw: hand.yaw, cam: R.cam.position.toArray(), stick: R.stickDbg && R.stickDbg() });
        document.body.setAttribute('data-done', '1');
      }
    })();
  }
  boot();
})(this);
