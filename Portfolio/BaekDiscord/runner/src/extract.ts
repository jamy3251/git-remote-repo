import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

/**
 * 자료실: read the documents a team already has, as plain text (docs/designs/devhub-library-agents.md §1).
 *
 * Built in (no dependencies): md/txt/html/csv, the zip+XML formats (docx, pptx, xlsx, hwpx), HWP 5.x
 * through its OLE compound file, subtitles, a best-effort PDF reader. Better with tools on PATH:
 * pdftotext for PDF, ffmpeg/ffprobe for subtitle tracks and length of a video. Speech is never sent out.
 */

export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_CHARS = 2_000_000;
const XLSX_MAX_ROWS = 2000;

export type ExtractFormat = "md" | "txt" | "html" | "csv" | "docx" | "pptx" | "xlsx" | "hwpx" | "hwp" | "pdf" | "srt" | "vtt" | "video" | "unknown";

export interface Extracted {
  text: string;
  format: ExtractFormat;
  /** How it was read: "plain", "zip-xml", "hwp-body", "hwp-preview", "pdftotext", "pdf-simple", "subtitle", "sidecar", "ffmpeg", "none". */
  method: string;
  chars: number;
  warnings: string[];
  meta: { title?: string; pages?: number; slides?: number; sheets?: number; duration?: number };
}

export type Exec = (cmd: string, args: string[], opts: { timeout: number }) => Promise<{ stdout: Buffer | string }>;

export interface ExtractOptions {
  /** Path of a tool on PATH, or null. */
  which?: (cmd: string) => string | null;
  exec?: Exec;
  maxChars?: number;
}

const defaultExec: Exec = (cmd, args, opts) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, timeout: opts.timeout, maxBuffer: 64 * 1024 * 1024, encoding: "buffer" }, (err, stdout) => (err ? reject(err) : resolve({ stdout })));
  });

/** A tool on PATH (PATHEXT on Windows), or null. */
export function whichOnPath(cmd: string): string | null {
  const exts = process.platform === "win32" ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean) : [""];
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of ["", ...exts]) {
      const p = path.join(dir, cmd + ext);
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

// ---------- text helpers ----------

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    const named: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: " ", middot: "·", hellip: "…", mdash: "—", ndash: "–", laquo: "«", raquo: "»", copy: "©" };
    return named[e.toLowerCase()] ?? m;
  });
}

/** HTML to readable text: headings become #, list items -, block ends become line breaks. */
export function htmlToText(html: string): { text: string; title?: string } {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  let s = html.replace(/<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1>/gi, "");
  s = s.replace(/<h([1-6])\b[^>]*>/gi, (_m, n: string) => `\n\n${"#".repeat(Number(n))} `);
  s = s.replace(/<li\b[^>]*>/gi, "\n- ");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<\/(p|div|h[1-6]|li|tr|table|section|article|blockquote|pre|ul|ol)>/gi, "\n");
  s = s.replace(/<(td|th)\b[^>]*>/gi, "\t");
  s = s.replace(/<[^>]+>/g, "");
  s = decodeEntities(s);
  return { text: tidy(s), title: title ? tidy(decodeEntities(title.replace(/<[^>]+>/g, ""))) : undefined };
}

function tidy(s: string): string {
  return s
    .replace(/\r/g, "")
    .replace(/[ \t ]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const xmlText = (s: string) => decodeEntities(s);

// ---------- zip ----------

export interface ZipEntry {
  name: string;
  read(): Buffer;
}

/** Reads a zip's central directory; entries inflate on demand. Stored and deflate only. */
export function readZip(buf: Buffer): ZipEntry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("zip이 아닙니다(끝 표시 없음)");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out: ZipEntry[] = [];
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const raw = buf.subarray(p + 46, p + 46 + nameLen);
    const name = (flags & 0x800 ? raw.toString("utf8") : raw.toString("utf8")).replace(/\\/g, "/");
    p += 46 + nameLen + extraLen + commentLen;
    out.push({
      name,
      read: () => {
        if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`zip 항목이 깨졌습니다: ${name}`);
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const data = buf.subarray(start, start + csize);
        if (method === 0) return Buffer.from(data);
        if (method === 8) return zlib.inflateRawSync(data);
        throw new Error(`지원하지 않는 zip 압축 방식 ${method}: ${name}`);
      },
    });
  }
  return out;
}

