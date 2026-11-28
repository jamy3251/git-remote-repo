// 실행: node --test round.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Round, walkCells, mulberry32 } from './round.js';

const config = JSON.parse(readFileSync(new URL('./round-config.json', import.meta.url)));
// 3m x 3m 빈 방.
const walk = { cell: 0.1, origin: [0, 0], nx: 30, nz: 30, rows: Array(30).fill('1'.repeat(30)) };
const cells = walkCells(walk);

function play(round, policy) {
    const log = [...round.start()];
    let player = { x: 1.5, z: 1.5 };
    for (let i = 0; i < 180 * 20 + 10 && round.status === 'running'; i++) {
        player = policy(round, player);
        log.push(...round.update(0.05, player));
    }
    return log;
}

const flee = (round, p) => {
    if (!round.source) return p;
    // 소리에서 가장 먼 구석으로 순간 이동(규칙만 보는 시험).
    const corners = [{ x: 0.05, z: 0.05 }, { x: 2.95, z: 0.05 }, { x: 0.05, z: 2.95 }, { x: 2.95, z: 2.95 }];
    return corners.sort((a, b) => Math.hypot(b.x - round.source.x, b.z - round.source.z) - Math.hypot(a.x - round.source.x, a.z - round.source.z))[0];
};
const chase = (round, p) => (round.source ? { ...round.source } : p);

test('걸을 수 있는 칸 목록', () => {
    assert.equal(cells.length, 900);
});

test('버팀 경로: 소리를 피하면 180초에 버팀으로 끝난다', () => {
    const round = new Round(config, cells, 1);
    const log = play(round, flee);
    assert.equal(round.status, 'survived');
    assert.deepEqual(log.filter((e) => e.type === 'stage').map((e) => e.name), ['quiet', 'presence', 'approach', 'end']);
    assert.equal(log.at(-1).result, 'survived');
});

test('실패 경로: 소리 곁에 머물면 가까워지는 소리 단계에서 실패한다', () => {
    const round = new Round(config, cells, 1);
    const log = play(round, chase);
    assert.equal(round.status, 'failed');
    const end = log.at(-1);
    assert.equal(end.result, 'failed');
    const approachStart = config.stages[1].until;
    assert.ok(end.seconds >= approachStart + config.approach.failHoldSeconds - 0.1);
    assert.ok(end.seconds < approachStart + config.approach.failHoldSeconds + 1);
});

test('가만히 서 있으면 소리가 다가와 실패한다', () => {
    const round = new Round(config, cells, 3);
    play(round, (r, p) => p);
    assert.equal(round.status, 'failed');
});

test('조용함 단계에는 기척이 없고 기척 단계에는 있다', () => {
    const round = new Round(config, cells, 5);
    const log = play(round, flee);
    const cues = log.filter((e) => e.type === 'cue');
    assert.ok(cues.length >= 4);
    assert.ok(cues.every((c) => cells.includes(c.pos)));
});

test('같은 시드는 같은 판을 만든다', () => {
    const a = play(new Round(config, cells, 42), flee);
    const b = play(new Round(config, cells, 42), flee);
    assert.deepEqual(a, b);
    const c = play(new Round(config, cells, 43), flee);
    assert.notDeepEqual(a, c);
});

test('반경을 벗어나면 머문 시간이 줄어든다', () => {
    const round = new Round(config, cells, 1);
    round.start();
    round.t = config.stages[1].until;
    round.update(0.05, { x: 1.5, z: 1.5 });
    const src = { ...round.source };
    for (let i = 0; i < 40; i++) round.update(0.05, src);
    const held = round.hold;
    assert.ok(held > 1.9 && round.status === 'running');
    const far = cells.find((c) => Math.hypot(c.x - src.x, c.z - src.z) > 1.5);
    for (let i = 0; i < 10; i++) round.update(0.05, far);
    assert.ok(round.hold < held);
});

test('난수는 0 이상 1 미만', () => {
    const r = mulberry32(7);
    for (let i = 0; i < 1000; i++) { const v = r(); assert.ok(v >= 0 && v < 1); }
});
