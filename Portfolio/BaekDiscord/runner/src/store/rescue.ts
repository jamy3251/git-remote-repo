import fs from "node:fs";
import path from "node:path";

/**
 * The runner's own records (alerts, rooms, accounts…) are JSON files that load as "nothing yet" when they
 * cannot be read, and the next save then writes over what was there. So before anything loads them:
 * a broken file (power cut mid-write, 0 bytes) is put back from the newest good backup, or, with none,
 * set aside under another name. Backups are one folder a day, a week of them.
 */
export const BACKUP_DIR = "backup";
export const BACKUP_DAYS = 7;
const MAX_BYTES = 10 * 1024 * 1024;
/** Rebuilt from elsewhere, or not state. */
const SKIP = new Set([BACKUP_DIR, "knowledge", "diffs", "hooks", "activity"]);

export interface Rescued {
  /** Path inside the data folder, with forward slashes. */
  file: string;
  /** Day of the backup it came back from; null when there was none. */
  from: string | null;
  /** Where the broken one was kept. */
  kept: string;
}

function jsonFiles(dir: string, rel = ""): string[] {
  let names: fs.Dirent[];
  try {
    names = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
  } catch {
    return [];
  }
  return names.flatMap((d) => {
    const at = rel ? `${rel}/${d.name}` : d.name;
    if (d.isDirectory()) return !rel && SKIP.has(d.name) ? [] : jsonFiles(dir, at);
    return d.isFile() && d.name.endsWith(".json") ? [at] : [];
  });
}

function good(file: string): boolean {
  try {
    JSON.parse(fs.readFileSync(file, "utf8"));
    return true;
  } catch (e) {
    // Held by another program for a moment: not broken, leave it alone.
    return !(e instanceof SyntaxError);
  }
}

const day = (now: number) => {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function days(dir: string): string[] {
  try {
    return fs
      .readdirSync(path.join(dir, BACKUP_DIR))
      .filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

/** Call before anything reads the data folder. */
export function rescueData(dir: string, now = Date.now()): Rescued[] {
  const out: Rescued[] = [];
  for (const file of jsonFiles(dir)) {
    const full = path.join(dir, file);
    if (good(full)) continue;
    const kept = `${file}.broken-${day(now)}-${now}`;
    try {
      fs.renameSync(full, path.join(dir, kept));
      const from = days(dir).find((d) => fs.existsSync(path.join(dir, BACKUP_DIR, d, file)) && good(path.join(dir, BACKUP_DIR, d, file))) ?? null;
      if (from) fs.copyFileSync(path.join(dir, BACKUP_DIR, from, file), full);
      out.push({ file, from, kept });
    } catch {
      /* locked: the next start tries again */
    }
  }
  return out;
}

/** Today's copy of every readable record, replacing an earlier one of today; older than a week goes. Returns how many were copied. */
export function backupData(dir: string, now = Date.now()): number {
  const to = path.join(dir, BACKUP_DIR, day(now));
  let n = 0;
  for (const file of jsonFiles(dir)) {
    const full = path.join(dir, file);
    try {
      if (fs.statSync(full).size > MAX_BYTES || !good(full)) continue;
      fs.mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
      fs.copyFileSync(full, path.join(to, file));
      n++;
    } catch {
      /* changed under us: the next round gets it */
    }
  }
  for (const old of days(dir).slice(BACKUP_DAYS)) fs.rmSync(path.join(dir, BACKUP_DIR, old), { recursive: true, force: true });
  return n;
}
