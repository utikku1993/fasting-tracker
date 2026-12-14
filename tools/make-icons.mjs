// Draws the app icons (ultramarine square, coral ring) as PNGs. No dependencies.
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
function png(size, px) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const HERO = hex('#2B2BD9'), CORAL = hex('#FF5A36');

// ringScale: ring radius as a share of the icon size; bg: fill background or transparent; mono: white only (badge)
function draw(size, { ringScale, bg = true, mono = false }) {
  const px = Buffer.alloc(size * size * 4);
  const R = size * ringScale, W = R * 2 / 7.5, SS = 4; // stroke ≈ 1/15 of the diameter, doubled for icon legibility
  const cx = size / 2, cy = size / 2, arcEnd = 0.72 * 2 * Math.PI;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let track = 0, arc = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const dx = x + (sx + 0.5) / SS - cx, dy = y + (sy + 0.5) / SS - cy;
      const d = Math.hypot(dx, dy);
      let ang = Math.atan2(dx, -dy); if (ang < 0) ang += 2 * Math.PI; // 0 at 12 o'clock, clockwise
      const onRing = Math.abs(d - R) <= W / 2;
      // round caps at both arc ends
      const cap = (a) => Math.hypot(dx - R * Math.sin(a), dy + R * Math.cos(a)) <= W / 2;
      if (onRing && ang <= arcEnd) arc++; else if (cap(0) || cap(arcEnd)) arc++; else if (onRing) track++;
    }
    const n = SS * SS, a = arc / n, t = track / n, i = (y * size + x) * 4;
    if (mono) { px[i] = px[i + 1] = px[i + 2] = 255; px[i + 3] = Math.round(255 * Math.min(1, a + t * 0.35)); continue; }
    let c = bg ? HERO : [255, 255, 255];
    c = c.map((v, k) => v + (255 - v) * 0.16 * t);
    c = c.map((v, k) => v + (CORAL[k] - v) * a);
    px[i] = Math.round(c[0]); px[i + 1] = Math.round(c[1]); px[i + 2] = Math.round(c[2]);
    px[i + 3] = bg ? 255 : Math.round(255 * Math.min(1, a + t));
  }
  return png(size, px);
}

const out = new URL('../app/icons/', import.meta.url);
writeFileSync(new URL('icon-192.png', out), draw(192, { ringScale: 0.3 }));
writeFileSync(new URL('icon-512.png', out), draw(512, { ringScale: 0.3 }));
writeFileSync(new URL('icon-maskable-512.png', out), draw(512, { ringScale: 0.24 })); // inside the 80% safe zone
writeFileSync(new URL('badge-96.png', out), draw(96, { ringScale: 0.36, bg: false, mono: true }));
console.log('icons written');
