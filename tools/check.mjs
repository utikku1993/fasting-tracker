// Build checks: size budget, no network endpoints in app code, CSP present, every SW-cached file exists.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = new URL('../app/', import.meta.url).pathname;
const files = [];
const walk = (d) => readdirSync(d).forEach((f) => { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : files.push(p); });
walk(root);

let fail = false;
const bad = (m) => { console.error('FAIL', m); fail = true; };

const total = files.reduce((t, f) => t + statSync(f).size, 0);
console.log(`app size: ${(total / 1024).toFixed(1)} KB across ${files.length} files`);
if (total > 8 * 1024 * 1024) bad('app is over 8 MB');

// Code must not reference any remote URL or network API.
const allowedUrl = /^https?:\/\/(www\.w3\.org\/|scripts\.sil\.org|openfontlicense\.org)/;
for (const f of files.filter((f) => /\.(js|html|css|webmanifest)$/.test(f))) {
  const src = readFileSync(f, 'utf8');
  for (const m of src.matchAll(/https?:\/\/[^\s"'`)]+/g)) if (!allowedUrl.test(m[0])) bad(`${relative(root, f)} references ${m[0]}`);
  for (const api of ['XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon', 'RTCPeerConnection'])
    if (src.includes(api)) bad(`${relative(root, f)} uses ${api}`);
  if (!f.endsWith('sw.js') && /\bfetch\(/.test(src)) bad(`${relative(root, f)} calls fetch()`);
}

const html = readFileSync(join(root, 'index.html'), 'utf8');
if (!/connect-src 'none'/.test(html)) bad("index.html CSP must have connect-src 'none'");
if (/\sstyle="/.test(html + readFileSync(join(root, 'js/app.js'), 'utf8'))) bad('inline style attribute found (blocked by CSP)');

const sw = readFileSync(join(root, 'sw.js'), 'utf8');
const list = sw.match(/const FILES = \[([\s\S]*?)\]/)[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1));
for (const f of list) if (f !== './' && !existsSync(join(root, f))) bad(`sw.js caches missing file ${f}`);
for (const f of files) {
  const r = relative(root, f);
  if (r !== 'sw.js' && !/OFL\.txt$/.test(r) && !list.includes(r)) bad(`${r} is not in the service worker cache list`);
}

const appVer = readFileSync(join(root, 'js/logic.js'), 'utf8').match(/APP_VERSION = (\d+)/)?.[1];
const swVer = sw.match(/const VERSION = 'ft-v(\d+)'/)?.[1];
if (!appVer || appVer !== swVer) bad(`APP_VERSION (${appVer}) and sw.js VERSION (ft-v${swVer}) must match`);

if (fail) process.exit(1);
console.log('checks passed');
