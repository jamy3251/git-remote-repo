/**
 * The 3D office (three.js directly, no React Three Fiber). Loaded with a dynamic import from
 * office-view.tsx so the rest of /control never downloads three.js.
 *
 * It only animates: behavior.ts decides what each AI does, layout.ts where that is, nav.ts how
 * to walk there. Bubbles and markers are an HTML overlay (crisp Korean text); name tags,
 * whiteboards and the document wall are canvas textures.
 */
import {
  AmbientLight,
  type AnimationAction,
  AnimationMixer,
  type AnimationClip,
  Box3,
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  CapsuleGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  EdgesGeometry,
  Float32BufferAttribute,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  type Object3D,
  OrthographicCamera,
  PCFShadowMap,
  PlaneGeometry,
  Raycaster,
  RingGeometry,
  Scene,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  type Texture,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { BOSS_ID, newDocs, type OfficeAgent, type OfficeDoc, type OfficeKind, type OfficeScene, type Tone } from "./behavior";
import { CLIPS, FALLBACK_MODEL, KINDS, lookOf, type ClipRole } from "./characters";
import {
  AGENT_RADIUS,
  BOSS_DESK,
  DESK_D,
  DESK_W,
  DESKS,
  DOC_BOARD,
  furnitureRects,
  LOUNGE,
  MEETING,
  PERSON_DESK,
  placeAgents,
  type Placement,
  type Point,
  ROOM,
  type Seating,
  SEAT_OFFSET,
  TABLE,
  TABLE_SLOTS,
  WALL_SLOTS,
  WHITEBOARD_H,
  WHITEBOARD_W,
  WHITEBOARD_Y,
  WHITEBOARDS,
} from "./layout";
import { type Body, NavGrid, separate } from "./nav";

export interface WorldCallbacks {
  onSelect(id: string | null): void;
}

export interface WorldApi {
  update(scene: OfficeScene): void;
  select(id: string | null): void;
  resetView(): void;
  zoomBy(f: number): void;
  dispose(): void;
}

const C = {
  bg: "#0b0d10",
  floor: "#1a1e25",
  floorAlt: "#1e232b",
  grid: "#262b34",
  wall: "#232832",
  wallEdge: "#3a4150",
  edge: "#0b0d10",
  fg: "#e6e8eb",
  muted: "#8b93a1",
  accent: "#7c9cff",
  ok: "#4ade80",
  warn: "#fbbf24",
  danger: "#f87171",
  paper: "#e6e8eb",
  board: "#d5d9df",
  screenOff: "#0e1116",
  wood: "#3b3f47",
};
const TONE: Record<Tone, string> = { accent: C.accent, warn: C.warn, danger: C.danger, ok: C.ok, muted: C.muted };
const SPEED = 2.6;
const MODEL_H = 1.6;
/** A wide model (a crab-like mascot) is held to this footprint instead of its height, so it fits beside a desk. */
const MODEL_W = 0.95;
const DOOR: Point = { x: ROOM.x1 - 1.2, z: ROOM.z1 - 1.0 };
const MODELS = "/office/models/";
const FURNITURE = ["desk", "chairDesk", "pottedPlant", "plantSmall1", "loungeSofa", "tableCoffee", "lampSquareFloor", "bookcaseOpen", "cardboardBoxClosed"];

let FONT = '"Malgun Gothic", "Apple SD Gothic Neo", sans-serif';

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number, maxLines: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const ch of text.replace(/\s+/g, " ")) {
    if (ctx.measureText(line + ch).width > width && line) {
      lines.push(line);
      line = ch === " " ? "" : ch;
      if (lines.length === maxLines) break;
    } else line += ch;
  }
  if (lines.length < maxLines && line) lines.push(line);
  else if (lines.length === maxLines && line) lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, -1)}…`;
  return lines;
}

function texture(canvas: HTMLCanvasElement): CanvasTexture {
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  return [cv, cv.getContext("2d")!];
}

function drawTag(name: string, tint: string): HTMLCanvasElement {
  const [cv, ctx] = canvas(512, 112);
  ctx.font = `600 54px ${FONT}`;
  const text = name.length > 14 ? `${name.slice(0, 13)}…` : name;
  const w = Math.min(500, ctx.measureText(text).width + 64);
  const x = (512 - w) / 2;
  ctx.fillStyle = "rgba(18,21,26,0.92)";
  ctx.beginPath();
  ctx.roundRect(x, 14, w, 84, 16);
  ctx.fill();
  ctx.strokeStyle = "#262b34";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = tint;
  ctx.fillRect(x + 14, 34, 8, 44);
  ctx.fillStyle = C.fg;
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 36, 58);
  return cv;
}

function drawWhiteboard(cv: HTMLCanvasElement, ctx: CanvasRenderingContext2D, who: { name: string; tint: string; text: string } | null) {
  const W = cv.width;
  const H = cv.height;
  ctx.fillStyle = C.board;
  ctx.fillRect(0, 0, W, H);
  if (!who) {
    ctx.strokeStyle = "rgba(60,66,78,0.18)";
    ctx.lineWidth = 3;
    for (let i = 1; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(W * 0.1, (H * i) / 4);
      ctx.lineTo(W * (0.4 + i * 0.12), (H * i) / 4);
      ctx.stroke();
    }
    return;
  }
  const pad = 22;
  ctx.fillStyle = who.tint;
  ctx.fillRect(pad, pad, 10, 36);
  ctx.fillStyle = "#1c2230";
  ctx.font = `700 32px ${FONT}`;
  ctx.textBaseline = "top";
  ctx.fillText(wrap(ctx, who.name, W - pad * 2 - 24, 1)[0] ?? "", pad + 22, pad);
  ctx.font = `500 30px ${FONT}`;
  ctx.fillStyle = "#273246";
  let y = pad + 58;
  for (const l of wrap(ctx, who.text, W - pad * 2, 4)) {
    ctx.fillText(l, pad, y);
    y += 40;
  }
}

function drawDocWall(cv: HTMLCanvasElement, ctx: CanvasRenderingContext2D, docs: OfficeDoc[]) {
  const W = cv.width;
  const H = cv.height;
  ctx.fillStyle = "#4a4f58";
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "#5c6370";
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, W - 6, H - 6);
  const cols = 6;
  const rows = 2;
  const gap = 22;
  const cw = (W - gap * (cols + 1)) / cols;
  const ch = (H - gap * (rows + 1)) / rows;
  if (!docs.length) {
    ctx.fillStyle = C.muted;
    ctx.font = `500 34px ${FONT}`;
    ctx.textBaseline = "middle";
    ctx.fillText("끝난 일과 변경 보고가 여기에 붙습니다", gap * 2, H / 2);
    return;
  }
  docs.slice(0, cols * rows).forEach((d, i) => {
    const x = gap + (i % cols) * (cw + gap);
    const y = gap + Math.floor(i / cols) * (ch + gap);
    ctx.save();
    ctx.translate(x + cw / 2, y + ch / 2);
    ctx.rotate((((i * 37) % 7) - 3) * 0.004);
    ctx.translate(-cw / 2, -ch / 2);
    ctx.fillStyle = d.kind === "report" ? "#eef1f6" : C.paper;
    ctx.fillRect(0, 0, cw, ch);
    ctx.fillStyle = TONE[d.tone];
    ctx.fillRect(0, 0, cw, 8);
    // pin
    ctx.fillStyle = "#5b7fff";
    ctx.beginPath();
    ctx.arc(cw / 2, 18, 7, 0, Math.PI * 2);
    ctx.fill();
    const pad = 16;
    ctx.textBaseline = "top";
    ctx.font = `600 22px ${FONT}`;
    ctx.fillStyle = "#4a5263";
    ctx.fillText(d.kind === "report" ? "변경 보고" : d.kind === "verdict" ? "토론 결론" : "끝난 일", pad, 32);
    if (d.status) {
      ctx.font = `700 22px ${FONT}`;
      const tw = ctx.measureText(d.status).width;
      ctx.strokeStyle = TONE[d.tone] === C.ok ? "#16a34a" : TONE[d.tone] === C.warn ? "#b7791f" : TONE[d.tone] === C.danger ? "#dc2626" : "#5b7fff";
      ctx.fillStyle = ctx.strokeStyle;
      ctx.lineWidth = 2;
      ctx.strokeRect(cw - pad - tw - 14, 28, tw + 14, 32);
      ctx.fillText(d.status, cw - pad - tw - 7, 33);
    }
    ctx.fillStyle = "#12151a";
    ctx.font = `700 26px ${FONT}`;
    let yy = 70;
    for (const l of wrap(ctx, d.title, cw - pad * 2, 2)) {
      ctx.fillText(l, pad, yy);
      yy += 32;
    }
    ctx.fillStyle = "#3a4150";
    ctx.font = `500 21px ${FONT}`;
    yy += 4;
    const room = Math.max(1, Math.floor((ch - yy - 10) / 27));
    for (const l of wrap(ctx, d.body, cw - pad * 2, room)) {
      ctx.fillText(l, pad, yy);
      yy += 27;
    }
    ctx.restore();
  });
}

function drawFloorLabel(text: string): HTMLCanvasElement {
  const [cv, ctx] = canvas(512, 128);
  ctx.font = `600 64px ${FONT}`;
  ctx.fillStyle = "rgba(139,147,161,0.55)";
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillText(text, 256, 64);
  return cv;
}

function findClip(clips: AnimationClip[], role: ClipRole): AnimationClip | undefined {
  for (const n of CLIPS[role]) {
    const c = clips.find((x) => x.name === n);
    if (c) return c;
  }
  return undefined;
}

interface Char {
  id: string;
  agent: OfficeAgent;
  kind: OfficeKind;
  group: Group;
  mixer: AnimationMixer | null;
  actions: Partial<Record<ClipRole, AnimationAction>>;
  owned: Array<Material | BufferGeometry>;
  playing: ClipRole | null;
  ring: Mesh;
  ringMat: MeshBasicMaterial;
  sel: Mesh;
  tag: Sprite;
  tagName: string;
  hit: Mesh;
  pos: Point;
  rot: number;
  path: Point[];
  goalKey: string;
  goal: Placement | null;
  el: HTMLDivElement;
  markerEl: HTMLSpanElement;
  bubbleEl: HTMLDivElement;
  shownBubble: string;
  shownMarker: string;
  errand: { doc: OfficeDoc; place: Placement; phase: "go" | "drop"; until: number } | null;
  queue: OfficeDoc[];
  leaving: number;
  scale: number;
  stuck: number;
  /** Closest it has come to the current waypoint: no progress for a while means stuck. */
  bestD: number;
  bob: number;
}

export async function startWorld(container: HTMLElement, overlay: HTMLElement, cb: WorldCallbacks): Promise<WorldApi> {
  const bodyFont = getComputedStyle(document.body).fontFamily;
  FONT = `${bodyFont ? `${bodyFont}, ` : ""}"Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif`;
  await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]).catch(() => undefined);

  // Models: Kenney CC0. A model that fails to load is left out; characters fall back to a code body.
  const loader = new GLTFLoader();
  const exists = async (url: string) => {
    try {
      const r = await fetch(url, { method: "HEAD" });
      return r.ok && !(r.headers.get("content-type") ?? "").includes("text/html");
    } catch {
      return false;
    }
  };
  const [robotRes, customs, ...furn] = await Promise.all([
    loader.loadAsync(FALLBACK_MODEL).then(
      (g) => g,
      () => null,
    ),
    Promise.all(KINDS.map(async (k) => [k, (await exists(lookOf(k).url)) ? await loader.loadAsync(lookOf(k).url).catch(() => null) : null] as const)),
    ...FURNITURE.map((n) => loader.loadAsync(`${MODELS}furniture/${n}.glb`).catch(() => null)),
  ]);
  const robot = robotRes as GLTF | null;
  const custom = new Map<OfficeKind, GLTF>();
  for (const [k, g] of customs) if (g) custom.set(k, g);
  const furniture = new Map<string, GLTF>();
  FURNITURE.forEach((n, i) => {
    const g = furn[i] as GLTF | null;
    if (g) furniture.set(n, g);
  });
  if (!robot) console.warn(`사무실: ${FALLBACK_MODEL}을 불러오지 못해 코드로 만든 몸을 씁니다`);

  const renderer = new WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.setClearColor(new Color(C.bg));
  renderer.domElement.style.display = "block";
  renderer.domElement.style.touchAction = "none";
  container.appendChild(renderer.domElement);

  const scene = new Scene();
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 300);
  const CAM_OFFSET = new Vector3(16, 19, 16);
  const HOME = new Vector3(0, 0, 0.5);
  camera.zoom = 1;

  scene.add(new HemisphereLight(0xffffff, new Color("#2a2f38"), 1.25));
  scene.add(new AmbientLight(0xffffff, 0.35));
  const sun = new DirectionalLight(0xffffff, 1.35);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -18, right: 18, top: 18, bottom: -18, near: 1, far: 80 });
  sun.shadow.bias = -0.0005;
  sun.position.set(8, 22, 10);
  scene.add(sun, sun.target);

  const lamb = (color: string) => new MeshLambertMaterial({ color });
  const mat = {
    floor: lamb(C.floor),
    floorAlt: lamb(C.floorAlt),
    wall: lamb(C.wall),
    edge: new LineBasicMaterial({ color: C.wallEdge }),
    dark: new LineBasicMaterial({ color: "#0b0d10" }),
    grid: new LineBasicMaterial({ color: C.grid }),
    desk: lamb("#4a4f59"),
    deskTop: lamb("#5b616d"),
    monitor: lamb("#15181e"),
    table: lamb("#525866"),
    frame: lamb("#9aa1ad"),
  };

  const box = (w: number, h: number, d: number, m: Material, edge: LineBasicMaterial | null = mat.edge) => {
    const g = new BoxGeometry(w, h, d);
    const mesh = new Mesh(g, m);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (edge) mesh.add(new LineSegments(new EdgesGeometry(g), edge));
    return mesh;
  };

  // Floor with a 1 m grid; a slightly different floor under the meeting and shared tables.
  {
    const w = ROOM.x1 - ROOM.x0;
    const d = ROOM.z1 - ROOM.z0;
    const floor = new Mesh(new PlaneGeometry(w, d), mat.floor);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set((ROOM.x0 + ROOM.x1) / 2, 0, (ROOM.z0 + ROOM.z1) / 2);
    floor.receiveShadow = true;
    scene.add(floor);
    const zone = new Mesh(new PlaneGeometry(7, 14.4), mat.floorAlt);
    zone.rotation.x = -Math.PI / 2;
    zone.position.set(7.8, 0.002, -0.4);
    zone.receiveShadow = true;
    scene.add(zone);
    const pts: number[] = [];
    for (let x = ROOM.x0; x <= ROOM.x1; x++) pts.push(x, 0.004, ROOM.z0, x, 0.004, ROOM.z1);
    for (let z = ROOM.z0; z <= ROOM.z1; z++) pts.push(ROOM.x0, 0.004, z, ROOM.x1, 0.004, z);
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(pts, 3));
    scene.add(new LineSegments(g, mat.grid));
  }

  // Walls: tall north and west (the ones the camera looks at), low skirting east and south.
  {
    const T = 0.14;
    const H = ROOM.wallH;
    const north = box(ROOM.x1 - ROOM.x0 + T, H, T, mat.wall);
    north.position.set((ROOM.x0 + ROOM.x1) / 2, H / 2, ROOM.z0 - T / 2);
    const west = box(T, H, ROOM.z1 - ROOM.z0, mat.wall);
    west.position.set(ROOM.x0 - T / 2, H / 2, (ROOM.z0 + ROOM.z1) / 2);
    const east = box(T, 0.3, ROOM.z1 - ROOM.z0, mat.wall);
    east.position.set(ROOM.x1 + T / 2, 0.15, (ROOM.z0 + ROOM.z1) / 2);
    // South: low wall with a gap for the door at the east end.
    const southW = DOOR.x - 0.9 - ROOM.x0;
    const south = box(southW, 0.3, T, mat.wall);
    south.position.set(ROOM.x0 + southW / 2, 0.15, ROOM.z1 + T / 2);
    scene.add(north, west, east, south);
  }

  // Furniture models: rescaled to the sizes in layout.ts, colors kept but darkened for the dark page.
  const darkened = new Map<string, Material>();
  const darken = (src: Material) => {
    let m = darkened.get(src.uuid);
    if (m) return m;
    const col = ((src as MeshLambertMaterial).color ?? new Color(0xaaaaaa)).clone().multiplyScalar(0.72);
    m = new MeshLambertMaterial({ color: col });
    darkened.set(src.uuid, m);
    return m;
  };
  const prepared = new Map<string, { root: Object3D; size: Vector3; center: Vector3; min: Vector3 }>();
  for (const [name, g] of furniture) {
    g.scene.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(darken) : darken(mesh.material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    });
    const b = new Box3().setFromObject(g.scene);
    prepared.set(name, { root: g.scene, size: b.getSize(new Vector3()), center: b.getCenter(new Vector3()), min: b.min.clone() });
  }
  /** Place a furniture model, scaled so its longer floor side is `long` meters (or its height `h`). */
  const prop = (name: string, x: number, z: number, rot: number, size: { long?: number; h?: number }) => {
    const src = prepared.get(name);
    if (!src) return null;
    const inner = src.root.clone();
    inner.position.set(-src.center.x, -src.min.y, -src.center.z);
    const outer = new Group();
    outer.add(inner);
    const long = Math.max(src.size.x, src.size.z) || 1;
    outer.scale.setScalar(size.long ? size.long / long : (size.h ?? 1) / (src.size.y || 1));
    outer.rotation.y = rot;
    outer.position.set(x, 0, z);
    scene.add(outer);
    return { outer, size: src.size };
  };

  // Desks with a monitor whose screen lights up while the AI types.
  const screens: MeshBasicMaterial[] = [];
  const addDesk = (x: number, z: number) => {
    const placed = prop("desk", x, z, 0, { long: DESK_W });
    if (placed && placed.size.z > placed.size.x) placed.outer.rotation.y = Math.PI / 2;
    if (!placed) {
      const top = box(DESK_W, 0.06, DESK_D, mat.deskTop);
      top.position.set(x, 0.74, z);
      const legs = box(DESK_W - 0.1, 0.7, DESK_D - 0.2, mat.desk);
      legs.position.set(x, 0.36, z);
      scene.add(top, legs);
    }
    const chair = prop("chairDesk", x, z + SEAT_OFFSET + 0.12, Math.PI, { h: 0.95 });
    if (!chair) {
      const seat = box(0.45, 0.45, 0.45, mat.desk);
      seat.position.set(x, 0.225, z + SEAT_OFFSET + 0.12);
      scene.add(seat);
    }
    const mon = box(0.62, 0.38, 0.04, mat.monitor, mat.dark);
    mon.position.set(x, 0.75 + 0.06 + 0.24, z - 0.12);
    const stand = box(0.06, 0.1, 0.06, mat.monitor, null);
    stand.position.set(x, 0.8, z - 0.12);
    const sm = new MeshBasicMaterial({ color: C.screenOff });
    const screen = new Mesh(new PlaneGeometry(0.56, 0.32), sm);
    screen.position.set(x, 0.75 + 0.06 + 0.24, z - 0.12 + 0.022);
    scene.add(mon, stand, screen);
    screens.push(sm);
  };
  for (const d of DESKS) addDesk(d.x, d.z);
  addDesk(PERSON_DESK.x, PERSON_DESK.z);
  addDesk(BOSS_DESK.x, BOSS_DESK.z);
  const personScreen = screens[DESKS.length];
  const bossScreen = screens[DESKS.length + 1];
  personScreen.color.set("#2b3550");

  // Whiteboards on the north wall, one per desk.
  const boards = WHITEBOARDS.map((w) => {
    const frame = box(WHITEBOARD_W + 0.08, WHITEBOARD_H + 0.08, 0.05, mat.frame, mat.dark);
    frame.position.set(w.x, WHITEBOARD_Y, ROOM.z0 + 0.03);
    const [cv, ctx] = canvas(512, Math.round((512 * WHITEBOARD_H) / WHITEBOARD_W));
    drawWhiteboard(cv, ctx, null);
    const tex = texture(cv);
    const face = new Mesh(new PlaneGeometry(WHITEBOARD_W, WHITEBOARD_H), new MeshBasicMaterial({ map: tex }));
    face.position.set(w.x, WHITEBOARD_Y, ROOM.z0 + 0.06);
    const tray = box(WHITEBOARD_W * 0.8, 0.03, 0.08, mat.frame, null);
    tray.position.set(w.x, WHITEBOARD_Y - WHITEBOARD_H / 2 - 0.05, ROOM.z0 + 0.08);
    scene.add(frame, face, tray);
    return { cv, ctx, tex, key: "" };
  });

  // The document wall on the west wall.
  const docWall = (() => {
    const frame = box(0.05, DOC_BOARD.h + 0.1, DOC_BOARD.w + 0.1, mat.frame, mat.dark);
    frame.position.set(ROOM.x0 + 0.03, DOC_BOARD.y, DOC_BOARD.zc);
    const [cv, ctx] = canvas(2400, Math.round((2400 * DOC_BOARD.h) / DOC_BOARD.w));
    drawDocWall(cv, ctx, []);
    const tex = texture(cv);
    const face = new Mesh(new PlaneGeometry(DOC_BOARD.w, DOC_BOARD.h), new MeshBasicMaterial({ map: tex }));
    face.rotation.y = Math.PI / 2;
    face.position.set(ROOM.x0 + 0.06, DOC_BOARD.y, DOC_BOARD.zc);
    scene.add(frame, face);
    return { cv, ctx, tex, key: "" };
  })();

  // Round meeting table with chairs.
  {
    const top = new Mesh(new CylinderGeometry(MEETING.r, MEETING.r, 0.06, 40), mat.table);
    top.position.set(MEETING.x, 0.74, MEETING.z);
    top.castShadow = top.receiveShadow = true;
    top.add(new LineSegments(new EdgesGeometry(top.geometry, 30), mat.edge));
    const leg = new Mesh(new CylinderGeometry(0.12, 0.3, 0.72, 16), mat.desk);
    leg.position.set(MEETING.x, 0.36, MEETING.z);
    leg.castShadow = true;
    scene.add(top, leg);
    for (let i = 0; i < MEETING.seats; i++) {
      const a = (i / MEETING.seats) * Math.PI * 2 + Math.PI / 6;
      const x = MEETING.x + Math.cos(a) * (MEETING.seatR + 0.12);
      const z = MEETING.z + Math.sin(a) * (MEETING.seatR + 0.12);
      prop("chairDesk", x, z, Math.atan2(MEETING.x - x, MEETING.z - z) + Math.PI, { h: 0.95 });
    }
  }

  // Shared table where finished work is put down; papers pile up on it.
  const papers: Mesh[] = [];
  const paperMat = new MeshBasicMaterial({ color: C.paper });
  {
    const top = box(TABLE.w, 0.06, TABLE.d, mat.table);
    top.position.set(TABLE.x, 0.74, TABLE.z);
    const legs = box(TABLE.w - 0.2, 0.71, TABLE.d - 0.2, mat.desk, null);
    legs.position.set(TABLE.x, 0.355, TABLE.z);
    scene.add(top, legs);
    for (let i = 0; i < 8; i++) {
      const p = new Mesh(new PlaneGeometry(0.3, 0.4), paperMat);
      p.rotation.x = -Math.PI / 2;
      p.rotation.z = ((i * 53) % 11) * 0.05 - 0.25;
      p.position.set(TABLE.x - 1.0 + (i % 4) * 0.66, 0.775 + i * 0.001, TABLE.z + (i < 4 ? -0.22 : 0.22));
      p.visible = false;
      scene.add(p);
      papers.push(p);
    }
  }

  // A few things that make it an office.
  prop("loungeSofa", LOUNGE.x, ROOM.z1 - 0.45, Math.PI, { long: 2.6 });
  prop("tableCoffee", LOUNGE.x, ROOM.z1 - 1.6, 0, { long: 1.1 });
  prop("pottedPlant", ROOM.x0 + 0.6, ROOM.z0 + 0.6, 0, { h: 1.2 });
  prop("pottedPlant", ROOM.x1 - 0.6, ROOM.z0 + 0.6, 0, { h: 1.2 });
  prop("plantSmall1", ROOM.x0 + 0.5, ROOM.z1 - 0.5, 0, { h: 0.7 });
  prop("lampSquareFloor", ROOM.x1 - 0.5, ROOM.z1 - 3.2, 0, { h: 1.6 });
  prop("bookcaseOpen", ROOM.x0 + 0.35, 4.6, Math.PI / 2, { long: 1.6 });
  prop("cardboardBoxClosed", ROOM.x1 - 0.6, 1.2, 0.3, { long: 0.6 });

  const labels: Array<[string, number, number]> = [
    ["회의 탁자", MEETING.x, MEETING.z + MEETING.seatR + 0.9],
    ["공용 탁자", TABLE.x, TABLE.z + 1.65],
    ["사람", PERSON_DESK.x, PERSON_DESK.z + 1.9],
    ["총괄 AI", BOSS_DESK.x, BOSS_DESK.z + 1.9],
    ["문서 벽", ROOM.x0 + 1.6, DOC_BOARD.zc + DOC_BOARD.w / 2 + 0.5],
    ["쉼터", LOUNGE.x, ROOM.z1 - 2.7],
    ["입구", DOOR.x, ROOM.z1 - 0.35],
  ];
  for (const [text, x, z] of labels) {
    const m = new Mesh(new PlaneGeometry(2.0, 0.5), new MeshBasicMaterial({ map: texture(drawFloorLabel(text)), transparent: true, depthWrite: false }));
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, 0.01, z);
    scene.add(m);
  }

  // Walking
  const nav = new NavGrid(ROOM, 0.25, furnitureRects(), AGENT_RADIUS);
  const blocked = (x: number, z: number) => nav.blockedAt(x, z, AGENT_RADIUS * 0.85);

  // Characters
  const chars = new Map<string, Char>();
  const ringGeo = new RingGeometry(0.34, 0.42, 36);
  const selGeo = new RingGeometry(0.5, 0.56, 40);
  const hitGeo = new CapsuleGeometry(0.34, 0.9, 4, 8);
  const hitMat = new MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const selMat = new MeshBasicMaterial({ color: C.fg });

  const makeBody = (kind: OfficeKind): { obj: Object3D; mixer: AnimationMixer | null; actions: Char["actions"]; owned: Array<Material | BufferGeometry> } => {
    const look = lookOf(kind);
    const src = custom.get(kind) ?? robot;
    if (!src) {
      const g = new Group();
      const bm = new MeshLambertMaterial({ color: look.tint });
      const hm = lamb("#d5d9df");
      const b = new Mesh(new CapsuleGeometry(0.24, 0.55, 4, 12), bm);
      b.position.y = 0.55;
      const h = new Mesh(new SphereGeometry(0.19, 16, 12), hm);
      h.position.y = 1.15;
      b.castShadow = h.castShadow = true;
      g.add(b, h);
      return { obj: g, mixer: null, actions: {}, owned: [bm, hm, b.geometry, h.geometry] };
    }
    const model = cloneSkinned(src.scene);
    const tintIt = look.tintModel && !custom.has(kind);
    const owned: Material[] = [];
    model.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      mesh.frustumCulled = false;
      if (tintIt) {
        const one = (m: Material) => {
          const c = m.clone() as Material & { color?: Color };
          c.color?.copy(new Color("#ffffff").lerp(new Color(look.tint), 0.72));
          owned.push(c);
          return c;
        };
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map(one) : one(mesh.material);
      }
    });
    // A rigged model (FBX from Mixamo or Meshy keeps a 0.01 unit scale on the skeleton) is measured as it
    // is drawn, with the bones applied; its raw geometry box can be 100 times off.
    let skinned = false;
    model.traverse((o) => {
      if ((o as Mesh & { isSkinnedMesh?: boolean }).isSkinnedMesh) skinned = true;
    });
    model.updateMatrixWorld(true);
    const b = new Box3().setFromObject(model, skinned);
    const size = b.getSize(new Vector3());
    const holder = new Group();
    model.position.set(-(b.min.x + b.max.x) / 2, -b.min.y, -(b.min.z + b.max.z) / 2);
    holder.add(model);
    holder.scale.setScalar(Math.min(MODEL_H / (size.y || 1), MODEL_W / (Math.max(size.x, size.z) || 1)));
    const mixer = new AnimationMixer(model);
    const actions: Char["actions"] = {};
    for (const role of Object.keys(CLIPS) as ClipRole[]) {
      const clip = findClip(src.animations, role);
      if (clip) actions[role] = mixer.clipAction(clip);
    }
    return { obj: holder, mixer, actions, owned };
  };

  const makeChar = (a: OfficeAgent, at: Point): Char => {
    const look = lookOf(a.kind);
    const group = new Group();
    const { obj, mixer, actions, owned } = makeBody(a.kind);
    group.add(obj);
    const ringMat = new MeshBasicMaterial({ color: look.tint, transparent: true, opacity: 0.9 });
    const ring = new Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.012;
    const sel = new Mesh(selGeo, selMat);
    sel.rotation.x = -Math.PI / 2;
    sel.position.y = 0.014;
    sel.visible = false;
    const tag = new Sprite(new SpriteMaterial({ map: texture(drawTag(a.name, look.tint)), depthTest: false, transparent: true }));
    tag.scale.set(2.6, 0.57, 1);
    tag.position.y = MODEL_H + 0.42;
    tag.renderOrder = 10;
    const hit = new Mesh(hitGeo, hitMat);
    hit.position.y = 0.75;
    hit.userData.charId = a.id;
    group.add(ring, sel, tag, hit);
    group.position.set(at.x, 0, at.z);
    scene.add(group);
    const el = document.createElement("div");
    el.className = "office-float";
    const markerEl = document.createElement("span");
    markerEl.className = "office-marker";
    const bubbleEl = document.createElement("div");
    bubbleEl.className = "office-bubble";
    el.append(markerEl, bubbleEl);
    overlay.appendChild(el);
    return {
      id: a.id,
      agent: a,
      kind: a.kind,
      group,
      mixer,
      actions,
      owned,
      playing: null,
      ring,
      ringMat,
      sel,
      tag,
      tagName: a.name,
      hit,
      pos: { ...at },
      rot: Math.PI,
      path: [],
      goalKey: "",
      goal: null,
      el,
      markerEl,
      bubbleEl,
      shownBubble: "",
      shownMarker: "",
      errand: null,
      queue: [],
      leaving: 0,
      scale: 1,
      stuck: 0,
      bestD: Infinity,
      bob: Math.random() * 10,
    };
  };

  const removeChar = (c: Char) => {
    c.mixer?.stopAllAction();
    scene.remove(c.group);
    // Only what this character owns: skinned clones share geometry with the loaded model.
    for (const m of c.owned) m.dispose();
    const tm = c.tag.material as SpriteMaterial;
    tm.map?.dispose();
    tm.dispose();
    c.ringMat.dispose();
    c.el.remove();
    chars.delete(c.id);
    if (selected === c.id) {
      selected = null;
      cb.onSelect(null);
    }
  };

  const play = (c: Char, role: ClipRole) => {
    if (c.playing === role || !c.mixer) return;
    const next = c.actions[role] ?? c.actions.idle;
    const prev = c.playing ? (c.actions[c.playing] ?? c.actions.idle) : null;
    c.playing = role;
    if (!next || next === prev) return;
    next.reset().play();
    if (prev) prev.crossFadeTo(next, 0.18, false);
  };

  // State
  let seating: Seating = { desks: {}, lounge: {} };
  let places = new Map<string, Placement>();
  let known: Set<string> | null = null;
  const visibleDocs = new Map<string, OfficeDoc>();
  let allDocs: OfficeDoc[] = [];
  let tablePapers = 0;
  let selected: string | null = null;
  let follow = false;
  const errandSlots = new Map<string, string>(); // slot key -> char id

  const redrawDocs = () => {
    const shown = allDocs.filter((d) => visibleDocs.has(d.id));
    const key = shown.map((d) => `${d.id}:${d.status}`).join("|");
    if (key === docWall.key) return;
    docWall.key = key;
    drawDocWall(docWall.cv, docWall.ctx, shown);
    docWall.tex.needsUpdate = true;
  };

  const redrawBoards = () => {
    const byDesk = new Map<number, Char>();
    for (const c of chars.values()) {
      const d = seating.desks[c.id];
      if (d !== undefined && d >= 0) byDesk.set(d, c);
    }
    boards.forEach((b, i) => {
      const c = byDesk.get(i);
      const text = c && c.agent.board && c.agent.activity === "thinking" ? c.agent.board : null;
      const who = c && text ? { name: c.agent.name, tint: lookOf(c.kind).tint, text } : null;
      const key = who ? `${who.name}|${who.text}` : "";
      if (key === b.key) return;
      b.key = key;
      drawWhiteboard(b.cv, b.ctx, who);
      b.tex.needsUpdate = true;
    });
  };

  let first = true;
  const update = (s: OfficeScene) => {
    const placed = placeAgents(s.agents, seating);
    seating = placed.seating;
    places = placed.places;
    const ids = new Set(s.agents.map((a) => a.id));
    for (const a of s.agents) {
      let c = chars.get(a.id);
      if (!c) {
        const target = places.get(a.id);
        c = makeChar(a, first && target ? target : DOOR);
        if (first && target) c.rot = target.rot;
        chars.set(a.id, c);
      }
      c.leaving = 0;
      c.agent = a;
      if (c.tagName !== a.name) {
        c.tagName = a.name;
        const m = c.tag.material as SpriteMaterial;
        m.map?.dispose();
        m.map = texture(drawTag(a.name, lookOf(a.kind).tint));
        m.needsUpdate = true;
      }
      const ringColor = a.activity === "error" ? C.danger : a.activity === "waiting" ? C.warn : lookOf(a.kind).tint;
      c.ringMat.color.set(ringColor);
      const marker = a.marker ?? "";
      if (marker !== c.shownMarker) {
        c.shownMarker = marker;
        c.markerEl.textContent = marker;
        c.markerEl.dataset.tone = a.activity === "error" ? "danger" : "warn";
        c.markerEl.style.display = marker ? "" : "none";
      }
      const bubble = a.bubble?.text ?? "";
      if (bubble !== c.shownBubble) {
        c.shownBubble = bubble;
        c.bubbleEl.textContent = bubble;
        c.bubbleEl.style.display = bubble ? "" : "none";
      }
    }
    for (const c of chars.values()) if (!ids.has(c.id) && !c.leaving) c.leaving = performance.now();

    // Documents: the first time everything is already on the wall; later each new one is carried in.
    allDocs = s.docs;
    const { carry, instant } = newDocs(known, s.docs);
    for (const d of instant) visibleDocs.set(d.id, d);
    if (first) tablePapers = Math.min(papers.length, s.docs.filter((d) => d.kind !== "report").length);
    for (const d of carry) {
      const carrier = chars.get(d.by) ?? chars.get(BOSS_ID);
      if (carrier) carrier.queue.push(d);
      else visibleDocs.set(d.id, d);
    }
    known = new Set([...(known ?? []), ...s.docs.map((d) => d.id)]);
    for (const id of [...visibleDocs.keys()]) if (!s.docs.some((d) => d.id === id)) visibleDocs.delete(id);
    for (const d of s.docs) if (visibleDocs.has(d.id)) visibleDocs.set(d.id, d);
    papers.forEach((p, i) => (p.visible = i < tablePapers));
    redrawDocs();
    redrawBoards();

    // Monitors
    const deskOf = new Map<number, OfficeAgent>();
    for (const a of s.agents) {
      const d = seating.desks[a.id];
      if (d !== undefined && d >= 0) deskOf.set(d, a);
    }
    screenState = DESKS.map((_, i) => deskOf.get(i) ?? null);
    bossAgent = s.agents.find((a) => a.id === BOSS_ID) ?? null;
    first = false;
  };
  let screenState: Array<OfficeAgent | null> = [];
  let bossAgent: OfficeAgent | null = null;

  const screenColor = (a: OfficeAgent | null, t: number) => {
    if (!a) return C.screenOff;
    const tint = new Color(lookOf(a.kind).tint);
    switch (a.activity) {
      case "typing":
        return tint.multiplyScalar(0.75 + 0.25 * Math.abs(Math.sin(t * 9 + a.order))).getStyle();
      case "thinking":
      case "debating":
      case "visiting":
        return tint.multiplyScalar(0.35).getStyle();
      case "waiting":
        return new Color(C.warn).multiplyScalar(0.55).getStyle();
      case "error":
        return new Color(C.danger).multiplyScalar(0.7).getStyle();
      case "done":
        return new Color(C.ok).multiplyScalar(0.35).getStyle();
      default:
        return "#1b2130";
    }
  };

  // Input: click a character to select it, drag to move the view, wheel or pinch to zoom.
  const ray = new Raycaster();
  const ndc = new Vector2();
  const pointers = new Map<number, { x: number; y: number }>();
  let press: { x: number; y: number; moved: boolean } | null = null;
  let pinch = 0;
  const camTarget = HOME.clone();
  const home = HOME.clone();
  const onDown = (e: PointerEvent) => {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    renderer.domElement.setPointerCapture(e.pointerId);
    if (pointers.size === 1) press = { x: e.clientX, y: e.clientY, moved: false };
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = Math.hypot(a.x - b.x, a.y - b.y);
      press = null;
    }
  };
  const onMove = (e: PointerEvent) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch > 0) zoomBy(d / pinch);
      pinch = d;
      return;
    }
    if (!press) return;
    if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6) press.moved = true;
    if (press.moved) {
      // Screen drag → floor movement along the camera's right and up directions.
      const h = container.clientHeight || 1;
      const worldPerPx = (camera.top - camera.bottom) / camera.zoom / h;
      const right = new Vector3(1, 0, -1).normalize();
      const up = new Vector3(-1, 0, -1).normalize();
      const mv = right.multiplyScalar(-dx * worldPerPx).add(up.multiplyScalar(dy * worldPerPx * 1.35));
      home.add(mv);
      home.x = Math.max(ROOM.x0, Math.min(ROOM.x1, home.x));
      home.z = Math.max(ROOM.z0, Math.min(ROOM.z1, home.z));
      follow = false;
    }
  };
  const onUp = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = 0;
    const p = press;
    press = null;
    if (!p || p.moved || pointers.size) return;
    const rect = renderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hits = ray.intersectObjects(
      [...chars.values()].filter((c) => !c.leaving).map((c) => c.hit),
      false,
    );
    const id = (hits[0]?.object.userData.charId as string | undefined) ?? null;
    select(id);
    cb.onSelect(id);
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    zoomBy(e.deltaY > 0 ? 0.9 : 1.1);
  };
  const zoomBy = (f: number) => {
    camera.zoom = Math.min(1.8, Math.max(0.55, camera.zoom * f));
    camera.updateProjectionMatrix();
  };
  const select = (id: string | null) => {
    selected = id && chars.has(id) ? id : null;
    for (const c of chars.values()) c.sel.visible = c.id === selected;
    follow = !!selected;
  };
  renderer.domElement.addEventListener("pointerdown", onDown);
  renderer.domElement.addEventListener("pointermove", onMove);
  renderer.domElement.addEventListener("pointerup", onUp);
  renderer.domElement.addEventListener("pointercancel", onUp);
  renderer.domElement.addEventListener("wheel", onWheel, { passive: false });

  let VIEW = 9;
  const resize = () => {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    const a = w / h;
    // Fit the whole room at zoom 1 (about 31 m across, 21 m high). A tall phone screen shows about
    // two thirds of the width instead of a tiny whole room; drag to see the rest.
    VIEW = Math.max(10.8, Math.min(15.5 / a, 17));
    camera.left = -VIEW * a;
    camera.right = VIEW * a;
    camera.top = VIEW;
    camera.bottom = -VIEW;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  };
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  // Per-frame
  const tmp = new Vector3();
  let last = performance.now();
  let raf = 0;
  const slotKey = (p: Placement) => `${p.x.toFixed(2)},${p.z.toFixed(2)}`;
  const freeSlot = (list: Placement[], id: string) => {
    for (const p of list) {
      const k = slotKey(p);
      const owner = errandSlots.get(k);
      if (!owner || owner === id || !chars.has(owner)) {
        errandSlots.set(k, id);
        return p;
      }
    }
    return null;
  };

  const tick = (now: number) => {
    raf = requestAnimationFrame(tick);
    // The first frame's timestamp can be earlier than the start time: never step backwards.
    const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
    last = Math.max(last, now);
    const t = now / 1000;

    // Errands: carry a finished document to the table, or pin a report on the wall.
    for (const c of chars.values()) {
      if (c.leaving) continue;
      if (!c.errand && c.queue.length) {
        const doc = c.queue[0];
        const place = freeSlot(doc.kind === "report" ? WALL_SLOTS : TABLE_SLOTS, c.id);
        if (place) {
          c.queue.shift();
          c.errand = { doc, place, phase: "go", until: 0 };
        }
      }
      if (c.errand?.phase === "drop" && now >= c.errand.until) {
        const d = c.errand.doc;
        visibleDocs.set(d.id, allDocs.find((x) => x.id === d.id) ?? d);
        if (d.kind !== "report") tablePapers = Math.min(papers.length, tablePapers + 1);
        papers.forEach((p, i) => (p.visible = i < tablePapers));
        errandSlots.delete(slotKey(c.errand.place));
        c.errand = null;
        redrawDocs();
      }
    }

    // Goals and paths
    const still: Point[] = [];
    for (const c of chars.values()) if (!c.path.length && !c.leaving) still.push(c.pos);
    for (const c of chars.values()) {
      const goal: Placement | null = c.leaving ? { x: DOOR.x, z: DOOR.z, rot: 0, pose: "stand", zone: "lounge" } : (c.errand?.place ?? places.get(c.id) ?? null);
      if (!goal) continue;
      const key = `${slotKey(goal)}:${goal.pose}`;
      if (key !== c.goalKey) {
        c.goalKey = key;
        c.goal = goal;
        c.path = nav.path(
          c.pos,
          goal,
          still.filter((p) => p !== c.pos),
        );
        c.stuck = 0;
        c.bestD = Infinity;
      }
    }

    // Move
    for (const c of chars.values()) {
      const wp = c.path[0];
      if (!wp) continue;
      const dx = wp.x - c.pos.x;
      const dz = wp.z - c.pos.z;
      const d = Math.hypot(dx, dz);
      const step = SPEED * dt;
      if (d <= step || d < 1e-6) {
        c.pos.x = wp.x;
        c.pos.z = wp.z;
        c.path.shift();
        c.bestD = Infinity;
        c.stuck = 0;
        continue;
      }
      const nx = c.pos.x + (dx / d) * step;
      const nz = c.pos.z + (dz / d) * step;
      const finalLeg = c.path.length === 1;
      // The last few steps into a seat may brush furniture; everything else slides along it.
      if (finalLeg && d < 1.2) {
        c.pos.x = nx;
        c.pos.z = nz;
      } else if (!blocked(nx, nz)) {
        c.pos.x = nx;
        c.pos.z = nz;
      } else if (!blocked(nx, c.pos.z)) c.pos.x = nx;
      else if (!blocked(c.pos.x, nz)) c.pos.z = nz;
      // Sliding along a table edge also counts as stuck when it brings the waypoint no closer.
      const left = Math.hypot(wp.x - c.pos.x, wp.z - c.pos.z);
      if (left < c.bestD - 0.03) {
        c.bestD = left;
        c.stuck = 0;
      } else c.stuck += dt;
      const want = Math.atan2(dx, dz);
      let dr = want - c.rot;
      dr = Math.atan2(Math.sin(dr), Math.cos(dr));
      c.rot += dr * Math.min(1, dt * 10);
      if (c.stuck > 0.6 && c.goal) {
        c.stuck = 0;
        c.bestD = Infinity;
        c.path = nav.path(c.pos, c.goal, still.filter((p) => p !== c.pos));
      }
    }

    // Keep characters apart: arrived ones hold their spot, walkers step around them.
    const bodies: Array<Body & { c: Char }> = [];
    for (const c of chars.values()) if (c.scale > 0.05) bodies.push({ id: c.id, x: c.pos.x, z: c.pos.z, fixed: !c.path.length, c });
    separate(bodies, AGENT_RADIUS, blocked);
    for (const b of bodies) {
      if (!b.fixed) {
        b.c.pos.x = b.x;
        b.c.pos.z = b.z;
      }
    }

    // Arrive, face, animate
    for (const c of chars.values()) {
      const moving = c.path.length > 0;
      if (!moving && c.goal) {
        let want = c.goal.rot;
        const other = c.agent.facing ? chars.get(c.agent.facing) : undefined;
        if (other && !c.errand && c.goal.zone !== "meeting") want = Math.atan2(other.pos.x - c.pos.x, other.pos.z - c.pos.z);
        let dr = want - c.rot;
        dr = Math.atan2(Math.sin(dr), Math.cos(dr));
        c.rot += dr * Math.min(1, dt * 6);
        if (c.errand && c.errand.phase === "go") {
          c.errand.phase = "drop";
          c.errand.until = now + 1600;
        }
      }
      let role: ClipRole = "idle";
      if (moving) role = "walk";
      else if (c.errand?.phase === "drop") role = "drop";
      else if (c.goal?.pose === "sit" && !c.leaving) role = "sit";
      else if (c.goal?.zone === "whiteboard") role = "write";
      else if (c.agent.activity === "visiting") role = "no";
      else if (c.agent.activity === "done" && c.agent.bubble) role = "yes";
      play(c, role);
      c.mixer?.update(dt);
      // Without a sit clip, lower the body a little so sitting still reads as sitting. Without a walk clip
      // (the code body, or a custom model with no skeleton) a small hop reads as walking.
      const sitDrop = role === "sit" && !c.actions.sit ? -0.18 : 0;
      const bob = !c.actions.walk && moving ? Math.abs(Math.sin((c.bob += dt * 11))) * 0.05 : 0;
      if (c.leaving) {
        const gone = !moving || now - c.leaving > 9000;
        if (gone) c.scale = Math.max(0, c.scale - dt * 3);
      } else c.scale = Math.min(1, c.scale + dt * 3);
      c.group.position.set(c.pos.x, sitDrop + bob, c.pos.z);
      c.group.rotation.y = c.rot;
      c.group.scale.setScalar(Math.max(0.001, c.scale));
      // The name tag and ring stay upright and unrotated relative to the floor.
      c.tag.position.y = MODEL_H + 0.42 - sitDrop;
    }
    for (const c of [...chars.values()]) if (c.leaving && c.scale <= 0) removeChar(c);

    // Monitors
    screenState.forEach((a, i) => screens[i].color.set(screenColor(a, t)));
    bossScreen.color.set(screenColor(bossAgent, t));

    // Camera
    const sel = selected ? chars.get(selected) : undefined;
    const focus = follow && sel ? tmp.set(sel.pos.x, 0, sel.pos.z) : home;
    camTarget.lerp(focus, Math.min(1, dt * 4));
    camera.position.copy(camTarget).add(CAM_OFFSET);
    camera.lookAt(camTarget);
    renderer.render(scene, camera);

    // HTML overlay above heads
    const w = container.clientWidth;
    const h = container.clientHeight;
    for (const c of chars.values()) {
      const show = (c.shownBubble || c.shownMarker) && c.scale > 0.5;
      if (!show) {
        if (c.el.style.visibility !== "hidden") c.el.style.visibility = "hidden";
        continue;
      }
      tmp.set(c.pos.x, MODEL_H + 0.7, c.pos.z).project(camera);
      // Keep the bubble on screen near the edges (half its width is at most 115px).
      const half = Math.min(115, w / 2);
      const x = Math.max(half, Math.min(w - half, (tmp.x * 0.5 + 0.5) * w));
      const y = (-tmp.y * 0.5 + 0.5) * h;
      const sx = (tmp.x * 0.5 + 0.5) * w;
      c.el.style.visibility = sx < -40 || sx > w + 40 || y < -40 || y > h + 80 ? "hidden" : "visible";
      c.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
      c.el.style.zIndex = String(1000 + Math.round(tmp.z * -500));
    }
  };
  raf = requestAnimationFrame(tick);

  return {
    update,
    select(id) {
      select(id);
    },
    resetView() {
      home.copy(HOME);
      follow = false;
      camera.zoom = 1;
      camera.updateProjectionMatrix();
    },
    zoomBy,
    dispose() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      renderer.domElement.removeEventListener("pointermove", onMove);
      renderer.domElement.removeEventListener("pointerup", onUp);
      renderer.domElement.removeEventListener("pointercancel", onUp);
      renderer.domElement.removeEventListener("wheel", onWheel);
      for (const c of chars.values()) {
        c.mixer?.stopAllAction();
        c.el.remove();
      }
      chars.clear();
      // Free every geometry, material and texture the scene holds (models included).
      const geos = new Set<BufferGeometry>();
      const mats = new Set<Material>();
      scene.traverse((o) => {
        const m = o as Mesh;
        if (m.geometry) geos.add(m.geometry);
        const ms = (m as { material?: Material | Material[] }).material;
        for (const x of ms ? (Array.isArray(ms) ? ms : [ms]) : []) mats.add(x);
      });
      for (const g of [robot, ...custom.values(), ...furniture.values()])
        g?.scene.traverse((o) => {
          const m = o as Mesh;
          if (m.geometry) geos.add(m.geometry);
          const ms = (m as { material?: Material | Material[] }).material;
          for (const x of ms ? (Array.isArray(ms) ? ms : [ms]) : []) mats.add(x);
        });
      for (const g of geos) g.dispose();
      for (const m of mats) {
        for (const v of Object.values(m)) if (v && typeof v === "object" && (v as Texture).isTexture) (v as Texture).dispose();
        m.dispose();
      }
      for (const m of [ringGeo, selGeo, hitGeo]) m.dispose();
      for (const m of [hitMat, selMat, paperMat, ...Object.values(mat)]) m.dispose();
      for (const b of boards) b.tex.dispose();
      docWall.tex.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
