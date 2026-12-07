// Generates the app icons — no dependencies.
// Design: Windows 11–style rounded square with a blue gradient, soft top highlight and drop shadow,
// a bold white check, and (at 48px and up) a timer ring with an orange dot that echoes the timer pill.
// Small sizes (≤ 32px) drop the ring so the check stays crisp in the taskbar and tray.
//
// Run: node scripts/make-icons.js
// Writes: assets/icon.ico (16–256, PNG-compressed), assets/icon.png (256),
//         assets/tray.png (16), assets/tray@2x.png (32)
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

// ---------- Colors ----------
const GRAD_A = [0x6f, 0x8f, 0xff]; // top-left
const GRAD_B = [0x38, 0x4b, 0xdb]; // bottom-right
const WHITE = [255, 255, 255];
const ORANGE = [0xff, 0x8a, 0x1f];

// ---------- Geometry helpers (unit square 0..1) ----------
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

// Signed distance to a rounded rectangle centered at (cx, cy)
function sdRoundRect(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - hw + r;
  const qy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
// Distance to an arc of a circle (center c, radius R) from angle a0 sweeping clockwise by `sweep` (radians, 0 = up)
function arcDist(x, y, cx, cy, R, a0, sweep) {
  let ang = Math.atan2(x - cx, -(y - cy)); // 0 at top, clockwise positive
  if (ang < 0) ang += Math.PI * 2;
  let rel = ang - a0;
  if (rel < 0) rel += Math.PI * 2;
  if (rel <= sweep) return Math.abs(Math.hypot(x - cx, y - cy) - R);
  // Outside the sweep → distance to the nearer end cap
  const end = (a) => [cx + R * Math.sin(a), cy - R * Math.cos(a)];
  const [sx, sy] = end(a0);
  const [ex, ey] = end(a0 + sweep);
  return Math.min(Math.hypot(x - sx, y - sy), Math.hypot(x - ex, y - ey));
}

// "Over" compositing of a color with alpha onto an RGBA accumulator
function over(dst, rgb, a) {
  if (a <= 0) return;
  const outA = a + dst[3] * (1 - a);
  for (let i = 0; i < 3; i++) dst[i] = (rgb[i] * a + dst[i] * dst[3] * (1 - a)) / (outA || 1);
  dst[3] = outA;
}

// ---------- The design ----------
function shade(x, y, size) {
  const detailed = size >= 48;
  const px = 1 / size; // one pixel in unit space (used for soft edges)
  const out = [0, 0, 0, 0];

  // Tile: leaves a margin for the shadow on larger sizes; fills more of the canvas when tiny
  const m = detailed ? 0.07 : 0.03;
  const hw = 0.5 - m, r = detailed ? 0.22 : 0.24;

  // Drop shadow (large sizes only)
  if (detailed) {
    const ds = sdRoundRect(x, y, 0.5, 0.5 + 0.025, hw, hw, r);
    over(out, [10, 20, 60], 0.28 * clamp(1 - (ds + 0.005) / 0.05) ** 2);
  }

  // Tile with diagonal gradient
  const d = sdRoundRect(x, y, 0.5, 0.5, hw, hw, r);
  const tileA = clamp(0.5 - d / px);
  if (tileA <= 0) return out;
  const t = clamp((x + y - 2 * m) / (2 - 4 * m));
  let base = mix(GRAD_A, GRAD_B, t);
  // Soft glossy highlight on the upper half
  const hl = clamp(1 - (y - m) / 0.45) * 0.14;
  base = mix(base, WHITE, hl);
  over(out, base, tileA);

  // Inner 1px light edge at the top for a crisp, modern look
  if (detailed) {
    const edge = clamp(1 - Math.abs(d + px * 0.8) / px) * clamp(1 - (y - m) / 0.5) * 0.35;
    over(out, WHITE, edge * tileA);
  }

  if (detailed) {
    // Timer ring: faint full track + bright 270° progress arc + orange dot at its end
    const cx = 0.5, cy = 0.5, R = 0.285, th = 0.042;
    const track = clamp(0.5 - (Math.abs(Math.hypot(x - cx, y - cy) - R) - th / 2) / px);
    over(out, WHITE, 0.22 * track);
    const a0 = 0, sweep = Math.PI * 1.5;
    const arc = clamp(0.5 - (arcDist(x, y, cx, cy, R, a0, sweep) - th / 2) / px);
    over(out, WHITE, arc);
    const dotX = cx + R * Math.sin(a0 + sweep), dotY = cy - R * Math.cos(a0 + sweep);
    const dotR = 0.052;
    const ring = clamp(0.5 - (Math.hypot(x - dotX, y - dotY) - (dotR + 0.018)) / px); // tile-colored halo
    over(out, mix(GRAD_A, GRAD_B, 0.35), ring);
    const dot = clamp(0.5 - (Math.hypot(x - dotX, y - dotY) - dotR) / px);
    over(out, ORANGE, dot);

    // Check inside the ring
    const cw = 0.058;
    const cd = Math.min(segDist(x, y, 0.385, 0.515, 0.465, 0.595), segDist(x, y, 0.465, 0.595, 0.625, 0.425));
    over(out, WHITE, clamp(0.5 - (cd - cw / 2) / px));
  } else {
    // Small sizes: one bold check, nothing else
    const cw = size <= 16 ? 0.15 : 0.12;
    const cd = Math.min(segDist(x, y, 0.27, 0.52, 0.43, 0.68), segDist(x, y, 0.43, 0.68, 0.75, 0.34));
    over(out, WHITE, clamp(0.5 - (cd - cw / 2) / px));
  }
  return out;
}

function render(size) {
  const ss = 4; // 4×4 supersampling
  const rgba = Buffer.alloc(size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sj = 0; sj < ss; sj++) {
        for (let si = 0; si < ss; si++) {
          const c = shade((i + (si + 0.5) / ss) / size, (j + (sj + 0.5) / ss) / size, size);
          r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
        }
      }
      const o = (j * size + i) * 4;
      if (a > 0) {
        rgba[o] = Math.round(r / a);
        rgba[o + 1] = Math.round(g / a);
        rgba[o + 2] = Math.round(b / a);
      }
      rgba[o + 3] = Math.round((a / (ss * ss)) * 255);
    }
  }
  return encodePNG(size, size, rgba);
}

