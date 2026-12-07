// Service worker de TTR Bar Club.
// La app depende de Firebase en tiempo real, así que NO cachea datos ni pantallas:
//  - Navegación: red primero (siempre la versión más nueva); sin conexión muestra /offline.html
//  - Íconos / manifest: caché con actualización en segundo plano
//  - Todo lo de otros orígenes (Firebase, CDN) lo maneja el navegador, sin intervenir.
// Subir CACHE_VERSION fuerza a todos los dispositivos a renovar la caché.
const CACHE_VERSION = 'v1';
const CACHE = 'ttr-' + CACHE_VERSION;
const PRECACHE = ['/offline.html', '/manifest.json', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/apple-touch-icon.png'];

self.addEventListener('install', e => {
  // Tolerante: si un archivo falla (ej. vista previa de Vercel protegida) igual se instala
  e.waitUntil(
    caches.open(CACHE)
      .then(c => Promise.all(PRECACHE.map(u => c.add(u).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('ttr-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/sw.js') return;

  // Páginas (/, /mesa/ID, /mozas, /cocina, /menu): red primero, aviso si no hay conexión
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('/offline.html')));
    return;
  }

  // Íconos y manifest: devolver caché y refrescar en segundo plano
  if (PRECACHE.includes(url.pathname)) {
    e.respondWith(
      caches.match(req).then(hit => {
        const net = fetch(req).then(res => {
          if (res.ok) caches.open(CACHE).then(c => c.put(req, res.clone()));
          return res;
        }).catch(() => hit);
        return hit || net;
      })
    );
  }
});