const entryText = (entries: ZipEntry[], name: string): string | null => {
  const e = entries.find((x) => x.name === name);
  return e ? e.read().toString("utf8") : null;
};
const numberIn = (name: string) => Number(/(\d+)(?=\.xml$)/.exec(name)?.[1] ?? 0);

function coreTitle(entries: ZipEntry[]): string | undefined {
  const core = entryText(entries, "docProps/core.xml");
  const t = core ? /<dc:title>([\s\S]*?)<\/dc:title>/.exec(core)?.[1] : undefined;
  return t ? xmlText(t).trim() || undefined : undefined;
}

function headingLevel(style: string): number {
  const m = /^(?:heading|제목)?\s*(\d)$/i.exec(style.trim());
  if (m) return Math.min(6, Math.max(1, Number(m[1])));
  if (/^title$/i.test(style)) return 1;
  return 0;
}

export function docxText(entries: ZipEntry[]): { text: string; title?: string } {
  const doc = entryText(entries, "word/document.xml");
  if (doc === null) throw new Error("word/document.xml이 없습니다");
  const lines: string[] = [];
  for (const m of doc.matchAll(/<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g)) {
    const p = m[0];
    let text = "";
    for (const r of p.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>|<w:cr\/>/g)) {
      if (r[1] !== undefined) text += xmlText(r[1]);
      else if (r[0].startsWith("<w:tab")) text += "\t";
      else text += "\n";
    }
    if (!text.trim()) {
      lines.push("");
      continue;
    }
    const style = /<w:pStyle w:val="([^"]+)"/.exec(p)?.[1] ?? "";
    const lvl = headingLevel(style);
    const list = /<w:numPr>/.test(p);
    lines.push(lvl ? `${"#".repeat(lvl)} ${text.trim()}` : list ? `- ${text.trim()}` : text);
  }
  return { text: tidy(lines.join("\n")), title: coreTitle(entries) };
}

const paragraphsOf = (xml: string, p: string, t: string): string[] => {
  const out: string[] = [];
  const pRe = new RegExp(`<${p}[ >][\\s\\S]*?</${p}>`, "g");
  const tRe = new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`, "g");
  for (const m of xml.matchAll(pRe)) {
    const s = [...m[0].matchAll(tRe)].map((x) => xmlText(x[1].replace(/<[^>]+>/g, ""))).join("");
    if (s.trim()) out.push(s.trim());
  }
  return out;
};

export function pptxText(entries: ZipEntry[]): { text: string; title?: string; slides: number } {
  const slides = entries.filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.name)).sort((a, b) => numberIn(a.name) - numberIn(b.name));
  const parts = slides.map((e, i) => {
    const paras = paragraphsOf(e.read().toString("utf8"), "a:p", "a:t");
    return `## 슬라이드 ${i + 1}${paras[0] ? `: ${paras[0]}` : ""}\n${paras.slice(1).join("\n")}`.trim();
  });
  return { text: tidy(parts.join("\n\n")), title: coreTitle(entries), slides: slides.length };
}

export function xlsxText(entries: ZipEntry[], warnings: string[]): { text: string; title?: string; sheets: number } {
  const shared: string[] = [];
  const ss = entryText(entries, "xl/sharedStrings.xml");
  if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push([...m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((x) => xmlText(x[1])).join(""));
  const wb = entryText(entries, "xl/workbook.xml") ?? "";
  const names = [...wb.matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)].map((m) => xmlText(m[1]));
  const sheets = entries.filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name)).sort((a, b) => numberIn(a.name) - numberIn(b.name));
  const parts: string[] = [];
  sheets.forEach((e, i) => {
    const xml = e.read().toString("utf8");
    const rows: string[] = [];
    let n = 0;
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      if (++n > XLSX_MAX_ROWS) {
        warnings.push(`시트 ${names[i] ?? i + 1}: ${XLSX_MAX_ROWS}행까지만 읽음`);
        break;
      }
      const cells: string[] = [];
      for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1];
        const body = c[2] ?? "";
        const col = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1];
        if (col) {
          let idx = 0;
          for (const ch of col) idx = idx * 26 + (ch.charCodeAt(0) - 64);
          while (cells.length < idx - 1) cells.push("");
        }
        const t = /\bt="([^"]+)"/.exec(attrs)?.[1];
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let val = "";
        if (t === "s" && v !== undefined) val = shared[Number(v)] ?? "";
        else if (t === "inlineStr") val = [...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((x) => xmlText(x[1])).join("");
        else if (v !== undefined) val = xmlText(v);
        cells.push(val);
      }
      if (cells.some((x) => x.trim())) rows.push(cells.join("\t"));
    }
    parts.push(`## 시트 ${names[i] ?? i + 1}\n${rows.join("\n")}`);
  });
  return { text: tidy(parts.join("\n\n")), title: coreTitle(entries), sheets: sheets.length };
}

