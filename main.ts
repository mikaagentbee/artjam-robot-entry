// Tiny Robot Coffee Buddy — make.fun art jam entry.
// Pure-Node rasterizer: draws the picture with signed-distance shapes and
// writes the PNG bytes itself (node:zlib only, no dependencies, no images).
// Judge brief (criteria in order): 1) tiny robot + coffee cup = clear main
// subject, 2) real personality (face/pose/body language), 3) clean deliberate
// art, readable silhouette, holds up as a game icon, 4) warm cozy palette,
// 5) fills the square frame as one complete picture.
import { writeFileSync, mkdirSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const W = 1024;
const H = 1024;
const px = new Uint8Array(W * H * 4);

// ---------- pixel helpers ----------
function blend(x: number, y: number, r: number, g: number, b: number, a: number): void {
  if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
  const i = (y * W + x) * 4;
  const ia = 1 - a;
  px[i] = Math.round(px[i] * ia + r * a);
  px[i + 1] = Math.round(px[i + 1] * ia + g * a);
  px[i + 2] = Math.round(px[i + 2] * ia + b * a);
  px[i + 3] = 255;
}
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
// coverage from signed distance: 1px feather
const cov = (d: number) => clamp01(0.5 - d);

type RGB = [number, number, number];

function sdCircle(x: number, y: number, cx: number, cy: number, r: number): number {
  return Math.hypot(x - cx, y - cy) - r;
}
function sdRoundRect(x: number, y: number, x0: number, y0: number, x1: number, y1: number, r: number): number {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const hx = (x1 - x0) / 2 - r, hy = (y1 - y0) / 2 - r;
  const qx = Math.abs(x - cx) - hx, qy = Math.abs(y - cy) - hy;
  const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}
function sdEllipse(x: number, y: number, cx: number, cy: number, rx: number, ry: number): number {
  // approximate SDF (good enough for soft shapes)
  const dx = (x - cx) / rx, dy = (y - cy) / ry;
  const d = Math.hypot(dx, dy) - 1;
  return d * Math.min(rx, ry);
}
function sdCapsule(x: number, y: number, x1: number, y1: number, x2: number, y2: number, r: number): number {
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((x - x1) * dx + (y - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy)) - r;
}

function fillSDF(x0: number, y0: number, x1: number, y1: number, c: RGB, dist: (x: number, y: number) => number, alpha = 1): void {
  const xa = Math.max(0, Math.floor(x0)), xb = Math.min(W - 1, Math.ceil(x1));
  const ya = Math.max(0, Math.floor(y0)), yb = Math.min(H - 1, Math.ceil(y1));
  for (let y = ya; y <= yb; y++) {
    for (let x = xa; x <= xb; x++) {
      const a = cov(dist(x + 0.5, y + 0.5)) * alpha;
      if (a > 0) blend(x, y, c[0], c[1], c[2], a);
    }
  }
}
function circle(cx: number, cy: number, r: number, c: RGB, alpha = 1): void {
  fillSDF(cx - r - 2, cy - r - 2, cx + r + 2, cy + r + 2, c, (x, y) => sdCircle(x, y, cx, cy, r), alpha);
}
function ellipse(cx: number, cy: number, rx: number, ry: number, c: RGB, alpha = 1): void {
  fillSDF(cx - rx - 2, cy - ry - 2, cx + rx + 2, cy + ry + 2, c, (x, y) => sdEllipse(x, y, cx, cy, rx, ry), alpha);
}
function roundRect(x0: number, y0: number, x1: number, y1: number, r: number, c: RGB, alpha = 1): void {
  fillSDF(x0 - 2, y0 - 2, x1 + 2, y1 + 2, c, (x, y) => sdRoundRect(x, y, x0, y0, x1, y1, r), alpha);
}
function capsule(x1: number, y1: number, x2: number, y2: number, r: number, c: RGB, alpha = 1): void {
  const m = r + 2;
  fillSDF(Math.min(x1, x2) - m, Math.min(y1, y2) - m, Math.max(x1, x2) + m, Math.max(y1, y2) + m, c,
    (x, y) => sdCapsule(x, y, x1, y1, x2, y2, r), alpha);
}
// stroked arc: stamp circles along the arc
function arcStroke(cx: number, cy: number, r: number, a0: number, a1: number, w: number, c: RGB, alpha = 1): void {
  const steps = Math.max(8, Math.floor((a1 - a0) * r / 4));
  for (let i = 0; i <= steps; i++) {
    const a = a0 + ((a1 - a0) * i) / steps;
    circle(cx + Math.cos(a) * r, cy + Math.sin(a) * r, w / 2, c, alpha);
  }
}
// polygon with 3x3 supersampling for AA
function polygon(pts: [number, number][], c: RGB, alpha = 1): void {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const inside = (x: number, y: number) => {
    let ok = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ok = !ok;
    }
    return ok;
  };
  for (let y = Math.floor(y0); y <= Math.ceil(y1); y++) {
    for (let x = Math.floor(x0); x <= Math.ceil(x1); x++) {
      let hits = 0;
      for (let sy = 0; sy < 3; sy++) for (let sx = 0; sx < 3; sx++) {
        if (inside(x + (sx + 0.5) / 3, y + (sy + 0.5) / 3)) hits++;
      }
      const a = (hits / 9) * alpha;
      if (a > 0) blend(x, y, c[0], c[1], c[2], a);
    }
  }
}
function heart(cx: number, cy: number, s: number, c: RGB, alpha = 1): void {
  circle(cx - s * 0.38, cy - s * 0.18, s * 0.42, c, alpha);
  circle(cx + s * 0.38, cy - s * 0.18, s * 0.42, c, alpha);
  polygon([[cx - s * 0.72, cy - s * 0.05], [cx + s * 0.72, cy - s * 0.05], [cx, cy + s * 0.85]], c, alpha);
}
function star(cx: number, cy: number, r: number, c: RGB, alpha = 1): void {
  const pts: [number, number][] = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 === 0 ? r : r * 0.45;
    pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
  }
  polygon(pts, c, alpha);
}
// wavy steam: sine path stroked with capsules
function steam(x0: number, y0: number, len: number, amp: number, c: RGB, alpha: number): void {
  const steps = 24;
  let px0 = x0, py0 = y0;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const x = x0 + Math.sin(t * Math.PI * 2.2) * amp * t;
    const y = y0 - len * t;
    capsule(px0, py0, x, y, 7 * (1 - t * 0.45), c, alpha * (1 - t * 0.55));
    px0 = x; py0 = y;
  }
}

