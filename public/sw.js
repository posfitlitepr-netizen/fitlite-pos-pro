const CACHE_NAME = 'fitlite-pos-pwa-v116';
const PRECACHE_ASSETS = [
  '/',
  '/js/boot.js',
  '/js/app-main.js?v=115',
  '/js/anwar-google.js?v=116',
  '/js/app-ext1.js',
  '/js/app-ext2.js',
  '/js/app-ext3.js',
  '/js/staff-app.js',
  '/jsqr.min.js',
  '/js/csp-actions.js',
  '/vendor/tailwindcss.js',
  '/vendor/lucide.min.js',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-192.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
  '/favicon-16x16.png',
  '/favicon-32x32.png',
  '/favicon.ico'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_ASSETS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  // Never intercept or cache live API, Socket.IO, or Android APK shell requests
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/') || url.searchParams.get('app') === 'android') return;

  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(e.request, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});
