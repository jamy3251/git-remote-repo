import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { extractText, hwpSectionText, notionExportZip, notionImport, pdfContentText, readCfb, readZip, subtitleText, type Exec } from "../src/extract.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-extract-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const put = (name: string, data: string | Buffer) => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, data);
  return p;
};
const noTools = { which: () => null };

/** A minimal zip writer (deflate) for building Office/HWPX files in the test. */
function zip(files: Record<string, string | Buffer>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const data = zlib.deflateRawSync(raw);
    const n = Buffer.from(name, "utf8");
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(n.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, n, data);
    centrals.push(ch, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

/** A minimal OLE compound file writer: small streams go to the mini stream, large ones to sectors. */
function cfb(streams: Array<{ path: string; data: Buffer }>): Buffer {
  const FREE = 0xffffffff;
  const END = 0xfffffffe;
  interface E {
    name: string;
    type: number;
    left: number;
    right: number;
    child: number;
    start: number;
    size: number;
    data?: Buffer;
  }
  const entries: E[] = [{ name: "Root Entry", type: 5, left: FREE, right: FREE, child: FREE, start: END, size: 0 }];
  const storages = new Map<string, number>();
  const lastChild = new Map<number, number>();
  const link = (parent: number, idx: number) => {
    const prev = lastChild.get(parent);
    if (prev === undefined) entries[parent].child = idx;
    else entries[prev].right = idx;
    lastChild.set(parent, idx);
  };
  for (const s of streams) {
    const parts = s.path.split("/");
    let parent = 0;
    for (const st of parts.slice(0, -1)) {
      let idx = storages.get(st);
      if (idx === undefined) {
        idx = entries.push({ name: st, type: 1, left: FREE, right: FREE, child: FREE, start: 0, size: 0 }) - 1;
        storages.set(st, idx);
        link(parent, idx);
      }
      parent = idx;
    }
    const idx = entries.push({ name: parts[parts.length - 1], type: 2, left: FREE, right: FREE, child: FREE, start: END, size: s.data.length, data: s.data }) - 1;
    link(parent, idx);
  }
  const small = entries.filter((e) => e.type === 2 && e.size < 4096);
  const big = entries.filter((e) => e.type === 2 && e.size >= 4096);
  const miniParts: Buffer[] = [];
  const miniFat: number[] = [];
  let miniSec = 0;
  for (const e of small) {
    const n = Math.max(1, Math.ceil(e.size / 64));
    e.start = miniSec;
    for (let i = 0; i < n; i++) miniFat.push(i === n - 1 ? END : miniSec + i + 1);
    miniSec += n;
    const padded = Buffer.alloc(n * 64);
    e.data!.copy(padded);
    miniParts.push(padded);
  }
  const ministream = Buffer.concat(miniParts);
  const secs = (len: number) => Math.ceil(len / 512);
  const dirSecs = secs(entries.length * 128);
  const miniFatSecs = secs(miniFat.length * 4);
  const miniStreamSecs = secs(ministream.length);
  const bigSecs = big.reduce((a, e) => a + secs(e.size), 0);
  const rest = dirSecs + miniFatSecs + miniStreamSecs + bigSecs;
  let f = 1;
  while (Math.ceil((f + rest) / 128) > f) f++;
  const total = f + rest;
  const fat = new Array<number>(f * 128).fill(FREE);
  for (let i = 0; i < f; i++) fat[i] = 0xfffffffd;
  let next = f;
  const alloc = (n: number) => {
    const start = next;
    for (let i = 0; i < n; i++) fat[start + i] = i === n - 1 ? END : start + i + 1;
    next += n;
    return n ? start : END;
  };
  const dirStart = alloc(dirSecs);
  const miniFatStart = alloc(miniFatSecs);
  const miniStreamStart = alloc(miniStreamSecs);
  entries[0].start = miniStreamStart;
  entries[0].size = ministream.length;
  for (const e of big) e.start = alloc(secs(e.size));
  const body = Buffer.alloc(total * 512);
  const fatBuf = Buffer.alloc(f * 512);
  fat.forEach((v, i) => fatBuf.writeUInt32LE(v >>> 0, i * 4));
  fatBuf.copy(body, 0);
  const dirBuf = Buffer.alloc(dirSecs * 512);
  entries.forEach((e, i) => {
    const o = i * 128;
    const nm = Buffer.from(e.name + "\0", "utf16le");
    nm.copy(dirBuf, o);
    dirBuf.writeUInt16LE(nm.length, o + 0x40);
    dirBuf[o + 0x42] = e.type;
    dirBuf.writeUInt32LE(e.left >>> 0, o + 0x44);
    dirBuf.writeUInt32LE(e.right >>> 0, o + 0x48);
    dirBuf.writeUInt32LE(e.child >>> 0, o + 0x4c);
    dirBuf.writeUInt32LE(e.start >>> 0, o + 0x74);
    dirBuf.writeUInt32LE(e.size >>> 0, o + 0x78);
  });
  for (let i = entries.length; i < dirSecs * 4; i++) {
    const o = i * 128;
    dirBuf.writeUInt32LE(FREE, o + 0x44);
    dirBuf.writeUInt32LE(FREE, o + 0x48);
    dirBuf.writeUInt32LE(FREE, o + 0x4c);
  }
  dirBuf.copy(body, dirStart * 512);
  if (miniFatSecs) {
    const mf = Buffer.alloc(miniFatSecs * 512, 0xff);
    miniFat.forEach((v, i) => mf.writeUInt32LE(v >>> 0, i * 4));
    mf.copy(body, miniFatStart * 512);
  }
  ministream.copy(body, miniStreamStart * 512);
  for (const e of big) e.data!.copy(body, e.start * 512);
  const h = Buffer.alloc(512);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(h, 0);
  h.writeUInt16LE(0x3e, 0x18);
  h.writeUInt16LE(3, 0x1a);
  h.writeUInt16LE(0xfffe, 0x1c);
  h.writeUInt16LE(9, 0x1e);
  h.writeUInt16LE(6, 0x20);
  h.writeUInt32LE(f, 0x2c);
  h.writeUInt32LE(dirStart >>> 0, 0x30);
  h.writeUInt32LE(4096, 0x38);
  h.writeUInt32LE((miniFatSecs ? miniFatStart : END) >>> 0, 0x3c);
  h.writeUInt32LE(miniFatSecs, 0x40);
  h.writeUInt32LE(END, 0x44);
  for (let i = 0; i < 109; i++) h.writeUInt32LE(i < f ? i : FREE, 0x4c + i * 4);
  return Buffer.concat([h, body]);
}

/** HWP body records: one PARA_TEXT per paragraph (with a tab control inside the first). */
function hwpRecords(paras: string[], withTab = false): Buffer {
  const out: Buffer[] = [];
  paras.forEach((p, i) => {
    const units: number[] = [];
    [...p].forEach((ch, k) => {
      if (withTab && i === 0 && k === 2) units.push(9, 0, 0, 0, 0, 0, 0, 9); // a tab is an inline control: 8 units
      units.push(ch.charCodeAt(0));
    });
    units.push(13);
    const body = Buffer.alloc(units.length * 2);
    units.forEach((u, k) => body.writeUInt16LE(u, k * 2));
    const head = Buffer.alloc(4);
    head.writeUInt32LE(66 | (0 << 10) | (0 << 20), 0); // PARA_HEADER with no body
    out.push(head);
    if (body.length >= 0xfff) {
      const h = Buffer.alloc(8);
      h.writeUInt32LE((67 | (0xfff << 20)) >>> 0, 0);
      h.writeUInt32LE(body.length, 4);
      out.push(h, body);
    } else {
      const h = Buffer.alloc(4);
      h.writeUInt32LE((67 | (body.length << 20)) >>> 0, 0);
      out.push(h, body);
    }
  });
  return Buffer.concat(out);
}

function hwpFile(o: { props: number; sections: Buffer[]; preview?: string }): Buffer {
  const header = Buffer.alloc(256);
  header.write("HWP Document File", 0, "latin1");
  header.writeUInt32LE(0x05000300, 32);
  header.writeUInt32LE(o.props, 36);
  const streams = [{ path: "FileHeader", data: header }];
  o.sections.forEach((s, i) => streams.push({ path: `BodyText/Section${i}`, data: o.props & 1 ? zlib.deflateRawSync(s) : s }));
  if (o.preview) streams.push({ path: "PrvText", data: Buffer.from(o.preview, "utf16le") });
  return cfb(streams);
}

/** Deterministic Hangul text that does not compress well (so the section is a big stream). */
function noisyHangul(n: number, seed = 7): string {
  let x = seed;
  let s = "";
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    s += String.fromCharCode(0xac00 + (x % 11172));
  }
  return s;
}

describe("plain formats", () => {
  it("reads markdown, html (tags out, entities decoded) and csv", async () => {
    expect((await extractText(put("a.md", "\ufeff# 제목\r\n\r\n본문입니다\n"), noTools)).text).toBe("# 제목\n\n본문입니다");
    const h = await extractText(put("a.html", "<html><head><title>회의 &amp; 결정</title><style>.x{}</style></head><body><h2>안건</h2><p>배포는 &lt;화요일&gt;&#44; 끝</p><ul><li>하나</li><li>둘</li></ul><script>alert(1)</script></body></html>"), noTools);
    expect(h.meta.title).toBe("회의 & 결정");
    expect(h.text).toContain("## 안건");
    expect(h.text).toContain("배포는 <화요일>, 끝");
    expect(h.text).toContain("- 하나\n");
    expect(h.text).not.toContain("alert");
    expect((await extractText(put("a.csv", "이름,역할\n정모,백엔드\n"), noTools)).text).toContain("정모,백엔드");
  });

  it("turns srt and vtt cues into timed lines", () => {
    expect(subtitleText("1\n00:00:05,000 --> 00:00:07,000\n안녕하세요\n\n2\n00:01:02,500 --> 00:01:04,000\n<i>배포</i> 이야기\n")).toBe("[00:05] 안녕하세요\n[01:02] 배포 이야기");
    expect(subtitleText("WEBVTT\n\n00:10.000 --> 00:12.000\n짧은 형식\n\n01:00:00.000 --> 01:00:01.000\n한 시간\n")).toBe("[00:10] 짧은 형식\n[60:00] 한 시간");
  });

  it("refuses an unknown format and cuts very long text with a warning", async () => {
    const u = await extractText(put("a.bin", "x"), noTools);
    expect(u.format).toBe("unknown");
    expect(u.warnings[0]).toContain("읽을 수 없는 형식");
    const long = await extractText(put("long.txt", "가".repeat(500)), { ...noTools, maxChars: 100 });
    expect(long.chars).toBe(100);
    expect(long.warnings[0]).toContain("100자까지만");
  });
});

describe("zip-based office files", () => {
  it("reads docx paragraphs, headings, lists and the title", async () => {
    const doc = `<?xml version="1.0"?><w:document><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>결제 설계</w:t></w:r></w:p>
      <w:p><w:r><w:t xml:space="preserve">카드만 </w:t></w:r><w:r><w:t>받습니다 &amp; 끝</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>환불은 7일</w:t></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="2"/></w:pPr><w:r><w:t>남은 일</w:t></w:r><w:r><w:tab/><w:t>표</w:t></w:r></w:p>
    </w:body></w:document>`;
    const x = await extractText(put("a.docx", zip({ "word/document.xml": doc, "docProps/core.xml": "<cp:coreProperties><dc:title>결제 문서</dc:title></cp:coreProperties>" })), noTools);
    expect(x.method).toBe("zip-xml");
    expect(x.meta.title).toBe("결제 문서");
    expect(x.text).toBe("# 결제 설계\n카드만 받습니다 & 끝\n- 환불은 7일\n## 남은 일\t표");
  });

  it("reads pptx slides in number order", async () => {
    const slide = (title: string, body: string) => `<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${title}</a:t></a:r></a:p><a:p><a:r><a:t>${body}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
    const x = await extractText(put("a.pptx", zip({ "ppt/slides/slide10.xml": slide("열번째", "끝"), "ppt/slides/slide2.xml": slide("둘째", "가격"), "ppt/slides/slide1.xml": slide("첫째", "소개") })), noTools);
    expect(x.meta.slides).toBe(3);
    expect(x.text.indexOf("슬라이드 1: 첫째")).toBeLessThan(x.text.indexOf("슬라이드 2: 둘째"));
    expect(x.text).toContain("## 슬라이드 3: 열번째\n끝");
  });

  it("reads xlsx shared strings, inline strings, numbers and gaps", async () => {
    const x = await extractText(
      put(
        "a.xlsx",
        zip({
          "xl/workbook.xml": '<workbook><sheets><sheet name="매출" sheetId="1" r:id="rId1"/></sheets></workbook>',
          "xl/sharedStrings.xml": "<sst><si><t>지점</t></si><si><r><t>강</t></r><r><t>남</t></r></si></sst>",
          "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>금액</t></is></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="C2"><v>1200</v></c></row></sheetData></worksheet>',
        }),
      ),
      noTools,
    );
    expect(x.meta.sheets).toBe(1);
    expect(x.text).toBe("## 시트 매출\n지점\t금액\n강남\t\t1200");
  });

  it("reads hwpx sections", async () => {
    const sec = (t: string) => `<hs:sec><hp:p><hp:run><hp:t>${t}</hp:t></hp:run></hp:p><hp:p><hp:run><hp:t>둘째 &lt;줄&gt;</hp:t></hp:run></hp:p></hs:sec>`;
    const x = await extractText(put("a.hwpx", zip({ "Contents/section1.xml": sec("다음 구역"), "Contents/section0.xml": sec("첫 구역"), "Contents/content.hpf": "<opf:package><opf:metadata><opf:title>공문</opf:title></opf:metadata></opf:package>" })), noTools);
    expect(x.meta.title).toBe("공문");
    expect(x.text).toBe("첫 구역\n둘째 <줄>\n다음 구역\n둘째 <줄>");
  });

  it("reads a Notion export zip, dropping the id from titles", () => {
    const p = put("notion.zip", zip({ "Export/회의록 0123456789abcdef0123456789abcdef.md": "# 회의록\n\n결정: 금요일 배포 금지", "Export/기획 fedcba9876543210fedcba9876543210.html": "<h1>기획</h1><p>첫 화면</p>", "Export/image.png": Buffer.from([1, 2]) }));
    const pages = notionExportZip(p);
    expect(pages.map((x) => x.title).sort()).toEqual(["기획", "회의록"]);
    expect(pages.find((x) => x.title === "회의록")!.id).toBe("0123456789abcdef0123456789abcdef");
    expect(pages.find((x) => x.title === "기획")!.markdown).toContain("첫 화면");
  });

  it("says why a broken zip could not be read", async () => {
    const x = await extractText(put("broken.docx", "not a zip"), noTools);
    expect(x.text).toBe("");
    expect(x.warnings[0]).toContain("zip이 아닙니다");
    expect(() => readZip(Buffer.from("PK"))).toThrow();
  });
});

describe("HWP 5.x", () => {
  it("reads compressed body sections from the mini stream and from sectors, with controls removed", async () => {
    const long = noisyHangul(2600);
    const file = put("a.hwp", hwpFile({ props: 1, sections: [hwpRecords(["안녕하세요", "두 번째 문단"], true), hwpRecords([long, "끝 문단"])], preview: "미리보기" }));
    const streams = readCfb(fs.readFileSync(file));
    expect([...streams.keys()].sort()).toEqual(["BodyText/Section0", "BodyText/Section1", "FileHeader", "PrvText"]);
    expect(streams.get("BodyText/Section1")!.length).toBeGreaterThanOrEqual(4096); // a big stream, read through the FAT
    const x = await extractText(file, noTools);
    expect(x.method).toBe("hwp-body");
    expect(x.text.split("\n").slice(0, 2)).toEqual(["안녕\t하세요", "두 번째 문단"]);
    expect(x.text).toContain(long);
    expect(x.text.endsWith("끝 문단")).toBe(true);
  });

  it("falls back to the preview text for a distribution or encrypted document", async () => {
    const x = await extractText(put("b.hwp", hwpFile({ props: 1 | 4, sections: [hwpRecords(["안 보임"])], preview: "배포용 미리보기" })), noTools);
    expect(x.method).toBe("hwp-preview");
    expect(x.text).toBe("배포용 미리보기");
    expect(x.warnings[0]).toContain("배포용");
    const e = await extractText(put("c.hwp", hwpFile({ props: 1 | 2, sections: [], preview: "암호 미리보기" })), noTools);
    expect(e.warnings[0]).toContain("암호");
  });

  it("reads uncompressed sections and line breaks inside a paragraph", () => {
    const units = [0x41, 10, 0x42, 13];
    const body = Buffer.alloc(units.length * 2);
    units.forEach((u, i) => body.writeUInt16LE(u, i * 2));
    const h = Buffer.alloc(4);
    h.writeUInt32LE((67 | (body.length << 20)) >>> 0, 0);
    expect(hwpSectionText(Buffer.concat([h, body]))).toBe("A\nB");
  });

  it("says a non-HWP compound file is not HWP", async () => {
    const x = await extractText(put("d.hwp", cfb([{ path: "Other", data: Buffer.from("x") }])), noTools);
    expect(x.warnings[0]).toContain("HWP 문서가 아닙니다");
  });
});

describe("PDF", () => {
  const pdf = (content: string) => {
    const data = zlib.deflateSync(Buffer.from(content, "latin1"));
    return Buffer.concat([
      Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n", "latin1"),
      Buffer.from(`4 0 obj\n<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`, "latin1"),
      data,
      Buffer.from("\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1"),
    ]);
  };

  it("pulls text from Tj/TJ/' operators when pdftotext is not there", async () => {
    const x = await extractText(put("a.pdf", pdf("BT /F1 12 Tf 72 720 Td (Hello PDF) Tj 0 -14 Td [(Wor) -300 (ld)] TJ (next \\(line\\)) ' ET")), noTools);
    expect(x.method).toBe("pdf-simple");
    expect(x.meta.pages).toBe(1);
    expect(x.text).toBe("Hello PDF\nWor ld\nnext (line)");
    expect(x.warnings[0]).toContain("간이 추출");
  });

  it("uses pdftotext when it is on PATH", async () => {
    const calls: string[][] = [];
    const exec: Exec = async (cmd, args) => (calls.push([cmd, ...args]), { stdout: Buffer.from("  본문 첫 줄\n\n\n\n둘째 줄  \n") });
    const x = await extractText(put("b.pdf", pdf("BT (x) Tj ET")), { which: (c) => (c === "pdftotext" ? "C:/bin/pdftotext.exe" : null), exec });
    expect(x.method).toBe("pdftotext");
    expect(x.text).toBe("본문 첫 줄\n\n둘째 줄");
    expect(calls[0].slice(0, 4)).toEqual(["C:/bin/pdftotext.exe", "-layout", "-enc", "UTF-8"]);
  });

  it("warns for a PDF without text (a scan)", async () => {
    const x = await extractText(put("scan.pdf", Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Page >>\nendobj\n%%EOF", "latin1")), noTools);
    expect(x.text).toBe("");
    expect(x.warnings.some((w) => w.includes("글자가 없는 PDF"))).toBe(true);
  });

  it("reads hex strings and UTF-16 hex", () => {
    expect(pdfContentText("BT <48656c6c6f> Tj ET")).toBe("Hello");
    expect(pdfContentText("BT <FEFFD55CAE00> Tj ET")).toBe("한글");
  });
});

describe("video", () => {
  it("reads a sidecar subtitle first", async () => {
    put("talk.mp4", "fake");
    put("talk.ko.srt", "1\n00:00:01,000 --> 00:00:02,000\n자막 한 줄\n");
    const x = await extractText(path.join(dir, "talk.mp4"), noTools);
    expect(x.method).toBe("sidecar");
    expect(x.text).toBe("[00:01] 자막 한 줄");
  });

  it("asks ffmpeg for a subtitle track and ffprobe for the length", async () => {
    const exec: Exec = async (cmd) => (cmd.includes("ffprobe") ? { stdout: "125.4\n" } : { stdout: "1\n00:00:03,000 --> 00:00:04,000\n트랙 자막\n" });
    const x = await extractText(put("meet.mkv", "fake"), { which: (c) => `/bin/${c}`, exec });
    expect(x.method).toBe("ffmpeg");
    expect(x.text).toBe("[00:03] 트랙 자막");
    expect(x.meta.duration).toBe(125);
  });

  it("says speech needs whisper when there is no subtitle anywhere", async () => {
    const x = await extractText(put("silent.webm", "fake"), noTools);
    expect(x.text).toBe("");
    expect(x.warnings).toEqual(["자막이 없습니다. 받아쓰기는 whisper가 필요합니다"]);
  });
});

describe("Notion", () => {
  const TOKEN = "secret_abc123";
  const make = (status = 200) => {
    const seen: Array<{ url: string; auth: string | null }> = [];
    const f = async (url: string, init?: RequestInit) => {
      seen.push({ url, auth: new Headers(init?.headers).get("authorization") });
      if (status !== 200) return new Response("{}", { status });
      const u = new URL(url);
      const j = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
      if (u.pathname === "/v1/search") return j({ results: [{ id: "p1", url: "https://www.notion.so/p1", last_edited_time: "2026-12-01T00:00:00.000Z", properties: { 이름: { type: "title", title: [{ plain_text: "주간 회의" }] } } }] });
      if (u.pathname === "/v1/blocks/p1/children" && !u.searchParams.get("start_cursor"))
        return j({
          results: [
            { id: "b1", type: "heading_2", heading_2: { rich_text: [{ plain_text: "결정" }] } },
            { id: "b2", type: "paragraph", paragraph: { rich_text: [{ plain_text: "문서는 " }, { plain_text: "여기", href: "https://example.com/doc" }] } },
            { id: "b3", type: "to_do", to_do: { rich_text: [{ plain_text: "시험 추가" }], checked: true } },
            { id: "t1", type: "toggle", has_children: true, toggle: { rich_text: [{ plain_text: "자세히" }] } },
          ],
          has_more: true,
          next_cursor: "c2",
        });
      if (u.pathname === "/v1/blocks/p1/children") return j({ results: [{ id: "b5", type: "code", code: { language: "ts", rich_text: [{ plain_text: "const a = 1" }] } }], has_more: false });
      if (u.pathname === "/v1/blocks/t1/children") return j({ results: [{ id: "b4", type: "bulleted_list_item", bulleted_list_item: { rich_text: [{ plain_text: "안쪽 내용", annotations: { code: true } }] } }], has_more: false });
      if (u.pathname === "/v1/pages/p2") return j({ id: "p2", url: null, properties: { title: { type: "title", title: [{ plain_text: "지정 페이지" }] } } });
      if (u.pathname === "/v1/blocks/p2/children") return j({ results: [], has_more: false });
      return new Response("{}", { status: 404 });
    };
    return { f, seen };
  };

  it("reads shared pages block by block, through toggles and later pages, into markdown", async () => {
    const { f, seen } = make();
    const pages = await notionImport({ token: TOKEN, fetch: f });
    expect(pages).toHaveLength(1);
    const p = pages[0];
    expect(p).toMatchObject({ id: "p1", title: "주간 회의", url: "https://www.notion.so/p1", editedAt: Date.parse("2026-12-01T00:00:00.000Z") });
    expect(p.markdown).toBe("# 주간 회의\n\n### 결정\n문서는 [여기](https://example.com/doc)\n- [x] 시험 추가\n- 자세히\n  - `안쪽 내용`\n```ts\nconst a = 1\n```");
    expect(p.markdown).not.toContain(TOKEN);
    expect(seen.every((s) => s.url.startsWith("https://api.notion.com/v1/") && s.auth === `Bearer ${TOKEN}`)).toBe(true);
    expect(seen.some((s) => s.url.includes("start_cursor=c2"))).toBe(true);
  });

  it("reads named pages, and explains a bad token or an unshared page", async () => {
    const { f } = make();
    expect((await notionImport({ token: TOKEN, fetch: f, pageIds: ["https://www.notion.so/x-0000000000000000000000000000p2".slice(-2)] }))[0].title).toBe("지정 페이지");
    await expect(notionImport({ token: TOKEN, fetch: make(401).f })).rejects.toThrow("노션 토큰이 올바르지 않습니다");
    await expect(notionImport({ token: TOKEN, fetch: make(404).f, pageIds: ["p9"] })).rejects.toThrow("공유되지 않았습니다");
  });
});
