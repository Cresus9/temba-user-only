/**
 * Draws one Temba ticket as a PNG for WhatsApp. Pure TypeScript: no canvas, no wasm, no static
 * file, no network, so it runs in Supabase Edge Functions, Deno and Node alike.
 * Same look as the ticket pass on tembas.com: blue head with the dome pattern, white body, QR stub.
 */
import { DOME, FONTS, LOGO } from "./ticketAssets.ts";

export type QrMatrix = { size: number; get: (row: number, col: number) => boolean };

export type TicketImageInput = {
  eventTitle: string;
  /** "sam. 26 déc. 2026" */
  dateLabel: string;
  /** "16:00" */
  timeLabel?: string | null;
  place?: string | null;
  tierName: string;
  holder?: string | null;
  price?: number | null;
  /** First 8 characters of the ticket id, like the web ticket. */
  ticketCode: string;
  orderCode?: string | null;
  index: number;
  total: number;
  qr: QrMatrix;
  /** Preview only: prints a "SPÉCIMEN" band so the image cannot pass for a real ticket. */
  specimen?: boolean;
};

type Rgb = [number, number, number];
type FontName = keyof typeof FONTS;
type Glyph = { advance: number; contours: number[][] };

const WIDTH = 1080;
const BLUE: Rgb = [0x3d, 0x3f, 0xe2];
const DARK_BLUE: Rgb = [0x2f, 0x30, 0x95];
const INK: Rgb = [0x03, 0x06, 0x1e];
const MUTE: Rgb = [0x5e, 0x62, 0x78];
const LINE: Rgb = [0xd9, 0xdb, 0xe6];
const PAPER: Rgb = [0xf4, 0xf5, 0xfa];
const WHITE: Rgb = [255, 255, 255];
const HEAD_LABEL: Rgb = [0xd9, 0xda, 0xfb];
const GOLD: Rgb = [0xf6, 0xb8, 0x4a];
const GREEN: Rgb = [0x0b, 0x7a, 0x52];

const glyphCache = new Map<string, Glyph>();

function glyph(font: FontName, ch: string): Glyph | null {
  const key = font + ch;
  const hit = glyphCache.get(key);
  if (hit) return hit;
  if (!Object.hasOwn(FONTS[font], ch)) return null;
  const [advance, ...paths] = FONTS[font][ch].split("|");
  const contours = paths.map((p) => {
    const n = p.split(" ").map(Number);
    for (let i = 2; i < n.length; i++) n[i] += n[i - 2];
    return n;
  });
  const g = { advance: Number(advance), contours };
  glyphCache.set(key, g);
  return g;
}

/** Keeps only drawable characters: compatibility forms and unknown accents are simplified, emoji dropped. */
export function drawableText(text: unknown, font: FontName = "semi"): string {
  let out = "";
  for (const ch of String(text ?? "").normalize("NFKC")) {
    if (Object.hasOwn(FONTS[font], ch)) out += ch;
    else if (/\s/.test(ch)) out += " ";
    else for (const base of ch.normalize("NFD")) if (Object.hasOwn(FONTS[font], base)) out += base;
  }
  return out.replace(/\s+/g, " ").trim();
}

class Canvas {
  readonly data: Uint8Array;
  constructor(readonly width: number, readonly height: number, bg: Rgb) {
    this.data = new Uint8Array(width * height * 3);
    this.rect(0, 0, width, height, bg);
  }

  rect(x: number, y: number, w: number, h: number, c: Rgb) {
    const x0 = Math.max(0, Math.round(x)), x1 = Math.min(this.width, Math.round(x + w));
    const y0 = Math.max(0, Math.round(y)), y1 = Math.min(this.height, Math.round(y + h));
    if (x1 <= x0 || y1 <= y0) return;
    const first = (y0 * this.width + x0) * 3;
    for (let i = first, n = first + (x1 - x0) * 3; i < n; i += 3) this.data.set(c, i);
    for (let yy = y0 + 1; yy < y1; yy++) this.data.copyWithin((yy * this.width + x0) * 3, first, first + (x1 - x0) * 3);
  }

