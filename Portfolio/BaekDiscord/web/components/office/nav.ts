/**
 * Walking without a physics engine: a coarse grid over the floor for path planning (A*),
 * circle-versus-box tests for furniture, and circle-versus-circle separation between characters.
 * Pure, unit-tested in web/test/office-nav.test.ts.
 */
import type { Point, Rect } from "./layout";

export function circleHitsRect(x: number, z: number, r: number, b: Rect): boolean {
  const cx = Math.max(b.x0, Math.min(x, b.x1));
  const cz = Math.max(b.z0, Math.min(z, b.z1));
  const dx = x - cx;
  const dz = z - cz;
  return dx * dx + dz * dz < r * r;
}

export class NavGrid {
  readonly cols: number;
  readonly rows: number;
  private readonly blockedCells: Uint8Array;

  constructor(
    readonly bounds: Rect,
    readonly cell: number,
    readonly blockers: Rect[],
    readonly radius: number,
  ) {
    this.cols = Math.ceil((bounds.x1 - bounds.x0) / cell);
    this.rows = Math.ceil((bounds.z1 - bounds.z0) / cell);
    this.blockedCells = new Uint8Array(this.cols * this.rows);
    for (let r = 0; r < this.rows; r++)
      for (let c = 0; c < this.cols; c++) {
        const { x, z } = this.center(c, r);
        this.blockedCells[r * this.cols + c] = this.blockedAt(x, z) ? 1 : 0;
      }
  }

  /** Whether a character centered here would touch furniture or a wall. */
  blockedAt(x: number, z: number, r = this.radius): boolean {
    const b = this.bounds;
    if (x - r < b.x0 || x + r > b.x1 || z - r < b.z0 || z + r > b.z1) return true;
    return this.blockers.some((k) => circleHitsRect(x, z, r, k));
  }

  center(c: number, r: number): Point {
    return { x: this.bounds.x0 + (c + 0.5) * this.cell, z: this.bounds.z0 + (r + 0.5) * this.cell };
  }

  cellOf(p: Point): [number, number] {
    const c = Math.min(this.cols - 1, Math.max(0, Math.floor((p.x - this.bounds.x0) / this.cell)));
    const r = Math.min(this.rows - 1, Math.max(0, Math.floor((p.z - this.bounds.z0) / this.cell)));
    return [c, r];
  }

  /** Characters standing still: a path goes around them. Set per call of path(). */
  private avoid: Point[] = [];
  private avoidR = 0;

  private free(c: number, r: number) {
    if (!(c >= 0 && r >= 0 && c < this.cols && r < this.rows && this.blockedCells[r * this.cols + c] === 0)) return false;
    if (!this.avoid.length) return true;
    const p = this.center(c, r);
    return !this.avoid.some((a) => Math.hypot(a.x - p.x, a.z - p.z) < this.avoidR);
  }

  /** Nearest free cell (breadth-first), for starts and goals that sit against furniture. */
  private nearestFree(c0: number, r0: number): [number, number] | null {
    if (this.free(c0, r0)) return [c0, r0];
    for (let d = 1; d < Math.max(this.cols, this.rows); d++)
      for (let dr = -d; dr <= d; dr++)
        for (let dc = -d; dc <= d; dc++) {
          if (Math.max(Math.abs(dr), Math.abs(dc)) !== d) continue;
          if (this.free(c0 + dc, r0 + dr)) return [c0 + dc, r0 + dr];
        }
    return null;
  }

  /** Straight walk possible between two points (sampled every quarter cell)? */
  clearLine(a: Point, b: Point, r = this.radius * 0.9): boolean {
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    const n = Math.max(1, Math.ceil(d / (this.cell / 4)));
    for (let i = 1; i < n; i++) {
      const t = i / n;
      const x = a.x + (b.x - a.x) * t;
      const z = a.z + (b.z - a.z) * t;
      if (this.blockedAt(x, z, r)) return false;
      if (this.avoid.some((o) => Math.hypot(o.x - x, o.z - z) < this.avoidR)) return false;
    }
    return true;
  }

  /**
   * Waypoints from `from` to `to`, ending exactly at `to`. A target right next to furniture
   * (a chair, a whiteboard) is reached by walking to the nearest free cell and then straight in.
   */
  path(from: Point, to: Point, avoid: Point[] = []): Point[] {
    // Ignore still characters on the start or the goal itself (it may be the seat next to them).
    this.avoidR = this.radius * 2 + 0.05;
    this.avoid = avoid.filter((a) => Math.hypot(a.x - from.x, a.z - from.z) > this.avoidR && Math.hypot(a.x - to.x, a.z - to.z) > this.avoidR);
    try {
      return this.plan(from, to);
    } finally {
      this.avoid = [];
    }
  }

