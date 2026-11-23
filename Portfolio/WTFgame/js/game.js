// 입력, 머리와 손, 화상·숨, 판정, 차림표·가게·저장, 프레임.
(function (root) {
  'use strict';
  var WTF = root.WTF, C = WTF.Content, Sim = WTF.Sim, R = WTF.Render, A = WTF.Audio;
  var q = new URLSearchParams(location.search), DEMO = q.has('demo'), FAST = q.get('demo') === 'fast';
  var DT = 1 / 60;
  function el(id) { return document.getElementById(id); }

  var state = 'boot', S, levelKey, level, type, tool, mods, gapOpen, forceMax, time = 0, t = 0, frames = 0;
  var hand, target, head, keys = {}, btnL = false, btnR = false, lastHand;
  var breath, burn, stun, stunKind = '', burns, coughs, spilled, spillT, mouthTemp, lastCuts, eatSmooth;
  var mouthW = new THREE.Vector3(), dirW = new THREE.Vector3(), tmp = new THREE.Vector3();

  // ---------- 저장 ----------
  var save = { coins: 0, owned: {}, on: {}, best: {}, pure: {}, cleared: {}, music: 1 };
  function load() { try { var j = JSON.parse(localStorage.getItem('wtf.save') || 'null'); if (j) for (var k in save) if (j[k] != null) save[k] = j[k]; } catch (e) {} }
  function persist() { if (DEMO) return; try { localStorage.setItem('wtf.save', JSON.stringify(save)); } catch (e) {} }

  function calcMods() {
    var m = { mu: 1, tremor: 1, steady: 0, breakN: 1, air: 1, mouth: 1, rate: 1, breath: 1, noSpill: 0, wide: 1, span: 1, power: 1, count: 0 };
    C.ITEMS.forEach(function (it) {
      if (!save.on[it.id]) return; m.count++;
      for (var k in it.mod) { if (k === 'steady' || k === 'noSpill') m[k] = 1; else m[k] *= it.mod[k]; }
    });
    return m;
  }

  function newGame(key) {
    levelKey = key; level = C.LEVELS[key]; mods = calcMods(); tool = level.tool;
    type = Object.assign({}, C.NOODLES[level.type]); type.breakN *= mods.breakN;
    var T = tool === 'fork' ? C.FORK : C.STICK;
    S = Sim.create({ type: type, bowl: { R: C.BOWL.R, rim: C.BOWL.rim, broth: level.broth }, stick: { len: T.len, r: T.r },
                     strands: level.strands, nodes: level.nodes, substeps: 8,
                     startTemp: level.brothTemp, burnTemp: C.HEAT.burnTemp, eatRate: C.MOUTH.rate * mods.rate });
    S.muMul = mods.mu; S.zoneMul = mods.wide; S.gapMax = C.HAND.gapOpen * mods.span * 1.5;   // 다발은 손 너비의 1.5배까지 밀어 벌린다 R.wide = mods.wide; R.span = tool === 'fork' ? mods.span : 1;
    gapOpen = C.HAND.gapOpen * mods.span; forceMax = C.HAND.forceMax * mods.power;
    S.mouth.pullR = C.MOUTH.pullR * mods.mouth; S.mouth.eatR = C.MOUTH.eatR * mods.mouth; S.mouth.pull = C.MOUTH.pull;
    Sim.dropIntoBowl(S, 7);
    for (var f = 0; f < 200; f++) Sim.step(S, DT, null);     // 그릇에 가라앉힌 채로 시작한다
    R.setLevel(level); R.buildNoodles(S);
    hand = { x: 0.06, y: 0.20, z: 0.10, vx: 0, vy: 0, vz: 0, yaw: 0, roll: 0, wind: 0, gap: gapOpen, force: 0 };
    target = { x: 0.06, z: 0.10 };
    head = { u: 0, uT: 0, x: 0, xT: 0 };
    breath = 1; burn = 0; stun = 0; burns = 0; coughs = 0; spilled = 0; mouthTemp = 0; lastCuts = 0; eatSmooth = 0;
    spillT = new Float32Array(S.n); time = 0; frames = 0; S.handPrev = null; btnL = btnR = false;
    bot.ph = 0; bot.f = 0; bot.x = 0; bot.z = 0; bot.tries = 0;
    lastHand = driveTool(DT, false, false, 0);
    var fk = tool === 'fork';
    el('l-force').textContent = fk ? '감은 힘' : '조임력';
    el('k-qe').textContent = fk ? '포크 돌려 감기' : '손목 돌리기';
    el('k-l').textContent = fk ? '감은 면 털어내기' : '누르는 동안 세게 조인다';
    el('k-r').textContent = fk ? '쓰지 않음' : '누르는 동안 푼다 (다 풀면 벌어진다)';
  }

  // ---------- 머리와 입 ----------
  function driveHead(dt) {
    var H = C.HEAD, cam = R.cam;
    if (state === 'play' && !DEMO) {
      head.uT = Math.max(0, Math.min(1, head.uT + ((keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0)) * H.leanRate * dt));
      head.xT = Math.max(-H.sideMax, Math.min(H.sideMax, head.xT + ((keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0)) * H.sideRate * dt));
    }
    var k = Math.min(1, H.smooth * dt);
    head.u += (head.uT - head.u) * k; head.x += (head.xT - head.x) * k;
    var u = head.u, sh = stun > 0 ? 0.006 * Math.min(1, stun) : 0;
    cam.position.set(H.up[0] + (H.close[0] - H.up[0]) * u + head.x + (Math.random() - 0.5) * sh,
                     H.up[1] + (H.close[1] - H.up[1]) * u + (Math.random() - 0.5) * sh,
                     H.up[2] + (H.close[2] - H.up[2]) * u);
    cam.lookAt(head.x * 0.5, 0.04, 0); cam.updateMatrixWorld();
    mouthW.set(H.mouthLocal[0], H.mouthLocal[1], H.mouthLocal[2]).applyMatrix4(cam.matrixWorld);
    cam.getWorldDirection(dirW);
    var M = S.mouth; M.x = mouthW.x; M.y = mouthW.y; M.z = mouthW.z; M.dx = dirW.x; M.dy = dirW.y; M.dz = dirW.z;
  }

  // ---------- 손 ----------
  function floorAt(x, z) {            // 도구 끝이 내려갈 수 있는 가장 낮은 높이
    var B = C.BOWL, r2 = x * x + z * z, lim = B.R * 0.955;
    if (r2 < lim * lim) return B.R - Math.sqrt(B.R * B.R - r2) + 0.003;   // 바닥에 깔린 면까지 닿아야 한다 (4mm 띄웠을 때는 못 집었다)
    return r2 < (B.R + 0.02) * (B.R + 0.02) ? B.rim + 0.008 : 0.006;
  }
  function moveHand(dt) {             // 사람 입력 → 손 위치
    var P = C.HAND, ks = mods.steady ? P.steadySpring : P.spring, kd = mods.steady ? P.steadyDamp : P.damp;
    hand.vx += (ks * (target.x - hand.x) - kd * hand.vx) * dt;
    hand.vz += (ks * (target.z - hand.z) - kd * hand.vz) * dt;
    hand.x += hand.vx * dt; hand.z += hand.vz * dt;
    hand.vy *= Math.max(0, 1 - P.wheelDrag * dt);
    hand.y += hand.vy * dt;
    var fl = floorAt(hand.x, hand.z);
    if (hand.y < fl) { hand.y = fl; if (hand.vy < 0) hand.vy = 0; }
    if (hand.y > P.yMax) { hand.y = P.yMax; hand.vy = 0; }
  }
  // 도구: tighten/loosen 은 버튼, turn 은 Q(-1)/E(+1). 사람과 봇이 같은 함수를 쓴다.
  function driveTool(dt, tighten, loosen, turn) {
    var P = C.HAND, a = P.tremor * mods.tremor, f = P.tremorFreq;
    var tx = a * (Math.sin(t * f[0]) + 0.5 * Math.sin(t * f[1] + 1));
    var tz = a * (Math.sin(t * f[2] + 2) + 0.5 * Math.sin(t * f[3]));
    var ty = a * 0.6 * Math.sin(t * f[4] + 4);
    if (tool === 'fork') {
      // 포크: 살 사이에 면이 있을 때 돌리면 감긴다. 감은 바퀴 수가 곧 무는 힘이다.
      hand.roll += turn * P.spinRate * dt;
      if (S.between > 0) hand.wind += turn * P.spinRate * dt / 6.2832; else hand.wind *= Math.max(0, 1 - 1.5 * dt);
      if (tighten || stun > 0) hand.wind *= Math.max(0, 1 - 12 * dt);      // 털어내기, 놀라면 놓친다
      hand.force = Math.min(forceMax, Math.abs(hand.wind) * P.windForce * mods.power);
      return Sim.makeHand(hand.x + tx, hand.y + ty, hand.z + tz, 0, P.forkPitch, C.FORK.gap * mods.span, hand.force, hand.roll, true);
    }
    // 젓가락: 왼쪽으로 조이고 오른쪽으로 푼다. 손을 떼면 그 힘 그대로 쥐고 있다.
    // (누르는 동안 차오르기만 하면 힘을 조절할 길이 없어, 잔치국수는 오래 쥐면 반드시 끊어졌다.)
    hand.yaw += turn * -P.yawRate * dt;
    if (stun > 0) { hand.force = 0; hand.gap = Math.min(gapOpen, hand.gap + P.openRate * mods.span * dt); }
    else if (tighten) {
      hand.gap = Math.max(0.004, hand.gap - P.closeRate * mods.span * dt);
      if (hand.gap < S.gapEff - 1e-5 || hand.gap <= 0.0061) hand.force = Math.min(forceMax, hand.force + P.forceRate * mods.power * dt);
    } else if (loosen) {
      if (hand.force > 0) hand.force = Math.max(0, hand.force - P.forceRate * mods.power * 1.6 * dt);
      else hand.gap = Math.min(gapOpen, hand.gap + P.openRate * mods.span * dt);
    }
    return Sim.makeHand(hand.x + tx, hand.y + ty, hand.z + tz, hand.yaw, P.pitch, hand.gap, hand.force);
  }

  // ---------- 자동 플레이 (?demo): 사람 대신 한 그릇을 끝까지 돌려 보는 검증용 ----------
  var bot = { ph: 0, f: 0, x: 0, z: 0, tries: 0 };
  var BOT_FORCE = { ramen: 1.2, somen: 0.6, himokawa: 2.0 };
  function driveBot() {
    var M = S.mouth, f = bot.f++, y, x, z, k, tighten = false, loosen = false, turn = 0, fk = tool === 'fork';
    head.uT = 1; keys.Space = false; keys.KeyF = false;
    var dx = bot.x, dz = bot.z, depth = floorAt(dx, dz) + 0.001, mx = M.x, my = M.y + 0.012, mz = M.z - 0.004;
    // 봇도 아이템을 쓴다: 끊김 한계가 오르면 더 세게 쥐고, 마찰이 오르면 더 빨리 옮기고, 식으면 바로 빤다.
    var want = Math.min(forceMax, (BOT_FORCE[levelKey] || 1.2) * mods.breakN * mods.wide * mods.span), grabF = fk ? 130 : 60;
    var mv = Math.round(110 / Math.sqrt(mods.mu));
    if (bot.ph === 4) {            // 다 풀고 벌린 다음에 내려간다 (쥔 채로 더미에 꽂으면 끝의 한두 마디만 물려 끊어진다)
      x = mx; y = my; z = mz; loosen = true;
      if (fk || hand.gap >= gapOpen - 1e-4) { bot.ph = 0; bot.f = 0; }
    } else if (bot.ph === 0) {     // 내려가기
      k = Math.min(1, f / 40); x = dx; z = dz; y = 0.14 + (depth - 0.14) * k;
      if (f >= 45) { bot.ph = 1; bot.f = 0; }
    } else if (bot.ph === 1) {     // 조이기 / 감기
      x = dx; z = dz; y = depth;
      if (fk) turn = 1; else tighten = hand.force < want;
      if (f >= grabF) { bot.ph = 2; bot.f = 0; }
    } else if (bot.ph === 2) {     // 입 앞으로 옮기기
      k = Math.min(1, f / mv); k = k * k * (3 - 2 * k);
      x = dx + (mx - dx) * k; z = dz + (mz - dz) * k; y = depth + (my - depth) * k;
      if (!fk) tighten = hand.force < want;
      if (f >= mv + 10) { bot.ph = 3; bot.f = 0; bot.cool = 0; }
    } else {                        // 식히고 빨기
      x = mx; y = my; z = mz;
      if (!bot.cool && f >= 8 && (f >= 50 || mouthTemp < C.HEAT.burnTemp - 4)) bot.cool = f;
      if (!bot.cool) keys.KeyF = true; else if (breath > 0.2 && stun <= 0) keys.Space = true;
      if (bot.cool && f > bot.cool + 20 && (S.pinned === 0 || f > 420)) {
        bot.ph = 4; bot.f = 0; var rr = Sim.mulberry(++bot.tries * 31 + 5);
        var cx = 0, cz = 0, cn = 0;            // 남은 면의 무게중심 근처를 노린다
        for (var i = 0; i < S.n; i++) if (S.active[i] && S.x[i * 3 + 1] < C.BOWL.rim) { cx += S.x[i * 3]; cz += S.x[i * 3 + 2]; cn++; }
        var sp = bot.tries % 3 ? 0.03 : 0.09;
        bot.x = (cn ? cx / cn : 0) + (rr() - 0.5) * sp; bot.z = (cn ? cz / cn : 0) + (rr() - 0.5) * sp;
        if (fk) hand.wind = 0;
      }
    }
    hand.x = x; hand.y = y; hand.z = z;
    return driveTool(DT, tighten, loosen, turn);
  }

  // ---------- 한 프레임의 규칙 ----------
  function tick() {
    t += DT; frames++;
    driveHead(DT);
    var h;
    if (DEMO) h = driveBot();
    else { moveHand(DT); h = driveTool(DT, btnL, btnR, (keys.KeyE ? 1 : 0) - (keys.KeyQ ? 1 : 0)); }
    lastHand = h;
    var M = S.mouth, Hh = C.HEAT, Br = C.BREATH;
    M.suck = !!keys.Space && stun <= 0 && breath > 0;
    M.blow = stun > 0 && stunKind === 'cough' ? 1 : (keys.KeyF && stun <= 0 && !M.suck && breath > 0 ? 1 : 0);

    var before = S.eatCount;
    Sim.step(S, DT, h);
    mouthTemp = Sim.thermal(S, DT, { broth: level.brothTemp, ambient: Hh.ambient, air: Hh.air * mods.air, blowK: Hh.blowK });
    eatSmooth += ((S.eatCount - before > 0 ? 1 : (M.suck ? 0.25 : 0)) - eatSmooth) * 0.2;

    burn = Math.max(0, burn + S.eatHeat * Hh.perDegree - Hh.decay * DT); S.eatHeat = 0;
    if (stun > 0) stun -= DT;
    else if (M.suck) breath -= Br.suck * mods.breath * DT;
    else if (M.blow) breath -= Br.blow * mods.breath * DT;
    else breath = Math.min(1, breath + Br.regen * DT);
    if (stun <= 0) {
      if (burn >= 1) { stun = Hh.stun; stunKind = 'burn'; burn = Hh.after; burns++; toast('앗, 뜨거워'); A.play('burn'); }
      else if (breath <= 0) { stun = Br.stun; stunKind = 'cough'; breath = Br.after; coughs++; toast('사레 들렸다'); A.play('cough'); }
    }
    if (S.cuts > lastCuts) { lastCuts = S.cuts; A.play('cut'); }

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
    if (lost) A.play('spill');

    time += DT;
    if ((S.eaten + spilled) / S.n >= level.done) finish();
  }

  function score() {
    var P = C.PENALTY, spillPct = spilled / S.n * 100;
    var pen = (mods.noSpill ? 0 : spillPct * P.spillPct) + burns * P.burn + coughs * P.cough, total = time + pen, grade = 'C';
    for (var i = 0; i < level.grades.length; i++) if (total <= level.grades[i][1]) { grade = level.grades[i][0]; break; }
    return { total: total, pen: pen, grade: grade, spillPct: spillPct };
  }
  function clock(s) { var m = Math.floor(s / 60), r = s - m * 60; return m + ':' + (r < 10 ? '0' : '') + r.toFixed(1); }

  function finish() {
    state = 'result'; A.play('done'); keys = {}; btnL = btnR = false;
    var sc = score(), pure = mods.count === 0, best = save.best[levelKey], isBest = !(best <= sc.total);
    var pay = Math.round(C.PAY[sc.grade] * level.pay * (pure ? C.PAY.pure : 1));
    if (isBest) save.best[levelKey] = +sc.total.toFixed(2);
    if (pure && !(save.pure[levelKey] <= sc.total)) save.pure[levelKey] = +sc.total.toFixed(2);
    save.cleared[levelKey] = 1; save.coins += pay; persist();
    el('r-kicker').textContent = level.title + (pure ? ' · 맨손' : '');
    el('r-grade').textContent = sc.grade;
    el('r-total').textContent = clock(sc.total);
    el('r-rows').innerHTML =
      row('먹는 데 걸린 시간', clock(time)) +
      row('흘린 면', sc.spillPct.toFixed(1) + '%') +
      row('혀를 덴 횟수', burns + '번') + row('사레', coughs + '번') + row('끊어 먹은 횟수', S.cuts + '번') +
      row('벌점', '+' + sc.pen.toFixed(1) + '초') +
      row('최고 기록', isBest ? '새 기록' : clock(best)) +
      row('받은 돈', pay + '냥' + (pure ? ' (맨손 1.5배)' : ''));
    show('result');
  }
  function row(a, b) { return '<div class="row"><span>' + a + '</span><b>' + b + '</b></div>'; }

  // ---------- 차림표와 가게 ----------
  function unlocked(i) { return i === 0 || save.cleared[C.ORDER[i - 1]]; }
  function drawMenu() {
    el('m-coins').textContent = save.coins + '냥';
    el('m-music').textContent = save.music ? '음악 켜짐' : '음악 꺼짐';
    el('m-levels').innerHTML = C.ORDER.map(function (k, i) {
      var L = C.LEVELS[k], open = unlocked(i), b = save.best[k], p = save.pure[k];
      return '<button class="lv' + (open ? '' : ' locked') + '" data-level="' + k + '"' + (open ? '' : ' disabled') + '>' +
        '<span class="no">' + (i + 1) + '</span><span class="nm">' + L.title + '</span>' +
        '<span class="bl">' + (open ? L.blurb : '앞 그릇을 먼저 비워야 한다') + '</span>' +
        '<span class="rc">' + (b ? '최고 ' + clock(b) : (open ? '기록 없음' : '')) + (p ? ' · 맨손 ' + clock(p) : '') + '</span></button>';
    }).join('');
    el('m-shop').innerHTML = C.ITEMS.map(function (it) {
      var own = save.owned[it.id], on = save.on[it.id], can = save.coins >= it.price;
      return '<button class="it' + (on ? ' on' : '') + (own ? ' own' : '') + (!own && !can ? ' poor' : '') + '" data-item="' + it.id + '">' +
        '<span class="nm">' + it.name + '</span><span class="ds">' + it.desc + '</span>' +
        '<span class="pr">' + (own ? (on ? '쓰는 중' : '안 씀') : it.price + '냥') + '</span></button>';
    }).join('');
  }
  function menu() { state = 'menu'; head.uT = 0.25; drawMenu(); show('menu'); A.music('menu'); }
  el('menu').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    if (b.id === 'm-music') { save.music = save.music ? 0 : 1; A.setMusic(!!save.music); persist(); drawMenu(); return; }
    if (b.dataset.level) { A.init(); start(b.dataset.level); return; }
    var id = b.dataset.item, it = C.ITEMS.filter(function (x) { return x.id === id; })[0]; if (!it) return;
    if (save.owned[id]) save.on[id] = save.on[id] ? 0 : 1;
    else if (save.coins >= it.price) { save.coins -= it.price; save.owned[id] = 1; save.on[id] = 1; A.init(); A.play('buy'); }
    persist(); drawMenu();
  });

  // ---------- 인터페이스 ----------
  function show(name) {
    ['menu', 'result', 'pause'].forEach(function (n) { el(n).classList.toggle('show', n === name); });
    document.body.classList.toggle('playing', name === null);
  }
  var toastT = 0;
  function toast(msg) { var e = el('toast'); e.textContent = msg; e.classList.add('show'); toastT = 1.4; }
  function setBar(id, v, warn) { var e = el(id); e.style.width = Math.max(0, Math.min(100, v * 100)).toFixed(1) + '%'; e.parentNode.classList.toggle('warn', !!warn); }

  function hud() {
    var left = 1 - (S.eaten + spilled) / S.n, np = S.pinned ? hand.force / S.pinned : 0;
    el('h-time').textContent = clock(time);
    el('h-left').textContent = '남은 면 ' + Math.round(left * 100) + '%';
    setBar('b-left', left);
    setBar('b-force', hand.force / forceMax);
    var ratio = S.capacity ? S.load / S.capacity : 0;
    setBar('b-hold', S.pinned ? ratio : 0, S.pinned && ratio > 0.8);
    setBar('b-break', S.pinned ? np / type.breakN : 0, S.pinned && np / type.breakN > 0.8);
    el('h-pinned').textContent = S.pinned ? '문 면 ' + S.pinned + '마디' : '문 면 없음';
    setBar('b-breath', breath, breath < 0.25);
    setBar('b-burn', burn, burn > 0.7);
    var hot = mouthTemp > C.HEAT.burnTemp;
    el('h-temp').textContent = mouthTemp ? '입 앞 면 ' + Math.round(mouthTemp) + '도' + (hot ? ' — 아직 뜨겁다' : ' — 먹을 만하다') : '입 앞에 면이 없다';
    el('h-temp').classList.toggle('hot', hot);
    tmp.copy(mouthW).project(R.cam);      // 입 표시: 입의 실제 위치를 화면에 투영한다
    var m = el('mouth'); m.style.left = ((tmp.x * 0.5 + 0.5) * 100).toFixed(2) + '%'; m.style.top = ((-tmp.y * 0.5 + 0.5) * 100).toFixed(2) + '%';
    m.classList.toggle('suck', S.mouth.suck); m.classList.toggle('blow', S.mouth.blow > 0);
  }

  // ---------- 입력 ----------
  function start(key) { newGame(key); state = 'play'; show(null); A.music('play'); }
  addEventListener('mousemove', function (e) {
    var P = C.HAND; target.x = (e.clientX / innerWidth * 2 - 1) * P.xRange;
    target.z = P.zMin + (e.clientY / innerHeight) * (P.zMax - P.zMin);
  });
  addEventListener('wheel', function (e) { if (state === 'play') hand.vy -= Math.sign(e.deltaY) * C.HAND.wheel; }, { passive: true });
  addEventListener('mousedown', function (e) { if (state !== 'play') return; if (e.button === 0) btnL = true; if (e.button === 2) btnR = true; });
  addEventListener('mouseup', function (e) { if (e.button === 0) btnL = false; if (e.button === 2) btnR = false; });
  addEventListener('contextmenu', function (e) { e.preventDefault(); });
  addEventListener('blur', function () { keys = {}; btnL = btnR = false; if (state === 'play' && !DEMO) { state = 'pause'; show('pause'); } });
  addEventListener('keydown', function (e) {
    if (e.code === 'Space' || e.code === 'Tab') e.preventDefault();
    keys[e.code] = true;
    if (e.code === 'KeyH') el('help').classList.toggle('hide');
    if (e.code === 'Escape' || e.code === 'KeyP') {
      if (state === 'play') { state = 'pause'; show('pause'); } else if (state === 'pause') { state = 'play'; show(null); }
    }
    if (e.code === 'KeyR' && (state === 'result' || state === 'pause')) start(levelKey);
    if (e.code === 'KeyM' && (state === 'result' || state === 'pause')) menu();
  });
  addEventListener('keyup', function (e) { keys[e.code] = false; });
  el('result').addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; if (b.dataset.act === 'again') start(levelKey); else menu(); });

  // ---------- 프레임 ----------
  var last = 0, acc = 0;
  function frame(now) {
    var dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (state === 'play' && !FAST) {
      acc += dt; var n = 0;
      while (acc >= DT && n < 2) { tick(); acc -= DT; n++; if (state !== 'play') break; }
      if (acc > DT) acc = 0;          // 느린 기기에서는 따라잡지 않고 게임이 느려진다
    } else if (state !== 'play') { t += dt; driveHead(dt); }
    if (toastT > 0) { toastT -= dt; if (toastT <= 0) el('toast').classList.remove('show'); }
    A.frame(state === 'play' ? eatSmooth : 0, state === 'play' ? S.mouth.blow : 0, t);
    R.frame(S, lastHand, t, state === 'play' && stun > 0 ? Math.min(1, stun) : 0);
    if (state === 'play' && frames % 3 === 0) hud();
    requestAnimationFrame(frame);
  }

  var hist = [];
  WTF.debug = function () {
    if (hist.length < Math.floor(time / 60) + 1) hist.push(S.eaten);
    return { level: levelKey, hist: hist, state: state, time: +time.toFixed(1), eaten: S.eaten, spilled: spilled, n: S.n, burns: burns, coughs: coughs,
             cuts: S.cuts, pinned: S.pinned, force: +hand.force.toFixed(2), total: state === 'result' ? clock(score().total) : '', grade: state === 'result' ? score().grade : '' };
  };

  function boot() {
    var c = document.createElement('canvas');
    if (!root.THREE || !(c.getContext('webgl2') || c.getContext('webgl'))) { el('fatal').classList.add('show'); return; }
    load(); A.setMusic(!!save.music);
    if (q.get('items') === 'all') C.ITEMS.forEach(function (it) { save.on[it.id] = 1; });
    else if (DEMO) save.on = {};
    R.init();
    var lv = C.LEVELS[q.get('level')] ? q.get('level') : 'ramen';
    newGame(lv);
    if (DEMO || q.has('auto')) { state = 'play'; show(null); } else menu();
    requestAnimationFrame(function (now) { last = now; frame(now); });
    if (q.has('bench')) {             // 그리기 비용 측정: 면 갱신 + 장면 + 후처리. 프레임마다 GPU 완료를 기다린다.
      var gl = document.querySelector('canvas').getContext('webgl2'), ts = [], sim = [], t0, k;
      for (k = 0; k < 200; k++) { t0 = performance.now(); tick(); sim.push(performance.now() - t0); }
      for (k = 0; k < 140; k++) { t0 = performance.now(); R.frame(S, lastHand, t + k / 60, 0); gl.finish(); ts.push(performance.now() - t0); }
      ts = ts.slice(20).sort(function (a, b) { return a - b; }); sim.sort(function (a, b) { return a - b; });
      var ext = gl.getExtension('WEBGL_debug_renderer_info');
      document.title = 'BENCH ' + innerWidth + 'x' + innerHeight + ' draw_avg=' + (ts.reduce(function (a, b) { return a + b; }) / ts.length).toFixed(2) + ' draw_p95=' + ts[113].toFixed(2) +
        ' sim_med=' + sim[100].toFixed(2) + ' sim_p95=' + sim[190].toFixed(2) + ' | ' + (ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '?');
      return;
    }
    if (FAST) (function pump() {      // 화면 주사율을 기다리지 않고 규칙만 빠르게 돌린다
      for (var i = 0; i < 20 && state === 'play'; i++) tick();
      document.title = JSON.stringify(WTF.debug());
      if (state === 'play' && time < (+q.get('stop') || 900)) setTimeout(pump, 2);
      else {
        if (state === 'play') hud();
        document.body.setAttribute('data-done', '1');
      }
    })();
  }
  boot();
})(this);