export function hwpxText(entries: ZipEntry[]): { text: string; title?: string } {
  const sections = entries.filter((e) => /^Contents\/section\d+\.xml$/i.test(e.name)).sort((a, b) => numberIn(a.name) - numberIn(b.name));
  if (!sections.length) throw new Error("Contents/section*.xml이 없습니다");
  const paras = sections.flatMap((e) => paragraphsOf(e.read().toString("utf8"), "hp:p", "hp:t"));
  const hpf = entryText(entries, "Contents/content.hpf");
  const title = hpf ? /<opf:title>([\s\S]*?)<\/opf:title>/.exec(hpf)?.[1] : undefined;
  return { text: tidy(paras.join("\n")), title: title ? xmlText(title).trim() || undefined : undefined };
}

// ---------- OLE compound file (HWP 5.x) ----------

const FREE = 0xffffffff;
const END = 0xfffffffe;

/** Streams of an OLE compound file, by full path ("BodyText/Section0"). */
export function readCfb(buf: Buffer): Map<string, Buffer> {
  if (buf.length < 512 || buf.readUInt32LE(0) !== 0xe011cfd0 || buf.readUInt32LE(4) !== 0xe11ab1a1) throw new Error("OLE 복합 파일이 아닙니다");
  const ss = 1 << buf.readUInt16LE(0x1e);
  const mss = 1 << buf.readUInt16LE(0x20);
  const firstDir = buf.readUInt32LE(0x30);
  const cutoff = buf.readUInt32LE(0x38);
  const firstMiniFat = buf.readUInt32LE(0x3c);
  let difatNext = buf.readUInt32LE(0x44);
  const sector = (n: number) => buf.subarray(512 + n * ss, 512 + (n + 1) * ss);
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const s = buf.readUInt32LE(0x4c + i * 4);
    if (s !== FREE && s !== END) fatSectors.push(s);
  }
  for (let guard = 0; difatNext !== END && difatNext !== FREE && guard < 10_000; guard++) {
    const d = sector(difatNext);
    for (let i = 0; i < ss / 4 - 1; i++) {
      const s = d.readUInt32LE(i * 4);
      if (s !== FREE && s !== END) fatSectors.push(s);
    }
    difatNext = d.readUInt32LE(ss - 4);
  }
  const fat: number[] = [];
  for (const s of fatSectors) {
    const d = sector(s);
    for (let i = 0; i < ss / 4; i++) fat.push(d.readUInt32LE(i * 4));
  }
  const chain = (start: number, table: number[]): number[] => {
    const out: number[] = [];
    for (let s = start; s !== END && s !== FREE && s < table.length && out.length <= table.length; s = table[s]) out.push(s);
    return out;
  };
  const readChain = (start: number) => Buffer.concat(chain(start, fat).map(sector));
  const dirBuf = readChain(firstDir);
  interface Dir {
    name: string;
    type: number;
    left: number;
    right: number;
    child: number;
    start: number;
    size: number;
  }
  const dirs: Dir[] = [];
  for (let o = 0; o + 128 <= dirBuf.length; o += 128) {
    const nameLen = dirBuf.readUInt16LE(o + 0x40);
    dirs.push({
      name: dirBuf.subarray(o, o + Math.max(0, nameLen - 2)).toString("utf16le"),
      type: dirBuf[o + 0x42],
      left: dirBuf.readUInt32LE(o + 0x44),
      right: dirBuf.readUInt32LE(o + 0x48),
      child: dirBuf.readUInt32LE(o + 0x4c),
      start: dirBuf.readUInt32LE(o + 0x74),
      size: dirBuf.readUInt32LE(o + 0x78),
    });
  }
  const root = dirs[0];
  const miniStream = root ? readChain(root.start) : Buffer.alloc(0);
  const miniFat: number[] = [];
  if (firstMiniFat !== END && firstMiniFat !== FREE) {
    const m = readChain(firstMiniFat);
    for (let i = 0; i + 4 <= m.length; i += 4) miniFat.push(m.readUInt32LE(i));
  }
  const streamOf = (d: Dir): Buffer => {
    if (d.size < cutoff) return Buffer.concat(chain(d.start, miniFat).map((s) => miniStream.subarray(s * mss, (s + 1) * mss))).subarray(0, d.size);
    return readChain(d.start).subarray(0, d.size);
  };
  const out = new Map<string, Buffer>();
  const seen = new Set<number>();
  const walk = (i: number, prefix: string) => {
    if (i === FREE || i >= dirs.length || seen.has(i)) return;
    seen.add(i);
    const d = dirs[i];
    walk(d.left, prefix);
    walk(d.right, prefix);
    const full = prefix ? `${prefix}/${d.name}` : d.name;
    if (d.type === 2) out.set(full, streamOf(d));
    else if (d.type === 1) walk(d.child, full);
  };
  if (root) walk(root.child, "");
  return out;
}

