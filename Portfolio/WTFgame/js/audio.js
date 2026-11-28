// 효과음은 전부 합성한다. 배경 음악은 CC0 음원 두 곡(CREDITS.md).
(function (root) {
  'use strict';
  var WTF = root.WTF = root.WTF || {};
  var A = {}, ctx, noise, slurpF, slurpF2, slurpG, blowG, master, slurpFile, hasFile = false, wasSlurp = false, nextTick = 0, rise = 0;
  var TRACKS = { menu: 'audio/ambient-loop.ogg', play: 'audio/slow-stride.ogg' };
  var VOL = { menu: 0.45, play: 0.32 }, els = {}, want = null, musicOn = true;

  A.init = function () {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    var AC = root.AudioContext || root.webkitAudioContext; if (!AC) return;
    ctx = new AC();
    master = ctx.createGain(); master.gain.value = 0.6; master.connect(ctx.destination);
    var len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0), i;
    for (i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    noise = ctx.createBufferSource(); noise.buffer = buf; noise.loop = true; noise.start();
    // 후루룩: 잡음 → 좁은 대역 둘(입 안 울림) → 불규칙한 떨림 → 세기. 떨림은 느린 잡음으로 만든다(면이 입술에 부딪는 박자는 고르지 않다).
    slurpF = ctx.createBiquadFilter(); slurpF.type = 'bandpass'; slurpF.Q.value = 5; slurpF.frequency.value = 1200;
    slurpF2 = ctx.createBiquadFilter(); slurpF2.type = 'bandpass'; slurpF2.Q.value = 4; slurpF2.frequency.value = 2600;
    var f2g = ctx.createGain(); f2g.gain.value = 0.45;
    var flut = ctx.createGain(); flut.gain.value = 0.5;
    var slow = ctx.createBufferSource(), sb = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate), sd = sb.getChannelData(0), v = 0;
    for (i = 0; i < sd.length; i++) { v += (Math.random() * 2 - 1 - v) * 0.004; sd[i] = v * 9; }       // 25Hz 안팎으로 출렁이는 값
    slow.buffer = sb; slow.loop = true; slow.start();
    var depth = ctx.createGain(); depth.gain.value = 0.5; slow.connect(depth); depth.connect(flut.gain);
    slurpG = ctx.createGain(); slurpG.gain.value = 0;
    noise.connect(slurpF); noise.connect(slurpF2); slurpF.connect(flut); slurpF2.connect(f2g); f2g.connect(flut); flut.connect(slurpG); slurpG.connect(master);
    // 직접 녹음한 소리를 쓰고 싶으면 audio/slurp.ogg 를 두면 된다: 있으면 그 파일을 대신 튼다.
    try { slurpFile = new Audio('audio/slurp.ogg'); slurpFile.loop = true; slurpFile.volume = 0; slurpFile.addEventListener('canplaythrough', function () { hasFile = true; }); slurpFile.addEventListener('error', function () { hasFile = false; }); } catch (e) {}
    var blowF = ctx.createBiquadFilter(); blowF.type = 'lowpass'; blowF.frequency.value = 700;
    blowG = ctx.createGain(); blowG.gain.value = 0;
    noise.connect(blowF); blowF.connect(blowG); blowG.connect(master);
  };

  // ---------- 배경 음악 ----------
  // 브라우저는 사용자가 한 번 누르기 전에는 소리를 내지 않는다. 그래서 원하는 곡만 기억해 두고,
  // 재생이 막히면 다음 클릭이나 키 입력에서 다시 시도한다.
  function track(name) {
    if (!els[name]) { var a = new Audio(TRACKS[name]); a.loop = true; a.volume = 0; a.preload = 'auto'; els[name] = a; }
    return els[name];
  }
  function tryPlay() {
    if (!want || !musicOn) return;
    var p = track(want).play(); if (p && p.catch) p.catch(function () {});
  }
  A.music = function (name) { want = name; tryPlay(); };
  A.setMusic = function (on) { musicOn = on; if (on) tryPlay(); };
  addEventListener('pointerdown', tryPlay); addEventListener('keydown', tryPlay);

  // 매 프레임: 빨기 세기(0~1, 실제로 삼키는 중이면 1에 가깝게), 불기 세기. 음악은 여기서 천천히 섞는다.
  A.frame = function (slurp, blow, t) {
    for (var k in els) {
      var a = els[k], target = (musicOn && k === want) ? VOL[k] : 0;
      a.volume = Math.max(0, Math.min(1, a.volume + (target - a.volume) * 0.03));
      if (target === 0 && a.volume < 0.005 && !a.paused) a.pause();
    }
    if (!ctx) return;
    var now = ctx.currentTime;
    // 후루룩: 삼키는 동안 길게 이어지고, 울림이 점점 올라가다 끊기며, 사이사이 면이 입술을 치는 '틱'과 끝의 '쩝'이 붙는다.
    var on = slurp > 0.3;
    if (hasFile) {
      slurpFile.volume = Math.max(0, Math.min(1, slurpFile.volume + ((on ? 0.8 : 0) - slurpFile.volume) * 0.25));
      if (on && slurpFile.paused) { var pp = slurpFile.play(); if (pp && pp.catch) pp.catch(function () {}); } else if (!on && slurpFile.volume < 0.02 && !slurpFile.paused) slurpFile.pause();
    } else {
      rise = on ? Math.min(1, rise + 0.02) : 0;
      slurpG.gain.setTargetAtTime(on ? 0.75 * slurp : 0, now, on ? 0.03 : 0.015);
      slurpF.frequency.setTargetAtTime(850 + rise * 900 + Math.sin(t * 9) * 140, now, 0.04);
      slurpF2.frequency.setTargetAtTime(2100 + rise * 1300 + Math.sin(t * 13 + 1) * 250, now, 0.04);
      if (on && now >= nextTick) { burst(0.018, 3200 + Math.random() * 1600, 6, 0.10 + Math.random() * 0.08, 0); nextTick = now + 0.05 + Math.random() * 0.11; }
      if (!on && wasSlurp) { var o = ctx.createOscillator(), og = ctx.createGain(); o.type = 'sine'; o.frequency.setValueAtTime(360, now); o.frequency.exponentialRampToValueAtTime(120, now + 0.06);
        og.gain.setValueAtTime(0.0001, now); og.gain.linearRampToValueAtTime(0.16, now + 0.008); og.gain.exponentialRampToValueAtTime(0.0008, now + 0.08); o.connect(og); og.connect(master); o.start(now); o.stop(now + 0.1); }
    }
    wasSlurp = on;
    blowG.gain.setTargetAtTime(blow * 0.35, now, 0.05);
  };

  var nextSlurp = 0;
  // 한 번의 후루룩: 잡음이 좁은 대역을 타고 빠르게 올라가며(면이 딸려 들어오는 소리) 잘게 떨리고, 끝에 입술이 닫히는 '쩝'이 붙는다.
  function slurpOnce(k) {
    var t0 = ctx.currentTime, dur = 0.16 + Math.random() * 0.06, top = 2100 + Math.random() * 900;
    [[1, 7, 0.30], [1.9, 5, 0.12]].forEach(function (b) {
      var src = ctx.createBufferSource(); src.buffer = noise.buffer; src.loop = true;
      var f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = b[1];
      f.frequency.setValueAtTime(620 * b[0], t0); f.frequency.exponentialRampToValueAtTime(top * b[0], t0 + dur);
      var g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(b[2] * k, t0 + 0.025); g.gain.setValueAtTime(b[2] * k, t0 + dur * 0.7); g.gain.exponentialRampToValueAtTime(0.0008, t0 + dur + 0.03);
      var trem = ctx.createGain(), lfo = ctx.createOscillator(), depth = ctx.createGain();       // 잘게 떨림
      lfo.type = 'square'; lfo.frequency.value = 30 + Math.random() * 12; depth.gain.value = 0.42; trem.gain.value = 0.58;
      lfo.connect(depth); depth.connect(trem.gain);
      src.connect(f); f.connect(g); g.connect(trem); trem.connect(master);
      src.start(t0, Math.random()); src.stop(t0 + dur + 0.06); lfo.start(t0); lfo.stop(t0 + dur + 0.06);
    });
    var o = ctx.createOscillator(), og = ctx.createGain(), tp = t0 + dur;                          // 쩝
    o.type = 'sine'; o.frequency.setValueAtTime(340, tp); o.frequency.exponentialRampToValueAtTime(130, tp + 0.05);
    og.gain.setValueAtTime(0.0001, tp); og.gain.linearRampToValueAtTime(0.11 * k, tp + 0.006); og.gain.exponentialRampToValueAtTime(0.0008, tp + 0.06);
    o.connect(og); og.connect(master); o.start(tp); o.stop(tp + 0.08);
  }
  function burst(dur, freq, q, gain, delay) {
    var s = ctx.createBufferSource(); s.buffer = noise.buffer; s.loop = true;
    var f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
    var g = ctx.createGain(), t0 = ctx.currentTime + (delay || 0);
    g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(gain, t0 + 0.01); g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    s.connect(f); f.connect(g); g.connect(master); s.start(t0, Math.random()); s.stop(t0 + dur + 0.05);
  }
  function tone(freq, dur, gain, delay, type) {
    var o = ctx.createOscillator(), g = ctx.createGain(), t0 = ctx.currentTime + (delay || 0);
    o.type = type || 'triangle'; o.frequency.value = freq;
    g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(gain, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    o.connect(g); g.connect(master); o.start(t0); o.stop(t0 + dur + 0.05);
  }

  A.play = function (name) {
    if (!ctx) return;
    if (name === 'cough') { burst(0.16, 700, 1.2, 0.7, 0); burst(0.14, 600, 1.2, 0.6, 0.22); burst(0.2, 520, 1.2, 0.55, 0.42); }
    else if (name === 'burn') { burst(0.35, 4200, 3, 0.4, 0); tone(520, 0.25, 0.12, 0, 'sine'); }
    else if (name === 'cut') burst(0.05, 2600, 4, 0.5, 0);
    else if (name === 'spill') burst(0.12, 300, 1, 0.5, 0);
    else if (name === 'done') { tone(523, 0.5, 0.2, 0); tone(659, 0.5, 0.2, 0.14); tone(784, 0.9, 0.22, 0.28); }
    else if (name === 'plop') { burst(0.07, 380 + Math.random() * 160, 1.6, 0.16, 0); tone(300 + Math.random() * 80, 0.09, 0.05, 0.01, 'sine'); }   // 면이 국물에 도로 떨어지는 소리
    else if (name === 'catch') { burst(0.035, 1900, 5, 0.22, 0); tone(240, 0.07, 0.07, 0, 'sine'); }   // 면이 젓가락에 걸리는 소리
    else if (name === 'crunch') { burst(0.05, 2400, 3, 0.3, 0); burst(0.06, 1700, 3, 0.25, 0.09); burst(0.05, 2100, 3, 0.2, 0.19); }   // 단무지 씹는 소리
    else if (name === 'gulp') { tone(180, 0.12, 0.14, 0, 'sine'); tone(130, 0.16, 0.14, 0.13, 'sine'); }                                  // 물 넘기는 소리
    else if (name === 'perfect') { tone(988, 0.10, 0.10, 0, 'sine'); tone(1319, 0.22, 0.10, 0.07, 'sine'); }      // 완벽한 한 입
    else if (name === 'buy') { tone(880, 0.12, 0.15, 0); tone(1320, 0.3, 0.15, 0.08); }
  };

  // ---------- 목소리 ----------
  // 컴퓨터 음성(speechSynthesis)은 "너무 기계적이다"는 말을 들어 뺐다.
  // 대신 대사를 말풍선 글자로 띄우고, 소리는 글자마다 그 모음에 맞춘 짧은 옹알이로 낸다(톱니파 → 모음 공명 두 개 → 짧은 울림).
  // audio/voice/<종류>.ogg 를 두면(예: burn.ogg) 옹알이 대신 그 녹음을 튼다.
  var LINES = {
    start:   ['잘 먹겠습니다!', '자, 먹어 볼까', '간다!'],
    burn:    ['아뜨거!', '앗 뜨거, 뜨거!', '아뜨뜨뜨!'],
    cough:   ['콜록콜록!', '켁, 켁!', '콜록!'],
    choke:   ['읍! 으읍!', '컥, 물, 물!'],
    slurp:   ['후루룩', '후루루룩', '후룩'],
    perfect: ['캬아!', '이 맛이지!', '크으, 좋다!'],
    combo:   ['좋아, 좋아!', '멈출 수가 없어!'],
    spill:   ['앗, 흘렸다!', '아까워라...'],
    broth:   ['캬아...', '크으, 시원하다'],
    brothHot:['앗 국물 뜨거!'],
    pickle:  ['아삭!'],
    soggy:   ['면 불겠다!', '서둘러야 돼!'],
    done:    ['잘 먹었습니다!', '꺼억, 배부르다'],
    fail:    ['아이고...', '망했다...']
  };
  // 말투: 기본 높이 배수, 빠르기 배수, 떨림, 끝 올림/내림
  var MOOD = { burn: [1.35, 1.35, 0.06, 0.25], choke: [1.2, 1.3, 0.05, 0.1], cough: [1.0, 1.2, 0.03, -0.1], perfect: [0.95, 0.85, 0.01, 0.3], combo: [1.15, 1.2, 0.01, 0.2],
               spill: [1.15, 1.1, 0.02, -0.15], fail: [0.85, 0.7, 0.01, -0.35], done: [1.0, 0.95, 0.01, 0.1], broth: [0.9, 0.75, 0.0, 0.15], brothHot: [1.3, 1.3, 0.05, 0.2],
               soggy: [1.15, 1.25, 0.02, 0.2], start: [1.05, 1.0, 0.01, 0.15], slurp: [1.0, 1.4, 0.0, 0.0], pickle: [1.1, 1.0, 0.0, 0.1] };
  var PRI = { burn: 3, choke: 3, cough: 2, fail: 3, done: 3, start: 2, spill: 1, soggy: 2, perfect: 1, combo: 1, broth: 1, brothHot: 2, pickle: 1, slurp: 0 };
  // 모음(중성 21개) → 공명 [F1, F2]
  var V = { a: [800, 1250], ae: [560, 1800], eo: [600, 1000], o: [450, 820], u: [340, 850], eu: [360, 1450], i: [300, 2300] };
  var JUNG = ['a', 'ae', 'a', 'ae', 'eo', 'ae', 'eo', 'ae', 'o', 'a', 'ae', 'ae', 'o', 'u', 'eo', 'ae', 'i', 'u', 'eu', 'i', 'i'];
  var voiceOn = true, busyUntil = 0, curPri = -1, voiceBase = 230, files = {};
  A.setVoice = function (on) { voiceOn = on; };
  function fileFor(kind) {
    if (files[kind] === undefined) {
      files[kind] = null;
      try { var a = new Audio('audio/voice/' + kind + '.ogg'); a.addEventListener('canplaythrough', function () { files[kind] = a; }); a.load(); } catch (e) {}
    }
    return files[kind];
  }
  function syllable(t0, f0, vowel, dur, onset, jitter) {
    var F = V[vowel] || V.a, o = ctx.createOscillator(), g = ctx.createGain(), sum = ctx.createGain();
    o.type = 'sawtooth'; o.frequency.setValueAtTime(f0 * (1 + (Math.random() - 0.5) * jitter * 2), t0);
    o.frequency.linearRampToValueAtTime(f0 * (1 + (Math.random() - 0.5) * jitter), t0 + dur);
    [[F[0], 1.0, 7], [F[1], 0.55, 9], [2700, 0.12, 6]].forEach(function (b) {
      var f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = b[0]; f.Q.value = b[2];
      var bg = ctx.createGain(); bg.gain.value = b[1]; o.connect(f); f.connect(bg); bg.connect(sum);
    });
    g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(0.5, t0 + 0.012); g.gain.setValueAtTime(0.5, t0 + dur * 0.6); g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    sum.connect(g); g.connect(master); o.start(t0); o.stop(t0 + dur + 0.02);
    if (onset) burst(0.016, 3200, 1.2, 0.18, t0 - ctx.currentTime);               // 첫소리 자음: 짧은 잡음
  }
  function babble(text, kind) {
    var m = MOOD[kind] || [1, 1, 0.01, 0], f0 = voiceBase * m[0], step = 0.085 / m[1], t = ctx.currentTime + 0.02, chars = Array.from(text), n = 0, k, total = 0;
    for (k = 0; k < chars.length; k++) { var c = chars[k].charCodeAt(0); if (c >= 0xAC00 && c <= 0xD7A3) total++; }
    for (k = 0; k < chars.length; k++) {
      var ch = chars[k], code = ch.charCodeAt(0);
      if (code >= 0xAC00 && code <= 0xD7A3) {
        var idx = code - 0xAC00, cho = Math.floor(idx / 588), jung = Math.floor((idx % 588) / 28), jong = idx % 28;
        var prog = total > 1 ? n / (total - 1) : 0, pitch = f0 * (1 + m[3] * prog) * (n === 0 ? 1.05 : 1);
        var d = step * (jong ? 0.8 : 1) * (0.9 + Math.random() * 0.2);
        syllable(t, pitch, JUNG[jung], d, cho !== 11, m[2]);
        t += d + 0.012; n++;
      } else if (ch === ',' || ch === ' ') t += ch === ',' ? 0.09 : 0.03;
      else if (ch === '.') t += 0.12;
    }
    return t - ctx.currentTime;
  }
  // 말한다: 말풍선에 띄울 글자를 돌려준다(못 말하면 null)
  A.say = function (kind) {
    if (!voiceOn || !ctx || !LINES[kind]) return null;
    var p = PRI[kind] || 0, now = ctx.currentTime, busy = now < busyUntil;
    if (busy && p <= curPri) return null;
    if (p === 0 && now - busyUntil < 2.5) return null;           // 후루룩은 가끔만
    var list = LINES[kind], text = list[Math.floor(Math.random() * list.length)], rec = fileFor(kind), len;
    if (kind === 'cough') len = 0.6;                              // 기침 소리는 게임 쪽에서 이미 낸다
    else if (rec) { try { rec.currentTime = 0; var pp = rec.play(); if (pp && pp.catch) pp.catch(function () {}); } catch (e) {} len = rec.duration || 1; }
    else len = babble(text, kind);
    curPri = p; busyUntil = now + len;
    return text;
  };

  WTF.Audio = A;
})(this);
