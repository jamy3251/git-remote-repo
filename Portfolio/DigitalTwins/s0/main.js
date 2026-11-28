// S0 시험: 스플랫으로 복원한 방에서 어둠과 손전등 연출이 통하는지 본다.
// 손전등은 화면 공간 원뿔이 아니라 스플랫별 거리·각도 감쇠다(E15).
import * as pc from './node_modules/playcanvas/build/playcanvas.mjs';
import { Round, walkCells } from './round.js';
import { Sound } from './audio.js';

const params = new URLSearchParams(location.search);
const sceneName = params.get('scene') || 'playroom';
const base = `scene/${sceneName}/`;
// ?fast=10 은 시간을 10배로 돌린다(시험용). ?seed= 로 소리 위치를 재현한다.
const timeScale = Number(params.get('fast')) || 1;
const ANSWERS_KEY = 's0.answers';
const AGAIN_QUESTION = '한 판 더 하시겠습니까?';

const $ = (id) => document.getElementById(id);
const canvas = $('c');
const hud = $('hud');
const startEl = $('start');
const statusEl = $('status');
const endEl = $('end');

const FLASHLIGHT_GLSL = /* glsl */`
uniform vec3 uLightPos;
uniform vec3 uLightDir;
uniform vec4 uLightCone;   // cos 안쪽, cos 바깥쪽, 도달 거리, 세기
uniform vec3 uDark;        // 주변 밝기, 감쇠 계수, 밝게 보기(0 또는 1)

void modifySplatCenter(inout vec3 center) {
}

void modifySplatRotationScale(vec3 originalCenter, vec3 modifiedCenter, inout vec4 rotation, inout vec3 scale) {
}

void modifySplatColor(vec3 center, inout vec4 color) {
    vec3 toSplat = center - uLightPos;
    float dist = max(length(toSplat), 0.0001);
    float cosAngle = dot(toSplat / dist, uLightDir);
    float cone = smoothstep(uLightCone.y, uLightCone.x, cosAngle);
    float falloff = 1.0 / (1.0 + uDark.y * dist * dist);
    float reach = clamp(1.0 - dist / uLightCone.z, 0.0, 1.0);
    float lit = uLightCone.w * cone * falloff * reach;

    float grey = dot(color.rgb, vec3(0.299, 0.587, 0.114));
    vec3 night = vec3(grey) * vec3(0.55, 0.68, 1.0) * uDark.x;
    vec3 beam = color.rgb * vec3(1.0, 0.96, 0.86) * lit;
    color.rgb = mix(night + beam, color.rgb, uDark.z);
}
`;

const app = new pc.Application(canvas, {
    mouse: new pc.Mouse(canvas),
    keyboard: new pc.Keyboard(window),
    graphicsDeviceOptions: { antialias: false, alpha: false, powerPreference: 'high-performance' }
});
// ?ratio=1 처럼 주면 렌더 해상도 배율을 바꿔 성능을 잰다. 기본은 화면 배율.
if (params.get('ratio')) app.graphicsDevice.maxPixelRatio = Number(params.get('ratio'));
app.setCanvasFillMode(pc.FILLMODE_FILL_WINDOW);
app.setCanvasResolution(pc.RESOLUTION_AUTO);
window.addEventListener('resize', () => app.resizeCanvas());
app.start();

const scope = app.graphicsDevice.scope;
const uniforms = {
    pos: scope.resolve('uLightPos'),
    dir: scope.resolve('uLightDir'),
    cone: scope.resolve('uLightCone'),
    dark: scope.resolve('uDark')
};
uniforms.pos.setValue([0, 0, 0]);
uniforms.dir.setValue([0, 0, -1]);
uniforms.cone.setValue([0.98, 0.91, 9, 0]);
uniforms.dark.setValue([0.018, 0.35, 0]);

