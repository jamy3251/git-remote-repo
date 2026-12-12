/**
 * The office floor as data: where desks, whiteboards, the meeting table, the shared table, the
 * document wall and the person's desk are, and the spot each character stands or sits on.
 * Pure (no three.js) so placement rules can be unit-tested.
 *
 * Coordinates are meters on the floor: x grows to the right (east), z grows toward the camera
 * (south). The camera looks from the south-east, so the north and west walls are the tall ones.
 */
import type { OfficeAgent } from "./behavior";

export interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}
export interface Point {
  x: number;
  z: number;
}
/** Where a character ends up: position, facing (radians, 0 = facing +z / south) and pose. */
export interface Placement extends Point {
  rot: number;
  pose: "sit" | "stand";
  zone: "desk" | "whiteboard" | "person" | "meeting" | "visit" | "boss" | "lounge" | "table" | "wall";
}

export const ROOM: Rect & { wallH: number } = { x0: -12, z0: -9, x1: 12, z1: 9, wallH: 2.8 };
/** Character radius used for collision and separation. */
export const AGENT_RADIUS = 0.3;

const FACE_NORTH = Math.PI;
const FACE_SOUTH = 0;
const FACE_EAST = Math.PI / 2;
const FACE_WEST = -Math.PI / 2;

/** Twelve work desks in a 4 x 3 grid. The seat is south of the desk, facing the monitor (north). */
export const DESKS: Point[] = [];
for (const z of [-5.4, -1.9, 1.6]) for (const x of [-8, -5, -2, 1]) DESKS.push({ x, z });
export const DESK_W = 1.6;
export const DESK_D = 0.8;
export const SEAT_OFFSET = 0.85;

/** One whiteboard panel per desk along the north wall. */
export const WHITEBOARD_W = 1.7;
export const WHITEBOARD_H = 1.15;
export const WHITEBOARD_Y = 1.55;
export const WHITEBOARDS: Point[] = DESKS.map((_, i) => ({ x: ROOM.x0 + 1.05 + i * 1.95, z: ROOM.z0 }));

export const MEETING = { x: 7.5, z: -4, r: 1.15, seatR: 2.0, seats: 6 };
export const TABLE = { x: 7.5, z: 3.6, w: 2.8, d: 1.1 };
/** The document wall on the west wall: finished work and change reports are pinned here. */
export const DOC_BOARD = { x: ROOM.x0, zc: -2.2, w: 9, h: 2.0, y: 1.55 };
export const PERSON_DESK = { x: -8, z: 6.6 };
export const BOSS_DESK = { x: -4.4, z: 6.6 };
export const LOUNGE = { x: 2.2, z: 7.0 };

export function deskSeat(i: number): Placement {
  const d = DESKS[i];
  return { x: d.x, z: d.z + SEAT_OFFSET, rot: FACE_NORTH, pose: "sit", zone: "desk" };
}

export function whiteboardSpot(i: number): Placement {
  const w = WHITEBOARDS[i];
  return { x: w.x, z: ROOM.z0 + 0.85, rot: FACE_NORTH, pose: "stand", zone: "whiteboard" };
}

export function meetingSeat(i: number, n = MEETING.seats): Placement {
  const a = (i / n) * Math.PI * 2 + Math.PI / 6;
  const x = MEETING.x + Math.cos(a) * MEETING.seatR;
  const z = MEETING.z + Math.sin(a) * MEETING.seatR;
  return { x, z, rot: Math.atan2(MEETING.x - x, MEETING.z - z), pose: "sit", zone: "meeting" };
}

