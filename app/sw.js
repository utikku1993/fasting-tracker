// Offline cache + notification actions. The app makes no network requests after install;
// the only traffic is the browser's own periodic check of this file for app updates.
import { endActiveFast, startFast, kvGet } from './js/db.js';
import { normalizeSettings, fmtDur, fastDuration } from './js/logic.js';

const VERSION = 'ft-v1';
const FILES = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest',
  'js/app.js', 'js/logic.js', 'js/db.js', 'fonts/Outfit.ttf',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/badge-96.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)));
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
