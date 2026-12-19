/**
 * The app icon says what happened while nobody was looking, the way messengers do it:
 * a red number for what waits for a person, a red dot for anything else that changed since the
 * last look. Drawn onto the browser tab icon, the installed web app, and the PC app's taskbar and tray.
 */
import { badgeText } from "./connection";

export interface IconBadge {
  /** Things waiting for this person. */
  count: number;
  /** Something changed since the last look. */
  fresh: boolean;
}

/** What the mark reads: "3", "99+", "•" for a change only, "" for none. */
export function iconMark(b: IconBadge): string {
  return badgeText(b.count) || (b.fresh ? "•" : "");
}

/** At 16 pixels only two characters stay readable. */
export function smallMark(mark: string): string {
  return mark.length > 1 ? (mark === "99+" || Number(mark) > 9 ? "9+" : mark) : mark;
}

export function titleWithMark(base: string, b: IconBadge): string {
  const m = iconMark(b);
  return m === "•" ? `• ${base}` : m ? `(${m}) ${base}` : base;
}

/** Newest of the given times; missing ones count as never. */
export function latest(...times: Array<number | null | undefined>): number {
  return times.reduce<number>((m, t) => (t && t > m ? t : m), 0);
}

interface DesktopBridge {
  setBadge?: (b: { count: number; fresh: boolean; overlay: string | null; tray: string | null }) => void;
}

const BASE_ICON = "/icons/icon-192.png";
const RED = "#e5484d";
let base: Promise<HTMLImageElement> | null = null;

function baseIcon(): Promise<HTMLImageElement> {
  base ??= new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => {
      base = null;
      reject(new Error("icon"));
    };
    img.src = BASE_ICON;
  });
  return base;
}

/** The mark in a red circle. `box` is where it goes: [x, y, size]. */
function drawMark(g: CanvasRenderingContext2D, mark: string, [x, y, size]: [number, number, number], ring: boolean) {
  const r = size / 2;
  if (ring) {
    g.globalCompositeOperation = "destination-out";
    g.beginPath();
    g.arc(x + r, y + r, r + size * 0.09, 0, Math.PI * 2);
    g.fill();
    g.globalCompositeOperation = "source-over";
  }
  g.fillStyle = RED;
  g.beginPath();
  g.arc(x + r, y + r, r, 0, Math.PI * 2);
  g.fill();
  if (mark === "•") return;
  g.fillStyle = "#fff";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = `700 ${Math.round(size * (mark.length > 1 ? 0.62 : 0.8))}px system-ui, "Segoe UI", sans-serif`;
  g.fillText(mark, x + r, y + r + size * 0.05);
}

function canvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] | null {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  return g ? [c, g] : null;
}

async function iconWith(mark: string, size: number): Promise<string | null> {
  const img = await baseIcon();
  const made = canvas(size);
  if (!made) return null;
  const [c, g] = made;
  g.drawImage(img, 0, 0, size, size);
  const s = mark === "•" ? size * 0.42 : size * 0.64;
  drawMark(g, mark, [size - s, size - s, s], true);
  return c.toDataURL("image/png");
}

function markOnly(mark: string, size: number): string | null {
  const made = canvas(size);
  if (!made) return null;
  const s = mark === "•" ? size * 0.7 : size;
  drawMark(made[1], mark, [(size - s) / 2, (size - s) / 2, s], false);
  return made[0].toDataURL("image/png");
}

function setFavicon(url: string | null) {
  const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]')];
  for (const l of links) {
    l.dataset.plain ??= l.getAttribute("href") ?? BASE_ICON;
    l.setAttribute("href", url ?? l.dataset.plain);
  }
}

let turn = 0;

/** Puts the badge on every icon this page can reach. The last call wins. */
export async function showIconBadge(b: IconBadge): Promise<void> {
  const mine = ++turn;
  const mark = iconMark(b);
  const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  if (b.count > 0) nav.setAppBadge?.(b.count).catch(() => undefined);
  else if (b.fresh) nav.setAppBadge?.().catch(() => undefined);
  else nav.clearAppBadge?.().catch(() => undefined);

  const small = smallMark(mark);
  const icon = mark ? await iconWith(small, 64).catch(() => null) : null;
  if (mine !== turn) return;
  setFavicon(icon);
  const desktop = (window as Window & { devhubDesktop?: DesktopBridge }).devhubDesktop;
  desktop?.setBadge?.({ count: b.count, fresh: b.fresh, overlay: mark ? markOnly(small, 32) : null, tray: icon });
}