const camera = new pc.Entity('camera');
camera.addComponent('camera', { clearColor: new pc.Color(0, 0, 0), fov: 70, nearClip: 0.05, farClip: 60 });
app.root.addChild(camera);

const sound = new Sound();
const state = {
    manifest: null, config: null, cells: null,
    round: null, paused: true, lastResult: null,
    yaw: 0, pitch: 0,
    pos: new pc.Vec3(),
    lightOn: true, bright: false, showHud: false,
    beamDir: new pc.Vec3(0, 0, -1),
    walked: 0,
    frames: [], worst: 0, splats: 0,
    material: null, sound
};
window.__s0 = state;

function walkable(x, z) {
    const w = state.manifest.walk;
    const ix = Math.floor((x - w.origin[0]) / w.cell);
    const iz = Math.floor((z - w.origin[1]) / w.cell);
    if (ix < 0 || iz < 0 || ix >= w.nx || iz >= w.nz) return false;
    return w.rows[iz].charCodeAt(ix) === 49;
}

function applyFlashlight(dt) {
    if (!state.material) return;
    // 손전등은 시점을 조금 늦게 따라온다.
    const k = 1 - Math.exp(-dt * 9);
    state.beamDir.lerp(state.beamDir, camera.forward, k).normalize();
    const hand = camera.getPosition().clone()
        .add(camera.right.clone().mulScalar(0.18))
        .add(camera.up.clone().mulScalar(-0.22));
    const t = performance.now() / 1000;
    const round = state.round;
    const danger = round ? round.danger : 0;
    // 평소에는 가끔 살짝, 위험할수록 자주 크게 깜빡인다.
    const gate = 0.82 - danger * 0.5;
    const dip = 0.035 + danger * 0.75;
    let power = 2.6 * (1 - dip * (Math.sin(t * 31) * Math.sin(t * 7.3) > gate ? 1 : 0));
    if (round && round.status === 'running' && round.stage.name === 'end') {
        // 끝 단계: 손전등이 꺼져 간다.
        const stages = state.config.stages;
        const begin = stages[stages.length - 2].until;
        const left = 1 - (round.t - begin) / (state.config.duration - begin);
        power *= Math.max(0, left) * (Math.sin(t * 23) > -0.6 ? 1 : 0.2);
    }
    if (!state.lightOn || state.lastResult === 'failed') power = 0;
    // 재질 매개변수는 매 프레임 반영되지 않아 장치 전역 유니폼으로 넣는다.
    uniforms.pos.setValue([hand.x, hand.y, hand.z]);
    uniforms.dir.setValue([state.beamDir.x, state.beamDir.y, state.beamDir.z]);
    uniforms.cone.setValue([Math.cos(0.20), Math.cos(0.42), 9.0, power]);
    uniforms.dark.setValue([0.018, 0.35, state.bright ? 1 : 0]);
}

function move(dt) {
    const kb = app.keyboard;
    // 실제 걸음(1.3m/s)은 화면에서 답답하다. 게임 걸음으로 잡는다.
    const speed = kb.isPressed(pc.KEY_SHIFT) ? 3.6 : 2.3;
    let fx = 0, fz = 0;
    if (kb.isPressed(pc.KEY_W)) fz -= 1;
    if (kb.isPressed(pc.KEY_S)) fz += 1;
    if (kb.isPressed(pc.KEY_A)) fx -= 1;
    if (kb.isPressed(pc.KEY_D)) fx += 1;
    if (!fx && !fz) return;
    const len = Math.hypot(fx, fz);
    const yawRad = state.yaw * Math.PI / 180;
    const dx = (fx * Math.cos(yawRad) + fz * Math.sin(yawRad)) / len * speed * dt;
    const dz = (-fx * Math.sin(yawRad) + fz * Math.cos(yawRad)) / len * speed * dt;
    const before = { x: state.pos.x, z: state.pos.z };
    // 축별로 따로 막아 벽을 따라 미끄러지게 한다.
    if (walkable(state.pos.x + dx, state.pos.z)) state.pos.x += dx;
    if (walkable(state.pos.x, state.pos.z + dz)) state.pos.z += dz;
    state.walked += Math.hypot(state.pos.x - before.x, state.pos.z - before.z);
    if (state.walked > 0.8) {
        state.walked = 0;
        sound.footstep();
    }
}