  blend(x: number, y: number, c: Rgb, a: number) {
    if (a <= 0 || x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = (y * this.width + x) * 3;
    const k = a > 1 ? 1 : a;
    for (let j = 0; j < 3; j++) this.data[i + j] = Math.round(this.data[i + j] + (c[j] - this.data[i + j]) * k);
  }

  /** Anti-aliased fill of closed polygons (pixel coordinates), exact area coverage. */
  fill(polys: number[][], c: Rgb) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of polys) for (let i = 0; i < p.length; i += 2) {
      minX = Math.min(minX, p[i]); maxX = Math.max(maxX, p[i]);
      minY = Math.min(minY, p[i + 1]); maxY = Math.max(maxY, p[i + 1]);
    }
    if (!(maxX > minX)) return;
    const ox = Math.floor(minX), oy = Math.floor(minY);
    const w = Math.ceil(maxX) - ox + 2, h = Math.ceil(maxY) - oy + 1;
    const acc = new Float32Array(w * h + 2);
    for (const p of polys) {
      for (let i = 0; i < p.length; i += 2) {
        const j = (i + 2) % p.length;
        this.edge(acc, w, p[i] - ox, p[i + 1] - oy, p[j] - ox, p[j + 1] - oy);
      }
    }
    for (let y = 0; y < h; y++) {
      let sum = 0;
      for (let x = 0; x < w; x++) {
        sum += acc[y * w + x];
        const a = Math.abs(sum);
        if (a > 0.004) this.blend(ox + x, oy + y, c, a);
      }
    }
  }

  private edge(acc: Float32Array, w: number, ax: number, ay: number, bx: number, by: number) {
    if (ay === by) return;
    const dir = ay < by ? 1 : -1;
    if (dir < 0) [ax, ay, bx, by] = [bx, by, ax, ay];
    const slope = (bx - ax) / (by - ay);
    let x = ax;
    for (let y = Math.floor(ay); y < Math.ceil(by); y++) {
      const row = y * w;
      const dy = Math.min(y + 1, by) - Math.max(y, ay);
      const xNext = x + slope * dy;
      const d = dy * dir;
      const x0 = Math.min(x, xNext), x1 = Math.max(x, xNext);
      const x0f = Math.floor(x0), x1c = Math.ceil(x1);
      if (x1c <= x0f + 1) {
        const xm = (x0 + x1) / 2 - x0f;
        acc[row + x0f] += d * (1 - xm);
        acc[row + x0f + 1] += d * xm;
      } else {
        const s = 1 / (x1 - x0);
        const f0 = x0 - x0f;
        const a0 = 0.5 * s * (1 - f0) * (1 - f0);
        const f1 = x1 - x1c + 1;
        const am = 0.5 * s * f1 * f1;
        acc[row + x0f] += d * a0;
        if (x1c === x0f + 2) {
          acc[row + x0f + 1] += d * (1 - a0 - am);
        } else {
          const a1 = s * (1.5 - f0);
          acc[row + x0f + 1] += d * (a1 - a0);
          for (let xi = x0f + 2; xi < x1c - 1; xi++) acc[row + xi] += d * s;
          const a2 = a1 + (x1c - x0f - 3) * s;
          acc[row + x1c - 1] += d * (1 - a2 - am);
        }
        acc[row + x1c] += d * am;
      }
      x = xNext;
    }
  }

  round(x: number, y: number, w: number, h: number, r: number, c: Rgb) {
    const p: number[] = [];
    const corner = (cx: number, cy: number, from: number) => {
      for (let i = 0; i <= 14; i++) {
        const a = from + (Math.PI / 2) * (i / 14);
        p.push(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      }
    };
    corner(x + w - r, y + h - r, 0);
    corner(x + r, y + h - r, Math.PI / 2);
    corner(x + r, y + r, Math.PI);
    corner(x + w - r, y + r, Math.PI * 1.5);
    this.fill([p], c);
  }

  text(raw: string, x: number, baseline: number, font: FontName, size: number, c: Rgb, spacing = 0): void {
    const k = size / 1000;
    let pen = x;
    for (const ch of raw) {
      const g = glyph(font, ch);
      if (!g) continue;
      if (g.contours.length) {
        this.fill(g.contours.map((n) => n.map((v, i) => (i % 2 ? baseline - v * k : pen + v * k))), c);
      }
      pen += g.advance * k + spacing;
    }
  }
}

function textWidth(raw: string, font: FontName, size: number, spacing = 0): number {
  let w = 0;
  for (const ch of raw) w += ((glyph(font, ch)?.advance ?? 0) * size) / 1000 + spacing;
  return w;
}

