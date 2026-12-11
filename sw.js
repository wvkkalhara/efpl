/* =====================================================================
   sw.js — service worker.
   Cache-first for the shell so the app opens with no signal at all;
   network-first for Firebase (which the sync engine calls directly).

   Opening the app must never end on the browser's "This site can't be
   reached" page, so:
     - each file is cached on its own (one failure does not empty the cache);
     - a redirected answer is re-wrapped before it is stored, because the
       browser refuses a redirected answer for a page;
     - only good answers are cached (never a "not found");
     - any address inside the app opens the app, and if there is truly
       nothing to show, a page with a "Try again" link appears.
   ===================================================================== */
const VERSION = 'efpl-biomass-v1.13.3';
const SHELL = [
  './', './index.html', './manifest.webmanifest',
  './css/app.css',
  './js/config.js', './js/store.js', './js/domain.js', './js/firebase.js',
  './js/auth.js', './js/sync.js', './js/ui.js', './js/seed.js', './js/app.js',
  './js/views-core.js', './js/views-stock.js', './js/views-money.js', './js/farmers.js', './js/calculator.js', './js/corrections.js', './js/tutorial.js', './js/help.js', './js/boot.js',
  './assets/enerfab-logo.png',
];

/** The same answer without the "I was redirected" mark. */
async function plain(res) {
  if (!res.redirected) return res;
  return new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: res.headers });
}

async function keep(request, res) {
  if (!res || !res.ok) return;
  const cache = await caches.open(VERSION);
  await cache.put(request, await plain(res));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all(SHELL.map((url) => fetch(url, { cache: 'reload' }).then((res) => keep(url, res)).catch(() => undefined)))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) => cache.match('./index.html'))
      // keep the old copy if the new one did not arrive (signal lost during the update)
      .then((ready) => ready && caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))))
      .then(() => self.clients.claim()),
  );
});

const NOTHING = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
  + '<title>EnerFab Biomass Storage</title><body style="font-family:system-ui,sans-serif;text-align:center;padding:48px 16px">'
  + '<h1>No connection yet</h1><p>This device needs the internet once to fetch the app. Your saved records are safe.</p>'
  + '<p><a href="./">Try again</a></p>';

async function openPage(request, url) {
  const scope = new URL(self.registration.scope);
  const path = url.pathname.slice(scope.pathname.length);
  if (path !== '' && path !== 'index.html') {
    // a real file opened directly is served; any other address goes to the app
    try {
      const res = await fetch(request);
      if (res.ok || res.type === 'opaqueredirect') return res;
    } catch (e) { /* offline */ }
    return Response.redirect(scope.href, 302);
  }
  const hit = (await caches.match('./index.html')) || (await caches.match('./'));
  if (hit) return plain(hit);
  try {
    const res = await fetch(request);
    await keep('./index.html', res.clone()).catch(() => undefined);
    return res;
  } catch (e) {
    return new Response(NOTHING, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
}

async function openFile(request) {
  const hit = await caches.match(request);
  if (hit) return hit;
  const res = await fetch(request);        // offline and not cached: a normal failed request
  keep(request, res.clone()).catch(() => undefined);
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Only the app's own files: Firebase and Google traffic goes straight out.
  if (url.origin !== location.origin || url.pathname.startsWith('/__/')) return;

  event.respondWith(req.mode === 'navigate' ? openPage(req, url) : openFile(req));
});
