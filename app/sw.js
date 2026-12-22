// Offline cache + notification actions. The app makes no network requests after install;
// the only traffic is the browser's own periodic check of this file for app updates.
import { endActiveFast, startFast, kvGet } from './js/db.js';
import { normalizeSettings, fmtDur, fastDuration } from './js/logic.js';

const VERSION = 'ft-v7'; // keep in step with APP_VERSION in js/logic.js (npm run check enforces it)
const FILES = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest',
  'js/app.js', 'js/logic.js', 'js/db.js', 'js/run.js', 'fonts/Outfit.ttf',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/badge-96.png',
];

self.addEventListener('install', (e) => {
  // cache: 'reload' skips the browser's HTTP cache, so a new version never stores old files.
  // skipWaiting lets the new version take over at once instead of waiting for every window to close.
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    await c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === 'navigate') return (await cache.match('index.html')) || fetch(req);
    return fetch(req);
  })());
});

async function tellClients(msg) {
  for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) c.postMessage(msg);
}

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const quiet = { icon: 'icons/icon-192.png', badge: 'icons/badge-96.png', silent: true, data: { tab: 'today' } };
    if (e.action === 'end-fast') {
      const f = await endActiveFast(Date.now());
      if (f) await self.registration.showNotification('Fasting tracker', { ...quiet, tag: 'fast-complete', body: `Saved a ${fmtDur(fastDuration(f))} fast.` });
      return tellClients({ type: 'data-changed' });
    }
    if (e.action === 'start-fast') {
      if (!(await kvGet('activeFast'))) {
        const s = normalizeSettings(await kvGet('settings'));
        await startFast(Date.now(), s.fastHours);
        await self.registration.showNotification('Fasting tracker', { ...quiet, tag: 'fasting-schedule', body: `${s.fastHours}h fast started.` });
      }
      return tellClients({ type: 'data-changed' });
    }
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      w.postMessage({ type: 'go', tab: 'today' });
      if ('focus' in w) return w.focus();
    }
    return self.clients.openWindow('./#today');
  })());
});