  private plan(from: Point, to: Point): Point[] {
    if (this.clearLine(from, to)) return [to];
    const start = this.nearestFree(...this.cellOf(from));
    const goal = this.nearestFree(...this.cellOf(to));
    if (!start || !goal) return [to];
    const key = (c: number, r: number) => r * this.cols + c;
    const g = new Map<number, number>([[key(...start), 0]]);
    const came = new Map<number, number>();
    const open: Array<{ k: number; c: number; r: number; f: number }> = [{ k: key(...start), c: start[0], r: start[1], f: 0 }];
    const closed = new Set<number>();
    const h = (c: number, r: number) => Math.hypot(c - goal[0], r - goal[1]);
    const goalK = key(...goal);
    let found = false;
    while (open.length) {
      let bi = 0;
      for (let i = 1; i < open.length; i++) if (open[i].f < open[bi].f) bi = i;
      const cur = open.splice(bi, 1)[0];
      if (cur.k === goalK) {
        found = true;
        break;
      }
      if (closed.has(cur.k)) continue;
      closed.add(cur.k);
      for (let dr = -1; dr <= 1; dr++)
        for (let dc = -1; dc <= 1; dc++) {
          if (!dr && !dc) continue;
          const c = cur.c + dc;
          const r = cur.r + dr;
          if (!this.free(c, r)) continue;
          // No corner cutting past furniture.
          if (dr && dc && (!this.free(cur.c + dc, cur.r) || !this.free(cur.c, cur.r + dr))) continue;
          const k = key(c, r);
          const ng = (g.get(cur.k) ?? 0) + (dr && dc ? Math.SQRT2 : 1);
          if (ng < (g.get(k) ?? Infinity)) {
            g.set(k, ng);
            came.set(k, cur.k);
            open.push({ k, c, r, f: ng + h(c, r) });
          }
        }
    }
    if (!found) return [to];
    const cells: Point[] = [];
    for (let k: number | undefined = goalK; k !== undefined; k = came.get(k)) cells.unshift(this.center(k % this.cols, Math.floor(k / this.cols)));
    cells.push(to);
    // String pulling: skip waypoints that can be walked past in a straight line.
    const out: Point[] = [];
    let anchor = from;
    let i = 0;
    while (i < cells.length) {
      let j = cells.length - 1;
      while (j > i && !this.clearLine(anchor, cells[j])) j--;
      out.push(cells[j]);
      anchor = cells[j];
      i = j + 1;
    }
    return out;
  }
}

export interface Body {
  id: string;
  x: number;
  z: number;
  /** Seated or settled characters are not pushed; walkers go around them. */
  fixed: boolean;
}

/**
 * Push overlapping characters apart (positions change in place). A fixed body never moves;
 * between two walkers both move half. `blocked` keeps a push from going into furniture.
 * Returns how many overlapping pairs the last pass found (0: none left).
 */
export function separate(bodies: Body[], radius: number, blocked: (x: number, z: number) => boolean, passes = 3): number {
  const min = radius * 2;
  let left = 0;
  for (let p = 0; p < passes; p++) {
    left = 0;
    for (let i = 0; i < bodies.length; i++)
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i];
        const b = bodies[j];
        let dx = b.x - a.x;
        let dz = b.z - a.z;
        let d = Math.hypot(dx, dz);
        if (d >= min) continue;
        if (a.fixed && b.fixed) continue;
        left++;
        if (d < 1e-4) {
          // Exactly on top of each other: split along a direction derived from the ids.
          const ang = ((a.id.length * 7 + b.id.length * 13 + i * 31 + j) % 360) * (Math.PI / 180);
          dx = Math.cos(ang);
          dz = Math.sin(ang);
          d = 1;
        }
        const push = min - Math.min(d, min);
        const nx = dx / d;
        const nz = dz / d;
        const share = a.fixed ? [0, 1] : b.fixed ? [1, 0] : [0.5, 0.5];
        const move = (o: Body, s: number, sign: number) => {
          if (!s) return;
          const x = o.x + sign * nx * push * s;
          const z = o.z + sign * nz * push * s;
          if (!blocked(x, z)) {
            o.x = x;
            o.z = z;
          } else if (!blocked(x, o.z)) o.x = x;
          else if (!blocked(o.x, z)) o.z = z;
        };
        move(a, share[0], -1);
        move(b, share[1], 1);
      }
    if (!left) break;
  }
  return left;
}