function handleEvents(events) {
    for (const e of events) {
        if (e.type === 'stage') sound.setStage(e.name);
        else if (e.type === 'cue') sound.cue(e.kind, e.pos);
        else if (e.type === 'source') sound.setSource(e.pos);
        else if (e.type === 'end') finish(e);
    }
}

function update(dt) {
    if (!state.manifest) return;
    const round = state.round;
    const running = round && round.status === 'running' && !state.paused;
    if (running) {
        move(dt);
        handleEvents(round.update(dt * timeScale, { x: state.pos.x, z: state.pos.z }));
        sound.heartbeat(round.danger, round.stage.name === 'approach');
    }
    camera.setPosition(state.pos);
    camera.setEulerAngles(state.pitch, state.yaw, 0);
    sound.setListener(state.pos, camera.forward, camera.up);
    applyFlashlight(dt);

    state.frames.push(dt);
    if (state.frames.length > 120) state.frames.shift();
    if (dt > state.worst) state.worst = dt;
    if (state.showHud) {
        const avg = state.frames.reduce((a, b) => a + b, 0) / state.frames.length;
        const r = round ? `${round.stage?.label ?? '-'}  ${round.t.toFixed(0)}/${state.config.duration}초  머문 시간 ${round.hold.toFixed(1)}초` +
            (round.source ? `  소리까지 ${Math.hypot(round.source.x - state.pos.x, round.source.z - state.pos.z).toFixed(1)}m` : '') : '';
        hud.textContent =
            `${sceneName}  ${(1 / avg).toFixed(0)}fps  최악 ${(state.worst * 1000).toFixed(0)}ms  ${canvas.width}x${canvas.height}\n` +
            `가우시안 ${state.splats.toLocaleString()}  위치 ${state.pos.x.toFixed(2)}, ${state.pos.z.toFixed(2)}\n` +
            `${r}\n${state.manifest.scale_source}`;
    } else {
        hud.textContent = '';
    }
}

function newRound() {
    const seed = params.get('seed') ? Number(params.get('seed')) : state.config.seed;
    state.round = new Round(state.config, state.cells, seed);
    state.lastResult = null;
    state.pos.set(state.manifest.start.x, state.manifest.start.eye, state.manifest.start.z);
    state.yaw = 0;
    state.pitch = 0;
    endEl.classList.add('hidden');
}

function begin() {
    sound.init();
    sound.resume();
    if (!state.round || state.round.status !== 'running') {
        if (!state.round || state.round.status !== 'idle') newRound();
        handleEvents(state.round.start());
    }
    state.paused = false;
    state.worst = 0;
    startEl.classList.add('hidden');
}

function pause() {
    if (!state.round || state.round.status !== 'running') return;
    state.paused = true;
    sound.suspend();
    statusEl.textContent = '일시정지. 화면을 누르면 계속';
    startEl.classList.remove('hidden');
}

function readAnswers() {
    try { return JSON.parse(localStorage.getItem(ANSWERS_KEY)) || []; } catch { return []; }
}

function showTally() {
    const all = readAnswers();
    const yes = all.filter((a) => a.again).length;
    $('tally').textContent = all.length ? `기록: ${all.length}명 중 ${yes}명이 한 판 더 하겠다고 답함` : '';
}