// ---------- palette (warm, cozy) ----------
const CREAM: RGB = [255, 246, 227];
const CREAM_DARK: RGB = [246, 206, 154];
const PEACH: RGB = [247, 192, 120];
const PEACH_DEEP: RGB = [238, 164, 92];
const TEAL: RGB = [79, 168, 160];
const TEAL_DARK: RGB = [47, 107, 102];
const TEAL_DEEP: RGB = [38, 88, 84];
const CORAL: RGB = [228, 87, 46];
const CORAL_DARK: RGB = [198, 66, 32];
const TERRA: RGB = [217, 108, 74];
const TERRA_DARK: RGB = [178, 82, 52];
const COFFEE: RGB = [91, 58, 41];
const COFFEE_LIGHT: RGB = [122, 82, 52];
const INK: RGB = [43, 43, 51];
const BLUSH: RGB = [244, 167, 160];
const WHITE: RGB = [255, 255, 255];
const GOLD: RGB = [245, 183, 49];

// ---------- 1. background: warm gradient + glow ----------
for (let y = 0; y < H; y++) {
  const t = y / (H - 1);
  const r = 255 + (246 - 255) * t;
  const g = 243 + (206 - 243) * t;
  const b = 223 + (154 - 223) * t;
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255;
  }
}
// soft sun glow behind the robot
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const d = Math.hypot(x - 512, y - 500) / 560;
    if (d < 1) {
      const a = (1 - d) * 0.35;
      blend(x, y, 255, 214, 140, a);
    }
  }
}
// big warm backdrop disc — frames the subject, fills the square
circle(512, 520, 402, PEACH, 0.55);
circle(512, 520, 402, PEACH_DEEP, 0.0); // (kept: disc above is the frame)
// thin ring around the disc
arcStroke(512, 520, 402, 0, Math.PI * 2, 6, [255, 250, 235], 0.8);

// ---------- 2. ground shadow ----------
ellipse(512, 886, 305, 44, [120, 70, 35], 0.22);
ellipse(512, 884, 250, 34, [120, 70, 35], 0.18);

// ---------- 3. floating bits (sparse, never crowded) ----------
heart(238, 292, 34, CORAL, 0.9);
star(796, 262, 30, GOLD, 0.95);
heart(800, 640, 26, CORAL, 0.75);
star(216, 636, 24, GOLD, 0.9);
// coffee beans
ellipse(196, 470, 26, 34, COFFEE, 0.9);
capsule(196, 444, 196, 496, 4, CREAM, 0.9);
ellipse(828, 470, 26, 34, COFFEE, 0.9);
capsule(828, 444, 828, 496, 4, CREAM, 0.9);