/** Standing spots around the person's desk, facing it, for AIs that wait for an answer. */
export const PERSON_SLOTS: Placement[] = [
  { x: PERSON_DESK.x - 1.2, z: PERSON_DESK.z - 1.15, rot: FACE_SOUTH, pose: "stand", zone: "person" },
  { x: PERSON_DESK.x, z: PERSON_DESK.z - 1.15, rot: FACE_SOUTH, pose: "stand", zone: "person" },
  { x: PERSON_DESK.x + 1.2, z: PERSON_DESK.z - 1.15, rot: FACE_SOUTH, pose: "stand", zone: "person" },
  { x: PERSON_DESK.x + 1.55, z: PERSON_DESK.z - 0.1, rot: FACE_WEST, pose: "stand", zone: "person" },
  { x: PERSON_DESK.x - 1.55, z: PERSON_DESK.z - 0.1, rot: FACE_EAST, pose: "stand", zone: "person" },
  { x: PERSON_DESK.x - 0.6, z: PERSON_DESK.z - 2.0, rot: FACE_SOUTH, pose: "stand", zone: "person" },
  { x: PERSON_DESK.x + 0.6, z: PERSON_DESK.z - 2.0, rot: FACE_SOUTH, pose: "stand", zone: "person" },
];

/** Where extra characters stand when all desks are taken (and debaters beyond the table's seats). */
export const LOUNGE_SLOTS: Placement[] = [];
for (const z of [5.4, 8.0]) for (const x of [0.2, 1.4, 2.6, 3.8, 5.0]) LOUNGE_SLOTS.push({ x, z, rot: FACE_SOUTH, pose: "stand", zone: "lounge" });

/** Where a character puts a finished document down. */
export const TABLE_SLOTS: Placement[] = [
  { x: TABLE.x - 0.8, z: TABLE.z - 1.0, rot: FACE_SOUTH, pose: "stand", zone: "table" },
  { x: TABLE.x + 0.8, z: TABLE.z - 1.0, rot: FACE_SOUTH, pose: "stand", zone: "table" },
  { x: TABLE.x - 0.8, z: TABLE.z + 1.0, rot: FACE_NORTH, pose: "stand", zone: "table" },
  { x: TABLE.x + 0.8, z: TABLE.z + 1.0, rot: FACE_NORTH, pose: "stand", zone: "table" },
];

/** In front of the document wall, where the 총괄 AI pins reports. */
export const WALL_SLOTS: Placement[] = [-4.5, -2.2, 0.1].map((z) => ({ x: ROOM.x0 + 0.85, z, rot: FACE_WEST, pose: "stand" as const, zone: "wall" as const }));

export const BOSS_SEAT: Placement = { x: BOSS_DESK.x, z: BOSS_DESK.z + SEAT_OFFSET, rot: FACE_NORTH, pose: "sit", zone: "boss" };

/** Beside another character's desk (a reviewer coming over to the author). Two sides per desk. */
export function visitSpot(desk: number, side: 0 | 1): Placement {
  const d = DESKS[desk];
  const x = d.x + (side === 0 ? 1.15 : -1.15);
  return { x, z: d.z + SEAT_OFFSET, rot: side === 0 ? FACE_WEST : FACE_EAST, pose: "stand", zone: "visit" };
}

/** Blocks for path planning and collision: walls are the room edge, these are the furniture. */
export function furnitureRects(): Rect[] {
  const r: Rect[] = [];
  for (const d of DESKS) r.push({ x0: d.x - DESK_W / 2, z0: d.z - DESK_D / 2, x1: d.x + DESK_W / 2, z1: d.z + DESK_D / 2 });
  for (const d of [PERSON_DESK, BOSS_DESK]) r.push({ x0: d.x - DESK_W / 2, z0: d.z - DESK_D / 2, x1: d.x + DESK_W / 2, z1: d.z + DESK_D / 2 });
  const m = MEETING.r * 0.92;
  r.push({ x0: MEETING.x - m, z0: MEETING.z - m, x1: MEETING.x + m, z1: MEETING.z + m });
  r.push({ x0: TABLE.x - TABLE.w / 2, z0: TABLE.z - TABLE.d / 2, x1: TABLE.x + TABLE.w / 2, z1: TABLE.z + TABLE.d / 2 });
  // Sofa at the lounge's south edge.
  r.push({ x0: LOUNGE.x - 1.4, z0: ROOM.z1 - 0.55, x1: LOUNGE.x + 1.4, z1: ROOM.z1 });
  return r;
}