const HWPTAG_PARA_TEXT = 67;

/** Text of one HWP body section's records (already inflated). */
export function hwpSectionText(data: Buffer): string {
  const paras: string[] = [];
  let p = 0;
  while (p + 4 <= data.length) {
    const h = data.readUInt32LE(p);
    p += 4;
    const tag = h & 0x3ff;
    let size = (h >>> 20) & 0xfff;
    if (size === 0xfff) {
      if (p + 4 > data.length) break;
      size = data.readUInt32LE(p);
      p += 4;
    }
    if (tag === HWPTAG_PARA_TEXT) {
      const rec = data.subarray(p, Math.min(data.length, p + size));
      let s = "";
      for (let i = 0; i + 1 < rec.length; ) {
        const c = rec.readUInt16LE(i);
        if (c >= 32) {
          s += String.fromCharCode(c);
          i += 2;
          continue;
        }
        // Char controls take one unit; inline and extended controls take eight.
        if (c === 0 || c === 10 || c === 13 || (c >= 24 && c <= 31)) {
          if (c === 10) s += "\n";
          else if (c === 24) s += "-";
          else if (c === 30 || c === 31) s += " ";
          i += 2;
        } else {
          if (c === 9) s += "\t";
          i += 16;
        }
      }
      paras.push(s.replace(/\s+$/, ""));
    }
    p += size;
  }
  return paras.join("\n");
}

export function hwpText(buf: Buffer, warnings: string[]): { text: string; method: string } {
  const streams = readCfb(buf);
  const header = streams.get("FileHeader");
  if (!header || !header.subarray(0, 17).toString("latin1").startsWith("HWP Document File")) throw new Error("HWP 문서가 아닙니다(FileHeader 없음)");
  const props = header.readUInt32LE(36);
  const compressed = (props & 1) !== 0;
  const encrypted = (props & 2) !== 0;
  const distribution = (props & 4) !== 0;
  const preview = () => {
    const pv = streams.get("PrvText");
    return pv ? tidy(pv.toString("utf16le").replace(/\0/g, "")) : "";
  };
  if (encrypted || distribution) {
    warnings.push(encrypted ? "암호가 걸린 HWP: 미리보기 글만 읽음" : "배포용 HWP: 미리보기 글만 읽음");
    return { text: preview(), method: "hwp-preview" };
  }
  const sections = [...streams.keys()].filter((k) => /^BodyText\/Section\d+$/.test(k)).sort((a, b) => Number(a.slice(16)) - Number(b.slice(16)));
  const texts: string[] = [];
  for (const k of sections) {
    try {
      const raw = streams.get(k)!;
      texts.push(hwpSectionText(compressed ? zlib.inflateRawSync(raw) : raw));
    } catch (e) {
      warnings.push(`${k}를 읽지 못함: ${(e as Error).message}`);
    }
  }
  const body = tidy(texts.join("\n"));
  if (body) return { text: body, method: "hwp-body" };
  warnings.push("본문을 읽지 못해 미리보기 글만 읽음");
  return { text: preview(), method: "hwp-preview" };
}

