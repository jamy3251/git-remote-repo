// 효과음은 전부 합성한다. 배경 음악은 CC0 음원 두 곡(CREDITS.md).
(function (root) {
  'use strict';
  var WTF = root.WTF = root.WTF || {};
  var A = {}, ctx, noise, slurpF, slurpG, blowG, master;
  var TRACKS = { menu: 'audio/ambient-loop.ogg', play: 'audio/slow-stride.ogg' };
  var VOL = { menu: 0.45, play: 0.32 }, els = {}, want = null, musicOn = true;

  A.init = function () {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    var AC = root.AudioContext || root.webkitAudioContext; if (!AC) return;
    ctx = new AC();
    master = ctx.createGain(); master.gain.value = 0.6; master.connect(ctx.destination);
    var len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
    for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    noise = ctx.createBufferSource(); noise.buffer = buf; noise.loop = true; noise.start();
    slurpF = ctx.createBiquadFilter(); slurpF.type = 'bandpass'; slurpF.Q.value = 2.2; slurpF.frequency.value = 1200;
    slurpG = ctx.createGain(); slurpG.gain.value = 0;
    noise.connect(slurpF); slurpF.connect(slurpG); slurpG.connect(master);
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
    slurpG.gain.setTargetAtTime(slurp * 0.5, now, 0.04);
    slurpF.frequency.setTargetAtTime(900 + slurp * 1300 + Math.sin(t * 23) * 250, now, 0.03);
    blowG.gain.setTargetAtTime(blow * 0.35, now, 0.05);
  };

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
    else if (name === 'buy') { tone(880, 0.12, 0.15, 0); tone(1320, 0.3, 0.15, 0.08); }
  };

  WTF.Audio = A;
})(this);