function ellipsize(text: string, font: FontName, size: number, max: number): string {
  if (textWidth(text, font, size) <= max) return text;
  let t = text;
  while (t && textWidth(t + "…", font, size) > max) t = t.slice(0, -1).trimEnd();
  return t + "…";
}

function wrap(text: string, font: FontName, size: number, max: number, maxLines: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? line + " " + word : word;
    if (line && textWidth(next, font, size) > max) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) lines.splice(maxLines - 1, lines.length, lines.slice(maxLines - 1).join(" "));
  return lines.map((l) => ellipsize(l, font, size, max));
}

function decodeAlpha(): Uint8Array {
  const bin = atob(LOGO.alpha);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const money = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ") + " F CFA";

/** Pixels of one ticket. Exported for tests; use renderTicketPng to send. */
export function drawTicket(t: TicketImageInput): { width: number; height: number; data: Uint8Array } {
  const M = 40, PAD = 56;
  const cardX = M, cardW = WIDTH - 2 * M, left = cardX + PAD, inner = cardW - 2 * PAD, col2 = cardX + cardW / 2 + 20;

  const title = wrap(drawableText(t.eventTitle, "tight"), "tight", 64, inner, 3);
  const holder = drawableText(t.holder);
  const place = wrap(drawableText(t.place), "semi", 42, inner, 2).filter(Boolean);
  const price = Number(t.price) > 0 ? money(Number(t.price)) : "";
  const headTop = M;
  const titleTop = headTop + 172;
  const headH = 172 + title.length * 72 + 136;
  const fields: { label: string; value: string; second?: { label: string; value: string } }[] = [];
  if (holder) fields.push({ label: "DÉTENTEUR", value: holder });
  fields.push({ label: "CATÉGORIE", value: drawableText(t.tierName) || "Billet", ...(price ? { second: { label: "PRIX", value: price } } : {}) });

  const modules = t.qr.size;
  const cell = Math.max(4, Math.floor(620 / modules));
  const qrPx = cell * modules;
  const bodyTop = headTop + headH + 56;
  const tearY = bodyTop + fields.length * 112 + (place.length ? 58 + place.length * 52 : 0) + 6;
  const qrTop = tearY + 58;
  const stripY = qrTop + qrPx + 118;
  const cardBottom = stripY + 84;
  const height = cardBottom + 92;

  const cv = new Canvas(WIDTH, height, PAPER);
  cv.round(cardX, headTop, cardW, cardBottom - headTop, 40, WHITE);
  cv.round(cardX, headTop, cardW, headH, 40, BLUE);
  cv.rect(cardX, headTop + 60, cardW, headH - 60, BLUE);

  // Dome pattern: anchored to the bottom of the head, like the PDF ticket, clear of the rounded corners.
  const s = Math.max(cardW / 390, headH / 360);
  for (let i = 0; i < DOME.length; i += 3) {
    const x0 = Math.max(cardX, cardX + DOME[i] * s), y0 = Math.max(headTop, headTop + headH - (360 - DOME[i + 1]) * s);
    const x1 = Math.min(cardX + cardW, cardX + (DOME[i] + DOME[i + 2]) * s), y1 = Math.min(headTop + headH, headTop + headH - (360 - DOME[i + 1] - DOME[i + 2]) * s);
    if (x1 - x0 < 2 || y1 - y0 < 2) continue;
    if (y0 < headTop + 40 && (x0 < cardX + 40 || x1 > cardX + cardW - 40)) continue;
    cv.rect(x0, y0, x1 - x0, y1 - y0, DARK_BLUE);
  }

  const alpha = decodeAlpha();
  for (let y = 0; y < LOGO.height; y++) for (let x = 0; x < LOGO.width; x++) {
    const a = alpha[y * LOGO.width + x];
    if (a) cv.blend(left + x, headTop + 56 + y, WHITE, a / 255);
  }

  const vip = /^vip$/i.test(t.tierName.replace(/[\s.]/g, ""));
  const tag = ellipsize(drawableText(t.tierName).toUpperCase(), "semi", 27, 400);
  if (vip) {
    cv.text("VIP", cardX + cardW - PAD - textWidth("VIP", "tight", 66), headTop + 108, "tight", 66, GOLD);
  } else if (tag) {
    const w = textWidth(tag, "semi", 27, 1.5) + 40;
    const x = cardX + cardW - PAD - w, y = headTop + 56;
    cv.round(x, y, w, 58, 12, HEAD_LABEL);
    cv.round(x + 3, y + 3, w - 6, 52, 10, BLUE);
    cv.text(tag, x + 20, y + 39, "semi", 27, WHITE, 1.5);
  }

  title.forEach((line, i) => cv.text(line, left, titleTop + 48 + i * 72, "tight", 64, WHITE));
  const dateY = headTop + headH - 92;
  cv.text("DATE", left, dateY, "semi", 25, HEAD_LABEL, 1.5);
  cv.text(drawableText(t.dateLabel), left, dateY + 50, "semi", 44, WHITE);
  if (t.timeLabel) {
    cv.text("HEURE", col2, dateY, "semi", 25, HEAD_LABEL, 1.5);
    cv.text(drawableText(t.timeLabel), col2, dateY + 50, "semi", 44, WHITE);
  }
  if (vip) cv.rect(cardX, headTop + headH, cardW, 9, GOLD);

  let y = bodyTop + 18;
  const field = (label: string, value: string, x: number, max: number) => {
    cv.text(label, x, y, "semi", 25, MUTE, 1.5);
    cv.text(ellipsize(value, "semi", 42, max), x, y + 50, "semi", 42, INK);
  };
  for (const f of fields) {
    field(f.label, f.value, left, f.second ? col2 - left - 24 : inner);
    if (f.second) field(f.second.label, f.second.value, col2, cardX + cardW - PAD - col2);
    y += 112;
  }
  if (place.length) {
    cv.text("LIEU", left, y, "semi", 25, MUTE, 1.5);
    place.forEach((line, i) => cv.text(line, left, y + 50 + i * 52, "semi", 42, INK));
  }

  for (let x = left - 10; x < cardX + cardW - PAD + 10; x += 24) cv.rect(x, tearY, 14, 4, LINE);
  cv.round(cardX - 26, tearY - 24, 52, 52, 26, PAPER);
  cv.round(cardX + cardW - 26, tearY - 24, 52, 52, 26, PAPER);

  const qrX = Math.round((WIDTH - qrPx) / 2);
  for (let r = 0; r < modules; r++) for (let c = 0; c < modules; c++) {
    if (t.qr.get(r, c)) cv.rect(qrX + c * cell, qrTop + r * cell, cell, cell, INK);
  }
  const state = t.specimen ? "SPÉCIMEN · NON VALABLE À L'ENTRÉE" : "Billet valide";
  const stateColor: Rgb = t.specimen ? [0xc4, 0x2b, 0x25] : GREEN;
  const stateW = textWidth(state, "semi", 34) + 34;
  const stateX = (WIDTH - stateW) / 2;
  cv.round(stateX, qrTop + qrPx + 45, 20, 20, 10, stateColor);
  cv.text(state, stateX + 34, qrTop + qrPx + 67, "semi", 34, stateColor);

  cv.rect(left, stripY, inner, 3, LINE);
  const code = "Billet " + t.ticketCode + (t.total > 1 ? " · " + t.index + "/" + t.total : "");
  cv.text(code, left, stripY + 52, "mono", 31, INK);
  if (t.orderCode) {
    const cmd = "Cmd " + t.orderCode;
    cv.text(cmd, cardX + cardW - PAD - textWidth(cmd, "mono", 31), stripY + 52, "mono", 31, MUTE);
  }
  const foot = "Présentez ce QR à l'entrée · 1 QR = 1 entrée · tembas.com";
  cv.text(foot, (WIDTH - textWidth(foot, "semi", 28)) / 2, cardBottom + 56, "semi", 28, MUTE);
  return { width: WIDTH, height, data: cv.data };
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i++) crc = CRC[(crc ^ out[i]) & 255] ^ (crc >>> 8);
  view.setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0);
  return out;
}

/** RGB 8-bit PNG. */
export async function encodePng(width: number, height: number, rgb: Uint8Array): Promise<Uint8Array> {
  const stride = width * 3;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) raw.set(rgb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const deflate = new CompressionStream("deflate");
  const writer = deflate.writable.getWriter();
  const written = writer.write(raw).then(() => writer.close());
  const zipped = new Uint8Array(await new Response(deflate.readable).arrayBuffer());
  await written;
  const head = new Uint8Array(13);
  const view = new DataView(head.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  head.set([8, 2, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", zipped), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export async function renderTicketPng(t: TicketImageInput): Promise<Uint8Array> {
  const { width, height, data } = drawTicket(t);
  return await encodePng(width, height, data);
}