function finish(e) {
    state.lastResult = e.result;
    if (e.result === 'failed') sound.sting(); else sound.silence();
    document.exitPointerLock?.();
    $('endTitle').textContent = e.result === 'survived' ? '버텼습니다' : '실패';
    $('endDetail').textContent = e.result === 'survived'
        ? `${state.config.duration}초를 버텼습니다.`
        : `${Math.floor(e.seconds)}초에 끝났습니다. 소리 가까이에 너무 오래 머물렀습니다.`;
    $('question').classList.remove('hidden');
    $('after').classList.add('hidden');
    showTally();
    // 실패는 암전 뒤에 화면을 띄운다.
    setTimeout(() => endEl.classList.remove('hidden'), e.result === 'failed' ? 1400 : 600);
}

function answer(again) {
    const all = readAnswers();
    all.push({
        time: new Date().toISOString(), scene: sceneName, seed: state.round.seed,
        result: state.lastResult, seconds: Math.floor(state.round.t),
        question: AGAIN_QUESTION, again, player: $('player').value.trim()
    });
    localStorage.setItem(ANSWERS_KEY, JSON.stringify(all));
    $('question').classList.add('hidden');
    $('after').classList.remove('hidden');
    showTally();
}

function downloadAnswers() {
    const blob = new Blob([JSON.stringify(readAnswers(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 's0-answers.json';
    a.click();
    URL.revokeObjectURL(a.href);
}

function bindInput() {
    startEl.addEventListener('click', () => {
        if (!state.manifest) return;
        canvas.requestPointerLock();
        begin();
    });
    document.addEventListener('pointerlockchange', () => {
        if (document.pointerLockElement !== canvas) pause();
    });
    document.addEventListener('mousemove', (e) => {
        if (document.pointerLockElement !== canvas || state.paused) return;
        state.yaw -= e.movementX * 0.12;
        state.pitch = Math.max(-80, Math.min(80, state.pitch - e.movementY * 0.12));
    });
    window.addEventListener('keydown', (e) => {
        if (e.target.tagName === 'INPUT') return;
        if (e.code === 'KeyF') state.lightOn = !state.lightOn;
        if (e.code === 'KeyL') state.bright = !state.bright;
        if (e.code === 'KeyH') state.showHud = !state.showHud;
    });
    $('yes').addEventListener('click', () => answer(true));
    $('no').addEventListener('click', () => answer(false));
    $('again').addEventListener('click', () => {
        newRound();
        canvas.requestPointerLock();
        begin();
    });
    $('download').addEventListener('click', downloadAnswers);
    $('question').firstElementChild.textContent = AGAIN_QUESTION;
}

async function load() {
    const [manifest, config] = await Promise.all([
        fetch(base + 'manifest.json', { cache: 'no-store' }).then((r) => r.json()),
        fetch('round-config.json', { cache: 'no-store' }).then((r) => r.json())
    ]);
    const asset = new pc.Asset('room', 'gsplat', { url: base + manifest.splat });
    app.assets.add(asset);
    await new Promise((resolve, reject) => {
        asset.ready(resolve);
        asset.once('error', reject);
        app.assets.load(asset);
    });

    const room = new pc.Entity('room');
    room.addComponent('gsplat', { asset, unified: true });
    const t = manifest.transform;
    room.setLocalRotation(new pc.Quat(t.rotation[0], t.rotation[1], t.rotation[2], t.rotation[3]));
    room.setLocalScale(t.scale, t.scale, t.scale);
    room.setLocalPosition(t.position[0], t.position[1], t.position[2]);
    app.root.addChild(room);

    const material = app.scene.gsplat.material;
    material.getShaderChunks('glsl').set('gsplatModifyVS', FLASHLIGHT_GLSL);
    material.update();
    state.material = material;
    state.splats = manifest.stats.gaussians;
    state.config = config;
    state.cells = walkCells(manifest.walk);
    state.manifest = manifest;
    newRound();
    statusEl.textContent = '화면을 누르면 시작';
}

bindInput();
app.on('update', update);
load().catch((err) => {
    statusEl.textContent = '불러오기 실패: ' + (err && err.message ? err.message : err);
    console.error('[s0] load failed', err);
});
