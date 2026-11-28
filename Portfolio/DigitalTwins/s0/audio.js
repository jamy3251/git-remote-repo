// 소리. 음원 파일 없이 전부 합성한다.
// 모든 소리는 master 노드 하나로 모인다(G7: 나중에 녹화 스트림에 합치기 위함).

const EAR = 1.55;

export class Sound {
    constructor() {
        this.ctx = null;
        this.master = null;
        this.source = null;
    }

    /** 사용자 입력 뒤에 불러야 한다(브라우저 자동 재생 정책). */
    init() {
        if (this.ctx) return;
        const ctx = new AudioContext();
        this.ctx = ctx;
        this.master = ctx.createGain();
        this.master.gain.value = 0.9;
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -10;
        limiter.ratio.value = 8;
        this.master.connect(limiter).connect(ctx.destination);

        const len = ctx.sampleRate * 2;
        this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
        const d = this.noise.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

        // 방의 바닥 소음: 낮게 깔린 잡음과 저음.
        this.tone = ctx.createGain();
        this.tone.gain.value = 0;
        this.tone.connect(this.master);
        const hiss = this._noiseSource();
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 220;
        const hissGain = ctx.createGain();
        hissGain.gain.value = 0.5;
        hiss.connect(lp).connect(hissGain).connect(this.tone);
        hiss.start();
        const drone = ctx.createOscillator();
        drone.type = 'sine';
        drone.frequency.value = 47;
        const droneGain = ctx.createGain();
        droneGain.gain.value = 0.22;
        drone.connect(droneGain).connect(this.tone);
        drone.start();
        this.drone = drone;

        this.heartRate = 0;
        this.nextBeat = 0;
    }

    resume() { return this.ctx?.resume(); }
    suspend() { return this.ctx?.suspend(); }

    _noiseSource() {
        const n = this.ctx.createBufferSource();
        n.buffer = this.noise;
        n.loop = true;
        return n;
    }

    _panner(x, z, y = 1.0) {
        const p = this.ctx.createPanner();
        p.panningModel = 'HRTF';
        p.distanceModel = 'inverse';
        p.refDistance = 0.8;
        p.rolloffFactor = 1.6;
        p.positionX.value = x;
        p.positionY.value = y;
        p.positionZ.value = z;
        p.connect(this.master);
        return p;
    }

    setListener(pos, forward, up) {
        if (!this.ctx) return;
        const l = this.ctx.listener;
        const t = this.ctx.currentTime;
        if (l.positionX) {
            l.positionX.setTargetAtTime(pos.x, t, 0.02);
            l.positionY.setTargetAtTime(EAR, t, 0.02);
            l.positionZ.setTargetAtTime(pos.z, t, 0.02);
            l.forwardX.setTargetAtTime(forward.x, t, 0.02);
            l.forwardY.setTargetAtTime(forward.y, t, 0.02);
            l.forwardZ.setTargetAtTime(forward.z, t, 0.02);
            l.upX.setTargetAtTime(up.x, t, 0.02);
            l.upY.setTargetAtTime(up.y, t, 0.02);
            l.upZ.setTargetAtTime(up.z, t, 0.02);
        } else {
            l.setPosition(pos.x, EAR, pos.z);
            l.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
        }
    }

    /** 단계에 따라 바닥 소음의 크기와 높이를 바꾼다. */
    setStage(name) {
        if (!this.ctx) return;
        const t = this.ctx.currentTime;
        const level = { quiet: 0.10, presence: 0.14, approach: 0.2, end: 0.0 }[name] ?? 0;
        const ramp = name === 'end' ? 0.6 : 4;
        this.tone.gain.setTargetAtTime(level, t, ramp);
        this.drone.frequency.setTargetAtTime(name === 'approach' ? 41 : 47, t, 6);
    }

    _thump(dest, when, freq, gain, decay) {
        const ctx = this.ctx;
        const o = ctx.createOscillator();
        o.type = 'sine';
        o.frequency.setValueAtTime(freq * 1.8, when);
        o.frequency.exponentialRampToValueAtTime(freq, when + 0.05);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, when);
        g.gain.exponentialRampToValueAtTime(gain, when + 0.006);
        g.gain.exponentialRampToValueAtTime(0.0001, when + decay);
        o.connect(g).connect(dest);
        o.start(when);
        o.stop(when + decay + 0.05);