// ---------- PDF (best effort without tools) ----------

function pdfString(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== "\\") {
      out += c;
      continue;
    }
    const n = s[++i];
    if (n === undefined) break;
    if (n === "n") out += "\n";
    else if (n === "r") out += "\r";
    else if (n === "t") out += "\t";
    else if (n === "b" || n === "f") out += "";
    else if (/[0-7]/.test(n)) {
      let oct = n;
      while (oct.length < 3 && /[0-7]/.test(s[i + 1] ?? "")) oct += s[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else if (n === "\n" || n === "\r") {
      /* line continuation */
    } else out += n;
  }
  return out;
}

function pdfHex(h: string): string {
  const hex = h.replace(/\s+/g, "");
  if (/^feff/i.test(hex)) {
    let s = "";
    for (let i = 4; i + 4 <= hex.length; i += 4) s += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    return s;
  }
  let s = "";
  for (let i = 0; i + 2 <= hex.length; i += 2) s += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  return s;
}

/** Text drawn by the operators of one content stream. */
export function pdfContentText(content: string): string {
  const out: string[] = [];
  let line = "";
  const flush = () => {
    if (line.trim()) out.push(line.trim());
    line = "";
  };
  const tokens = content.matchAll(/\((?:\\[\s\S]|[^\\)])*\)|<[0-9a-fA-F\s]*>|\[|\]|-?\d*\.?\d+|\/[^\s/[\]()<>]+|[A-Za-z'"*]+/g);
  const stack: string[] = [];
  let inArray = false;
  let arr: string[] = [];
  for (const m of tokens) {
    const t = m[0];
    if (t === "[") {
      inArray = true;
      arr = [];
      continue;
    }
    if (t === "]") {
      inArray = false;
      stack.push(arr.join(""));
      continue;
    }
    if (t.startsWith("(")) {
      const s = pdfString(t.slice(1, -1));
      if (inArray) arr.push(s);
      else stack.push(s);
      continue;
    }
    if (t.startsWith("<") && t.endsWith(">")) {
      const s = pdfHex(t.slice(1, -1));
      if (inArray) arr.push(s);
      else stack.push(s);
      continue;
    }
    if (inArray) {
      // A big negative kern inside TJ is a space between words.
      if (/^-?\d/.test(t) && Number(t) < -200) arr.push(" ");
      continue;
    }
    if (/^-?\d|^\//.test(t)) {
      stack.push(t);
      continue;
    }
    switch (t) {
      case "Tj":
      case "TJ":
        line += stack.pop() ?? "";
        break;
      case "'":
      case '"':
        flush();
        line += stack.pop() ?? "";
        break;
      case "T*":
      case "ET":
        flush();
        break;
      case "Td":
      case "TD": {
        const y = Number(stack[stack.length - 1]);
        if (y !== 0) flush();
        else line += " ";
        break;
      }
      case "Tm":
        flush();
        break;
      default:
        break;
    }
    if (!/^(Tj|TJ|'|")$/.test(t)) stack.length = 0;
  }
  flush();
  return out.join("\n");
}

export function pdfSimpleText(buf: Buffer, warnings: string[]): { text: string; pages: number } {
  const latin = buf.toString("latin1");
  const pages = (latin.match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length;
  const texts: string[] = [];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(latin))) {
    const start = m.index + m[0].length;
    const end = latin.indexOf("endstream", start);
    if (end < 0) break;
    const dict = latin.slice(Math.max(0, latin.lastIndexOf("<<", m.index)), m.index);
    let data = buf.subarray(start, end);
    if (/\/FlateDecode/.test(dict)) {
      try {
        data = zlib.inflateSync(data);
      } catch {
        try {
          data = zlib.inflateRawSync(data);
        } catch {
          re.lastIndex = end;
          continue;
        }
      }
    } else if (/\/Filter/.test(dict)) {
      re.lastIndex = end;
      continue; // images and other filters
    }
    const content = data.toString("latin1");
    if (/\b(Tj|TJ)\b/.test(content)) {
      const t = pdfContentText(content);
      if (t) texts.push(t);
    }
    re.lastIndex = end;
  }
  // Latin-1 bytes that are really UTF-8 (simple producers) read back as Korean.
  let text = tidy(texts.join("\n\n"));
  try {
    const asUtf8 = Buffer.from(text, "latin1").toString("utf8");
    if (!asUtf8.includes("�") && asUtf8 !== text) text = asUtf8;
  } catch {
    /* keep */
  }
  warnings.push("간이 추출: pdftotext가 없어 글자 연산자만 읽었습니다(글꼴에 따라 깨질 수 있음)");
  return { text, pages };
}

// ---------- subtitles and video ----------

const stamp = (sec: number) => `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

/** SRT or WebVTT cues as "[mm:ss] text" lines. */
export function subtitleText(raw: string): string {
  const out: string[] = [];
  const blocks = raw.replace(/\r/g, "").replace(/^﻿/, "").split(/\n\s*\n/);
  for (const b of blocks) {
    const lines = b.split("\n").filter((l) => l.trim());
    const ti = lines.findIndex((l) => /-->/.test(l));
    if (ti < 0) continue;
    const m = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,]\d+\s*-->/.exec(lines[ti]);
    if (!m) continue;
    const sec = Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    const text = lines
      .slice(ti + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (text) out.push(`[${stamp(sec)}] ${decodeEntities(text)}`);
  }
  return out.join("\n");
}

const VIDEO = new Set([".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v"]);

export function formatOf(file: string): ExtractFormat {
  const ext = path.extname(file).toLowerCase();
  const map: Record<string, ExtractFormat> = {
    ".md": "md",
    ".markdown": "md",
    ".txt": "txt",
    ".text": "txt",
    ".log": "txt",
    ".html": "html",
    ".htm": "html",
    ".csv": "csv",
    ".tsv": "csv",
    ".docx": "docx",
    ".pptx": "pptx",
    ".xlsx": "xlsx",
    ".hwpx": "hwpx",
    ".hwp": "hwp",
    ".pdf": "pdf",
    ".srt": "srt",
    ".vtt": "vtt",
  };
  return map[ext] ?? (VIDEO.has(ext) ? "video" : "unknown");
}

/** Reads a file as text. Never throws for content problems: they come back as warnings with empty text. */
export async function extractText(file: string, opts: ExtractOptions = {}): Promise<Extracted> {
  const which = opts.which ?? whichOnPath;
  const exec = opts.exec ?? defaultExec;
  const maxChars = opts.maxChars ?? MAX_CHARS;
  const format = formatOf(file);
  const warnings: string[] = [];
  const meta: Extracted["meta"] = {};
  let text = "";
  let method = "none";
  const size = fs.statSync(file).size;
  const done = (): Extracted => {
    if (text.length > maxChars) {
      warnings.push(`글자 ${text.length.toLocaleString()}자 중 ${maxChars.toLocaleString()}자까지만 읽음`);
      text = text.slice(0, maxChars);
    }
    return { text, format, method, chars: text.length, warnings, meta };
  };
  if (format !== "video" && size > MAX_FILE_BYTES) {
    warnings.push(`파일이 너무 큽니다(${Math.round(size / 1048576)}MB, 최대 ${MAX_FILE_BYTES / 1048576}MB)`);
    return done();
  }
  try {
    if (format === "video") {
      const base = file.slice(0, -path.extname(file).length);
      const side = [".ko.srt", ".ko.vtt", ".srt", ".vtt"].map((e) => base + e).find((p) => fs.existsSync(p));
      if (side) {
        text = subtitleText(fs.readFileSync(side, "utf8"));
        method = "sidecar";
      } else if (which("ffmpeg")) {
        try {
          const r = await exec(which("ffmpeg")!, ["-v", "error", "-i", file, "-map", "0:s:0", "-f", "srt", "-"], { timeout: 120_000 });
          text = subtitleText(String(r.stdout));
          method = "ffmpeg";
        } catch {
          /* no subtitle track */
        }
      }
      if (!text) warnings.push("자막이 없습니다. 받아쓰기는 whisper가 필요합니다");
      if (which("ffprobe")) {
        try {
          const r = await exec(which("ffprobe")!, ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file], { timeout: 30_000 });
          const d = Number(String(r.stdout).trim());
          if (Number.isFinite(d)) meta.duration = Math.round(d);
        } catch {
          /* no length */
        }
      }
      return done();
    }
    const buf = fs.readFileSync(file);
    switch (format) {
      case "md":
      case "txt":
      case "csv":
        text = tidy(buf.toString("utf8").replace(/^﻿/, ""));
        method = "plain";
        break;
      case "html": {
        const h = htmlToText(buf.toString("utf8"));
        text = h.text;
        meta.title = h.title;
        method = "plain";
        break;
      }
      case "srt":
      case "vtt":
        text = subtitleText(buf.toString("utf8"));
        method = "subtitle";
        break;
      case "docx":
      case "pptx":
      case "xlsx":
      case "hwpx": {
        const entries = readZip(buf);
        method = "zip-xml";
        if (format === "docx") {
          const d = docxText(entries);
          text = d.text;
          meta.title = d.title;
        } else if (format === "pptx") {
          const p = pptxText(entries);
          text = p.text;
          meta.title = p.title;
          meta.slides = p.slides;
        } else if (format === "xlsx") {
          const x = xlsxText(entries, warnings);
          text = x.text;
          meta.title = x.title;
          meta.sheets = x.sheets;
        } else {
          const h = hwpxText(entries);
          text = h.text;
          meta.title = h.title;
        }
        break;
      }
      case "hwp": {
        const h = hwpText(buf, warnings);
        text = h.text;
        method = h.method;
        break;
      }
      case "pdf": {
        const tool = which("pdftotext");
        if (tool) {
          try {
            const r = await exec(tool, ["-layout", "-enc", "UTF-8", file, "-"], { timeout: 120_000 });
            text = tidy(Buffer.isBuffer(r.stdout) ? r.stdout.toString("utf8") : r.stdout);
            method = "pdftotext";
            meta.pages = (buf.toString("latin1").match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length || undefined;
          } catch (e) {
            warnings.push(`pdftotext 실패: ${(e as Error).message.slice(0, 120)}`);
          }
        }
        if (method !== "pdftotext") {
          const p = pdfSimpleText(buf, warnings);
          text = p.text;
          meta.pages = p.pages || undefined;
          method = "pdf-simple";
        }
        if (!text.trim()) warnings.push("글자가 없는 PDF(스캔일 수 있음)");
        break;
      }
      default:
        warnings.push(`읽을 수 없는 형식입니다: ${path.extname(file) || "(확장자 없음)"}`);
    }
  } catch (e) {
    warnings.push(`읽지 못했습니다: ${(e as Error).message.slice(0, 200)}`);
    text = "";
  }
  return done();
}

// ---------- Notion ----------

export interface NotionPage {
  id: string;
  title: string;
  url: string | null;
  editedAt: number | null;
  markdown: string;
}

type NotionFetch = (url: string, init?: RequestInit) => Promise<Response>;
const NOTION = "https://api.notion.com/v1";
const MAX_BLOCKS = 2000;

interface RichText {
  plain_text?: string;
  href?: string | null;
  annotations?: { code?: boolean; bold?: boolean; italic?: boolean };
}

const rich = (arr: RichText[] | undefined): string =>
  (arr ?? [])
    .map((r) => {
      let t = r.plain_text ?? "";
      if (r.annotations?.code) t = `\`${t}\``;
      if (r.href && /^https?:\/\//.test(r.href)) t = `[${t}](${r.href})`;
      return t;
    })
    .join("");

export class NotionError extends Error {}

/** Reads pages shared with a Notion integration as markdown. The token is only sent to api.notion.com. */
export async function notionImport(o: { token: string; fetch?: NotionFetch; pageIds?: string[]; search?: string; limit?: number }): Promise<NotionPage[]> {
  const f = o.fetch ?? (fetch as NotionFetch);
  const headers = { authorization: `Bearer ${o.token}`, "notion-version": "2022-06-28", "content-type": "application/json" };
  const call = async (pathname: string, body?: unknown): Promise<any> => {
    const r = await f(`${NOTION}${pathname}`, { method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 401) throw new NotionError("노션 토큰이 올바르지 않습니다");
    if (r.status === 404) throw new NotionError("이 페이지가 통합에 공유되지 않았습니다(노션 페이지의 연결에 통합을 추가하세요)");
    if (r.status === 429) throw new NotionError("노션 요청이 너무 잦습니다. 잠시 뒤 다시");
    if (!r.ok) throw new NotionError(`노션 오류 ${r.status}`);
    return r.json();
  };
  const titleOf = (page: any): string => {
    for (const v of Object.values<any>(page?.properties ?? {})) if (v?.type === "title") return rich(v.title) || "제목 없음";
    return "제목 없음";
  };
  let ids = (o.pageIds ?? []).map((x) => x.replace(/-/g, "").slice(-32));
  const pages: any[] = [];
  if (!ids.length) {
    const r = await call("/search", { query: o.search ?? "", filter: { property: "object", value: "page" }, page_size: Math.min(100, o.limit ?? 20) });
    pages.push(...(r.results ?? []).slice(0, o.limit ?? 20));
    ids = [];
  } else for (const id of ids) pages.push(await call(`/pages/${id}`));
  const out: NotionPage[] = [];
  for (const page of pages) {
    let count = 0;
    const lines: string[] = [];
    const walk = async (blockId: string, depth: number) => {
      let cursor: string | undefined;
      do {
        const r = await call(`/blocks/${blockId}/children?page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ""}`);
        for (const b of r.results ?? []) {
          if (++count > MAX_BLOCKS) return;
          const pad = "  ".repeat(depth);
          const v = b[b.type] ?? {};
          const t = rich(v.rich_text);
          switch (b.type) {
            case "paragraph":
              lines.push(t ? pad + t : "");
              break;
            case "heading_1":
            case "heading_2":
            case "heading_3":
              lines.push("", `${"#".repeat(Number(b.type.slice(-1)) + 1)} ${t}`);
              break;
            case "bulleted_list_item":
            case "toggle":
              lines.push(`${pad}- ${t}`);
              break;
            case "numbered_list_item":
              lines.push(`${pad}1. ${t}`);
              break;
            case "to_do":
              lines.push(`${pad}- [${v.checked ? "x" : " "}] ${t}`);
              break;
            case "quote":
            case "callout":
              lines.push(`${pad}> ${t}`);
              break;
            case "code":
              lines.push("```" + (v.language ?? ""), rich(v.rich_text), "```");
              break;
            case "divider":
              lines.push("---");
              break;
            case "table_row":
              lines.push(`${pad}| ${(v.cells ?? []).map((c: RichText[]) => rich(c)).join(" | ")} |`);
              break;
            case "child_page":
              lines.push(`${pad}- (하위 페이지) ${v.title ?? ""}`);
              break;
            case "image":
            case "file":
            case "pdf":
            case "video":
              if (rich(v.caption)) lines.push(`${pad}(${b.type}) ${rich(v.caption)}`);
              break;
            default:
              if (t) lines.push(pad + t);
          }
          if (b.has_children && b.type !== "child_page" && depth < 4) await walk(b.id, b.type === "table" ? depth : depth + 1);
        }
        cursor = r.has_more ? r.next_cursor : undefined;
      } while (cursor);
    };
    await walk(page.id, 0);
    const title = titleOf(page);
    out.push({ id: page.id, title, url: typeof page.url === "string" ? page.url : null, editedAt: page.last_edited_time ? Date.parse(page.last_edited_time) : null, markdown: tidy(`# ${title}\n\n${lines.join("\n")}`) });
  }
  return out;
}

/** Pages of a Notion export zip (Markdown & CSV or HTML). Titles lose Notion's 32-hex suffix. */
export function notionExportZip(file: string): NotionPage[] {
  const entries = readZip(fs.readFileSync(file));
  const out: NotionPage[] = [];
  for (const e of entries) {
    const ext = path.extname(e.name).toLowerCase();
    if (ext !== ".md" && ext !== ".html") continue;
    const base = path.posix.basename(e.name, ext);
    const id = /([0-9a-f]{32})$/i.exec(base)?.[1] ?? base;
    const title = base.replace(/\s*[0-9a-f]{32}$/i, "").trim() || "제목 없음";
    const raw = e.read().toString("utf8");
    const md = ext === ".md" ? tidy(raw) : htmlToText(raw).text;
    out.push({ id, title, url: null, editedAt: null, markdown: md.startsWith("#") ? md : `# ${title}\n\n${md}` });
  }
  return out;
}