// ---------- PNG encoder (RGBA 8-bit) ----------
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePNG(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------- ICO writer (PNG-compressed entries, Windows Vista+) ----------
function encodeICO(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;
  entries.forEach(({ size, png }, i) => {
    const o = i * 16;
    dir[o] = size >= 256 ? 0 : size; // 0 means 256
    dir[o + 1] = size >= 256 ? 0 : size;
    dir[o + 2] = 0; // palette
    dir[o + 3] = 0; // reserved
    dir.writeUInt16LE(1, o + 4); // color planes
    dir.writeUInt16LE(32, o + 6); // bits per pixel
    dir.writeUInt32LE(png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += png.length;
  });
  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

// ---------- Output ----------
const outDir = path.join(__dirname, "..", "assets");
fs.mkdirSync(outDir, { recursive: true });

const SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
const pngs = Object.fromEntries(SIZES.map((s) => [s, render(s)]));

fs.writeFileSync(path.join(outDir, "icon.ico"), encodeICO(SIZES.map((size) => ({ size, png: pngs[size] }))));
fs.writeFileSync(path.join(outDir, "icon.png"), pngs[256]);
fs.writeFileSync(path.join(outDir, "tray.png"), pngs[16]);
fs.writeFileSync(path.join(outDir, "tray@2x.png"), pngs[32]);
console.log(`Wrote assets/icon.ico (${SIZES.join(", ")}), icon.png, tray.png, tray@2x.png`);

// Optional: --preview <file> writes every size side by side on light and dark backgrounds
const pi = process.argv.indexOf("--preview");
if (pi > 0 && process.argv[pi + 1]) {
  const sizes = [256, 128, 64, 48, 32, 24, 16];
  const W = sizes.reduce((a, s) => a + s + 24, 24);
  const H = (256 + 48) * 2;
  const canvas = Buffer.alloc(W * H * 4);
  const bgs = [[243, 243, 243], [32, 32, 32]];
  bgs.forEach((bg, row) => {
    for (let y = row * (H / 2); y < (row + 1) * (H / 2); y++) for (let x = 0; x < W; x++) canvas.set([...bg, 255], (y * W + x) * 4);
  });
  // Recompute pixels per size and composite them onto both backgrounds
  let xOff = 24;
  for (const s of sizes) {
    const ss = 4;
    for (let j = 0; j < s; j++) {
      for (let i = 0; i < s; i++) {
        let r = 0, g = 0, b = 0, a = 0;
        for (let sj = 0; sj < ss; sj++) for (let si = 0; si < ss; si++) {
          const c = shade((i + (si + 0.5) / ss) / s, (j + (sj + 0.5) / ss) / s, s);
          r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
        }
        const alpha = a / (ss * ss);
        const col = a > 0 ? [r / a, g / a, b / a] : [0, 0, 0];
        for (let row = 0; row < 2; row++) {
          const y = row * (H / 2) + 24 + (256 - s) / 2 + j;
          const o = (y * W + xOff + i) * 4;
          for (let k = 0; k < 3; k++) canvas[o + k] = Math.round(col[k] * alpha + canvas[o + k] * (1 - alpha));
        }
      }
    }
    xOff += s + 24;
  }
  fs.writeFileSync(process.argv[pi + 1], encodePNG(W, H, canvas));
  console.log("Preview →", process.argv[pi + 1]);
}
