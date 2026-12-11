// The web viewer's service worker: the page opens with no network — 手動紀錄 needs
// none, and a roaster isn't always where the phone has signal. See README (網頁版 →
// 離線).
//
// One cache per build (torra-sw-<build>-<engine>), filled when this worker installs
// with what the last build's had (this browser's renderer, its fonts, the app's
// assets — at this build's addresses), so it's whole before the last one is deleted:
// a page opened with no network is always one build, all of it. The page itself is
// asked of the network first (a newer build, or Google's sign-in coming back), and
// from here only when there's none; build.json (web_update.dart: is there a newer
// build?) never is. Nothing to do with Google's APIs goes through here.
//
// Only caches named torra-sw-… are this worker's: 'torra-viewer' is WebStore's, with
// the roasts not uploaded yet in it, and is never touched.
//
// deploy_viewer.sh fills in the two ids below; flutter_bootstrap.js registers this
// only on a deployed page (one whose scripts are asked for at ?v=<build>).

const BUILD = '20261211115625';
const ENGINE = 'cf636b1dfb81';

const PREFIX = 'torra-sw-';
const CACHE = `${PREFIX}${BUILD}-${ENGINE}`;
const SCOPE = self.registration.scope; // the page's folder, with its slash
const PAGE = SCOPE;
const FONTS = 'https://fonts.gstatic.com/'; // the Chinese text's, fetched as needed: each address is for good

/// No answer for the page in this long: the one kept here (a phone with one bar).
const PAGE_WAIT_MS = 4000;

/// Files kept here: the page's own (not build.json, nor this) and the fonts.
function keeps(url) {
  if (url.href.startsWith(FONTS)) return true;
  if (!url.href.startsWith(SCOPE)) return false;
  const name = url.pathname.slice(new URL(SCOPE).pathname.length);
  return name !== 'build.json' && name !== 'sw.js' && !name.startsWith('viewer-store/');
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const wanted = new Set([PAGE, `${SCOPE}flutter_bootstrap.js?v=${BUILD}`, `${SCOPE}main.dart.js?v=${BUILD}`]);
      const last = await lastCache();
      let old = null;
      if (last) {
        const [lastBuild, lastEngine] = last.name.slice(PREFIX.length).split('-');
        old = await caches.open(last.name);
        for (const request of await old.keys()) {
          const url = new URL(request.url);
          if (!keeps(url)) continue;
          // The fonts, and the renderer if this build's is the same: as they were.
          const engines = url.pathname.startsWith(`${new URL(SCOPE).pathname}canvaskit/`);
          if (url.href.startsWith(FONTS) || (engines && lastEngine === ENGINE)) {
            const response = await old.match(request);
            if (response) await cache.put(request, response);
            continue;
          }
          if (url.searchParams.get('v') === lastBuild) url.searchParams.set('v', BUILD);
          wanted.add(url.href);
        }
      }
      await Promise.all(
        [...wanted].map(async (url) => {
          // This build's file at its own address, which the page (already this build,
          // the last worker still in charge) had the last worker keep: as it is.
          if (old && new URL(url).searchParams.get('v') === BUILD) {
            const response = await old.match(url);
            if (response) return cache.put(url, response);
          }
          // Past the browser's own cache (GitHub Pages lets it keep a file 10 minutes).
          const response = await fetch(url, { cache: 'reload' });
          if (url === PAGE) {
            const text = await response.clone().text();
            // Published again since this worker was: the next one will do.
            if (!response.ok || !text.includes(`flutter_bootstrap.js?v=${BUILD}`)) {
              throw new Error(`the page isn't build ${BUILD}`);
            }
          }
          if (response.ok) await cache.put(url, response); // not in this build: left out
        }),
      );
      // Not when the page next opens: now (the page loads again for a new build anyway,
      // web_update.dart, and nothing it has running asks for a file that's changed).
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

/// The newest of the other builds' caches, if any.
async function lastCache() {
  const names = (await caches.keys()).filter((name) => name.startsWith(PREFIX) && name !== CACHE).sort();
  return names.length ? { name: names[names.length - 1] } : null;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (request.mode === 'navigate') {
    // The page, at whatever ?v= and #…; about.html and privacy.html as they come.
    const folder = new URL(SCOPE).pathname;
    if (url.origin === location.origin && (url.pathname === folder || url.pathname === `${folder}index.html`)) {
      event.respondWith(page(request));
    }
    return;
  }
  if (keeps(url)) event.respondWith(kept(request));
});

async function page(request) {
  const network = fetch(request);
  try {
    return await Promise.race([
      network,
      new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), PAGE_WAIT_MS)),
    ]);
  } catch (e) {
    const cached = await caches.match(PAGE, { cacheName: CACHE });
    if (cached) return cached;
    return network; // nothing kept: whatever the network makes of it
  }
}

async function kept(request) {
  const cache = await caches.open(CACHE);
  // ignoreVary: kept by address (the fonts answer with Vary: Origin).
  const cached = await cache.match(request, { ignoreVary: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && (response.type === 'basic' || response.type === 'cors')) {
    await cache.put(request, response.clone());
  }
  return response;
}

// What the page fetched before this worker was there to see it (the first visit:
// Flutter's renderer, the first fonts), from flutter_bootstrap.js — kept too. From the
// browser's own cache, mostly: just fetched.
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'loaded' || !Array.isArray(event.data.urls)) return;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      for (const href of event.data.urls) {
        let url;
        try {
          url = new URL(href);
        } catch (e) {
          continue;
        }
        if (url.searchParams.has('t') || !keeps(url)) continue;
        if (await cache.match(url.href, { ignoreVary: true })) continue;
        try {
          const response = await fetch(url.href);
          if (response.ok) await cache.put(url.href, response);
        } catch (e) {
          // Offline already: next time.
        }
      }
    })(),
  );
});