// ---------- 4. robot: feet ----------
roundRect(378, 796, 472, 856, 26, TEAL_DARK);
roundRect(552, 796, 646, 856, 26, TEAL_DARK);

// ---------- 5. robot: body ----------
roundRect(372, 556, 652, 812, 64, TEAL);
// belly panel
roundRect(420, 612, 604, 776, 40, CREAM);
// belly buttons
circle(512, 652, 13, GOLD);
circle(512, 706, 13, GOLD);
circle(512, 652, 5, [255, 255, 255], 0.7);
circle(512, 706, 5, [255, 255, 255], 0.7);

// ---------- 6. robot: head ----------
roundRect(352, 296, 672, 560, 72, TEAL);
// head top highlight
roundRect(372, 312, 652, 348, 30, [140, 205, 198], 0.6);
// ears / side bolts
circle(338, 428, 34, TEAL_DARK);
circle(338, 428, 18, GOLD);
circle(686, 428, 34, TEAL_DARK);
circle(686, 428, 18, GOLD);
// antenna
capsule(512, 296, 512, 224, 9, TEAL_DARK);
heart(512, 192, 40, CORAL);
// face: big happy eyes
circle(448, 432, 42, INK);
circle(576, 432, 42, INK);
circle(462, 418, 14, WHITE);
circle(590, 418, 14, WHITE);
circle(436, 444, 6, WHITE, 0.85);
circle(564, 444, 6, WHITE, 0.85);
// blush
ellipse(398, 500, 34, 20, BLUSH, 0.95);
ellipse(626, 500, 34, 20, BLUSH, 0.95);
// smile
arcStroke(512, 452, 56, Math.PI * 0.15, Math.PI * 0.85, 13, INK);

// ---------- 7. scarf (over the neck joint, after head) ----------
roundRect(360, 540, 664, 602, 28, CORAL);
roundRect(360, 540, 664, 566, 28, [240, 110, 70], 0.55); // top highlight
polygon([[646, 596], [682, 596], [690, 688], [658, 688]], CORAL_DARK); // tail, hangs clear of the cup
circle(664, 596, 18, CORAL_DARK);

// ---------- 8. arms reaching to the cup ----------
capsule(392, 648, 448, 706, 26, TEAL);
capsule(632, 648, 576, 706, 26, TEAL);

// ---------- 9. the coffee cup (hero prop, front and centre) ----------
roundRect(408, 664, 616, 836, 26, TERRA);
// cup rim + coffee surface
ellipse(512, 668, 104, 26, TERRA_DARK);
ellipse(512, 668, 92, 20, COFFEE);
heart(512, 668, 22, [214, 164, 120], 0.95); // latte heart
// cream band across the cup
roundRect(408, 736, 616, 770, 10, CREAM);
// little heart on the band
heart(512, 753, 20, CORAL);
// handle (right side)
arcStroke(628, 750, 40, -Math.PI * 0.55, Math.PI * 0.55, 18, TERRA_DARK);
// cup highlight
roundRect(424, 686, 442, 822, 9, [255, 255, 255], 0.35);

// ---------- 10. mittens gripping the cup front ----------
circle(438, 720, 28, TEAL);
circle(586, 720, 28, TEAL);

// ---------- 11. steam curls above the cup (short, stays below the chin) ----------
steam(478, 646, 62, 12, WHITE, 0.8);
steam(540, 646, 72, 14, WHITE, 0.8);

// ---------- PNG encode ----------
function crc32(buf: Buffer): number {
  let table = (crc32 as any)._t as Int32Array | undefined;
  if (!table) {
    table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
    (crc32 as any)._t = table;
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}

const raw = Buffer.alloc(H * (1 + W * 4));
for (let y = 0; y < H; y++) {
  raw[y * (1 + W * 4)] = 0; // filter: none
  raw.set(px.subarray(y * W * 4, (y + 1) * W * 4), y * (1 + W * 4) + 1);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

const outDir = process.env.MAKEFUN_OUTPUT_DIR || join(dirname(fileURLToPath(import.meta.url)), "output");
mkdirSync(outDir, { recursive: true });
const outPath = join(outDir, "entry.png");
writeFileSync(outPath, png);
console.log(`wrote ${outPath} ${W}x${H} ${png.length} bytes`);