/** Stable seat numbers: an id keeps its number while present; a new id takes the lowest free one. */
export function assignSlots(ids: string[], prev: Record<string, number>, count: number): Record<string, number> {
  const out: Record<string, number> = {};
  const used = new Set<number>();
  for (const id of ids) {
    const p = prev[id];
    if (p !== undefined && p >= 0 && p < count && !used.has(p)) {
      out[id] = p;
      used.add(p);
    }
  }
  let next = 0;
  for (const id of ids) {
    if (id in out) continue;
    while (used.has(next)) next++;
    out[id] = next < count ? next : -1;
    if (next < count) used.add(next);
  }
  return out;
}

export interface Seating {
  desks: Record<string, number>;
  lounge: Record<string, number>;
}

/**
 * Turn every character's wanted spot into a concrete placement. Shared spots (around the person's
 * desk, at the meeting table, beside a desk, in the lounge) are reserved one character each, so two
 * characters never get the same target.
 */
export function placeAgents(agents: OfficeAgent[], prev: Seating): { places: Map<string, Placement>; seating: Seating } {
  const deskIds = agents.filter((a) => a.source !== "boss" && a.source !== "debate").map((a) => a.id);
  const desks = assignSlots(deskIds, prev.desks, DESKS.length);
  const loungeIds: string[] = [];
  const places = new Map<string, Placement>();
  const person = PERSON_SLOTS.map(() => false);
  const meeting = new Array<boolean>(MEETING.seats).fill(false);
  const visits = new Set<string>();
  const want = (a: OfficeAgent) => a.spot;

  // Fixed meeting seats first so their numbers stay what behavior asked for.
  for (const a of agents) {
    const s = want(a);
    if (s.at === "meeting" && s.seat >= 0 && s.seat < MEETING.seats && !meeting[s.seat]) {
      meeting[s.seat] = true;
      places.set(a.id, meetingSeat(s.seat));
    }
  }
  for (const a of agents) {
    if (places.has(a.id)) continue;
    const s = want(a);
    const desk = desks[a.id] ?? -1;
    if (a.source === "boss") {
      places.set(a.id, s.at === "person" ? takePerson() ?? BOSS_SEAT : BOSS_SEAT);
      continue;
    }
    if (s.at === "meeting") {
      const free = meeting.indexOf(false);
      if (free >= 0) {
        meeting[free] = true;
        places.set(a.id, meetingSeat(free));
      } else loungeIds.push(a.id);
      continue;
    }
    if (s.at === "person") {
      const p = takePerson();
      if (p) places.set(a.id, p);
      else if (desk >= 0) places.set(a.id, { ...deskSeat(desk), pose: "stand", z: deskSeat(desk).z + 0.1 });
      else loungeIds.push(a.id);
      continue;
    }
    if (s.at === "visit") {
      const target = desks[s.desk];
      const sides: Array<0 | 1> = [0, 1];
      const side = target !== undefined && target >= 0 ? sides.find((sd) => !visits.has(`${target}:${sd}`)) : undefined;
      if (target !== undefined && target >= 0 && side !== undefined) {
        visits.add(`${target}:${side}`);
        places.set(a.id, visitSpot(target, side));
        continue;
      }
    }
    if (desk < 0) {
      loungeIds.push(a.id);
      continue;
    }
    if (s.at === "whiteboard") places.set(a.id, whiteboardSpot(desk));
    else places.set(a.id, deskSeat(desk));
  }
  const lounge = assignSlots(loungeIds, prev.lounge, LOUNGE_SLOTS.length);
  // More characters than lounge spots: line them up along the east side (still one spot each).
  let extra = 0;
  for (const id of loungeIds) {
    const i = lounge[id];
    if (i >= 0) places.set(id, LOUNGE_SLOTS[i]);
    else {
      places.set(id, { x: ROOM.x1 - 0.7, z: ROOM.z0 + 1 + (extra % 16) * 0.95, rot: FACE_WEST, pose: "stand", zone: "lounge" });
      extra++;
    }
  }
  return { places, seating: { desks, lounge } };

  function takePerson(): Placement | null {
    const i = person.indexOf(false);
    if (i < 0) return null;
    person[i] = true;
    return PERSON_SLOTS[i];
  }
}