        const n = this._noiseSource();
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = freq * 6;
        bp.Q.value = 1.2;
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(gain * 0.5, when);
        ng.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
        n.connect(bp).connect(ng).connect(dest);
        n.start(when);
        n.stop(when + 0.08);
    }

    /** 기척: 위치가 있는 짧은 소리. */
    cue(kind, pos) {
        if (!this.ctx) return;
        const ctx = this.ctx;
        const now = ctx.currentTime + 0.02;
        const p = this._panner(pos.x, pos.z, kind === 'steps' ? 0.1 : 1.2);
        if (kind === 'knock') {
            const count = 2 + Math.floor(Math.random() * 2);
            for (let i = 0; i < count; i++) this._thump(p, now + i * 0.33, 95, 1.3, 0.16);
        } else if (kind === 'steps') {
            for (let i = 0; i < 4; i++) this._thump(p, now + i * 0.62, 58, 1.1, 0.2);
        } else {
            // 삐걱임: 좁은 대역의 톱니파가 느리게 미끄러진다.
            const o = ctx.createOscillator();
            o.type = 'sawtooth';
            o.frequency.setValueAtTime(170, now);
            o.frequency.linearRampToValueAtTime(245, now + 0.5);
            o.frequency.linearRampToValueAtTime(205, now + 0.9);
            const bp = ctx.createBiquadFilter();
            bp.type = 'bandpass';
            bp.frequency.value = 900;
            bp.Q.value = 7;
            const g = ctx.createGain();
            g.gain.setValueAtTime(0.0001, now);
            g.gain.linearRampToValueAtTime(0.5, now + 0.15);
            g.gain.linearRampToValueAtTime(0.0001, now + 0.95);
            o.connect(bp).connect(g).connect(p);
            o.start(now);
            o.stop(now + 1);
        }
        setTimeout(() => p.disconnect(), 4000);
    }

    /** 가까워지는 소리: 숨소리와 끌리는 소리가 한 위치에서 이어진다. pos가 null이면 끈다. */
    setSource(pos) {
        if (!this.ctx) return;
        const ctx = this.ctx;
        const t = ctx.currentTime;
        if (!pos) {
            if (this.source) {
                const s = this.source;
                s.gain.gain.setTargetAtTime(0, t, 0.15);
                setTimeout(() => { s.nodes.forEach((n) => n.stop?.()); s.panner.disconnect(); }, 1200);
                this.source = null;
            }
            return;
        }
        if (!this.source) {
            const panner = this._panner(pos.x, pos.z, 1.3);
            const gain = ctx.createGain();
            gain.gain.value = 0;
            gain.connect(panner);

            const breath = this._noiseSource();
            const bp = ctx.createBiquadFilter();
            bp.type = 'bandpass';
            bp.frequency.value = 620;
            bp.Q.value = 1.4;
            const breathGain = ctx.createGain();
            breathGain.gain.value = 0.5;
            const lfo = ctx.createOscillator();
            lfo.frequency.value = 0.34;
            const lfoGain = ctx.createGain();
            lfoGain.gain.value = 0.5;
            lfo.connect(lfoGain).connect(breathGain.gain);
            breath.connect(bp).connect(breathGain).connect(gain);

            const drag = this._noiseSource();
            const lp = ctx.createBiquadFilter();
            lp.type = 'lowpass';
            lp.frequency.value = 130;
            const dragGain = ctx.createGain();
            dragGain.gain.value = 1.4;
            drag.connect(lp).connect(dragGain).connect(gain);

            breath.start();
            drag.start();
            lfo.start();
            gain.gain.setTargetAtTime(1.0, t, 1.5);
            this.source = { panner, gain, nodes: [breath, drag, lfo] };
        } else {
            // 옮겨 갈 때는 끌리는 듯 천천히 이동한다.
            const p = this.source.panner;
            p.positionX.linearRampToValueAtTime(pos.x, t + 2.5);
            p.positionZ.linearRampToValueAtTime(pos.z, t + 2.5);
        }
    }

    /** 위험도(0~1)에 따라 심장 소리 빠르기를 정한다. update에서 매 프레임 부른다. */
    heartbeat(danger, active) {
        if (!this.ctx) return;
        const t = this.ctx.currentTime;
        if (!active) { this.nextBeat = 0; return; }
        const bpm = 62 + danger * 80;
        if (t >= this.nextBeat) {
            const g = 0.25 + danger * 0.9;
            this._thump(this.master, t + 0.01, 52, g, 0.14);
            this._thump(this.master, t + 0.19, 46, g * 0.7, 0.16);
            this.nextBeat = t + 60 / bpm;
        }
    }

    /** 내 발소리. */
    footstep() {
        if (!this.ctx) return;
        this._thump(this.master, this.ctx.currentTime + 0.005, 70 + Math.random() * 12, 0.16, 0.09);
    }

    /** 실패 순간. */
    sting() {
        if (!this.ctx) return;
        const ctx = this.ctx;
        const t = ctx.currentTime + 0.01;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.9, t + 0.04);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
        g.connect(this.master);
        for (const f of [98, 104, 147, 311]) {
            const o = ctx.createOscillator();
            o.type = 'sawtooth';
            o.frequency.setValueAtTime(f, t);
            o.frequency.exponentialRampToValueAtTime(f * 1.5, t + 1.5);
            o.connect(g);
            o.start(t);
            o.stop(t + 1.7);
        }
        const n = this._noiseSource();
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.7, t);
        ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
        n.connect(ng).connect(this.master);
        n.start(t);
        n.stop(t + 0.6);
        this.setSource(null);
        this.tone.gain.setTargetAtTime(0, t, 0.3);
    }

    silence() {
        if (!this.ctx) return;
        this.setSource(null);
        this.tone.gain.setTargetAtTime(0, this.ctx.currentTime, 0.5);
    }
}
