// 한 판의 규칙(G8). 화면과 소리를 모르는 순수 로직이라 node에서도 시험할 수 있다.
// 180초를 조용함, 기척, 가까워지는 소리, 끝으로 나눈다.
// 실패: 가까워지는 소리 단계에서 소리 위치의 반경 안에 정해진 시간 이상 머무는 것.

export function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** manifest의 걸을 수 있는 칸을 좌표 목록으로 바꾼다. */
export function walkCells(walk) {
    const cells = [];
    for (let iz = 0; iz < walk.nz; iz++) {
        const row = walk.rows[iz];
        for (let ix = 0; ix < walk.nx; ix++) {
            if (row.charCodeAt(ix) === 49) {
                cells.push({ x: walk.origin[0] + (ix + 0.5) * walk.cell, z: walk.origin[1] + (iz + 0.5) * walk.cell });
            }
        }
    }
    return cells;
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export class Round {
    constructor(config, cells, seed) {
        this.config = config;
        this.cells = cells;
        this.seed = seed ?? config.seed;
        this.rng = mulberry32(this.seed);
        this.status = 'idle';       // idle | running | survived | failed
        this.t = 0;
        this.stage = null;
        this.source = null;         // 가까워지는 소리의 위치 {x, z}
        this.hold = 0;              // 반경 안에 머문 시간(초)
        this.nextCue = 0;
        this.nextRelocate = 0;
    }

    start() {
        this.status = 'running';
        return this._enterStage(this.config.stages[0]);
    }

    get danger() {
        return Math.min(1, this.hold / this.config.approach.failHoldSeconds);
    }

    _stageAt(t) {
        return this.config.stages.find((s) => t < s.until) ?? this.config.stages[this.config.stages.length - 1];
    }

    _enterStage(stage) {
        this.stage = stage;
        const events = [{ type: 'stage', name: stage.name, label: stage.label }];
        if (stage.name === 'presence') {
            this.nextCue = this.t + 2;
        }
        if (stage.name === 'approach') {
            this.nextRelocate = this.t;
        }
        if (stage.name === 'end' && this.source) {
            this.source = null;
            this.hold = 0;
            events.push({ type: 'source', pos: null });
        }
        return events;
    }

    _pick(filter) {
        const pool = this.cells.filter(filter);
        const from = pool.length ? pool : this.cells;
        return from[Math.floor(this.rng() * from.length)];
    }

    _farthest(player) {
        let best = this.cells[0], bestD = -1;
        for (const c of this.cells) {
            const d = dist(c, player);
            if (d > bestD) { bestD = d; best = c; }
        }
        return best;
    }

    /** dt초만큼 진행하고 그동안 생긴 일을 돌려준다. player는 {x, z}. */
    update(dt, player) {
        if (this.status !== 'running') return [];
        const events = [];
        this.t += dt;
        const cfg = this.config;

        if (this.t >= cfg.duration) {
            this.t = cfg.duration;
            this.status = 'survived';
            this.source = null;
            events.push({ type: 'end', result: 'survived', seconds: this.t });
            return events;
        }

        const stage = this._stageAt(this.t);
        if (stage !== this.stage) events.push(...this._enterStage(stage));

        if (stage.name === 'presence' && this.t >= this.nextCue) {
            const p = cfg.presence;
            const pos = this._pick((c) => dist(c, player) >= p.minDistance);
            const kind = p.kinds[Math.floor(this.rng() * p.kinds.length)];
            events.push({ type: 'cue', kind, pos });
            this.nextCue = this.t + p.intervalMin + this.rng() * (p.intervalMax - p.intervalMin);
        }

        if (stage.name === 'approach') {
            const a = cfg.approach;
            if (this.t >= this.nextRelocate) {
                if (!this.source) {
                    this.source = this._farthest(player);
                } else {
                    // 매번 지금보다 가까운 칸으로 옮긴다.
                    const limit = Math.max(a.minDistance, dist(this.source, player) * a.closerFactor);
                    this.source = this._pick((c) => dist(c, player) <= limit);
                }
                this.nextRelocate = this.t + a.relocateEvery;
                events.push({ type: 'source', pos: this.source });
            }
            if (dist(this.source, player) <= a.failRadius) {
                this.hold += dt;
            } else {
                this.hold = Math.max(0, this.hold - dt * a.recoverRate);
            }
            if (this.hold >= a.failHoldSeconds) {
                this.status = 'failed';
                events.push({ type: 'end', result: 'failed', seconds: this.t });
            }
        }
        return events;
    }
}
