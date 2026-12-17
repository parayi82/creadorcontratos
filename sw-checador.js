// sw-checador.js — Service worker del Checador Digital
// Cachea el shell para instalabilidad PWA y para que el kiosco arranque sin
// internet. Sin conexión, las checadas se guardan en el dispositivo y se
// integran después (registro alternativo, ver checador.html); las llamadas a
// Supabase nunca se cachean.
const CACHE = 'checador-v2';
const SHELL = ['/checador.html', '/manifest-checador.json', '/logo-clicklaboral-icon.png'];
// Biblioteca de Supabase (CDN): sin ella la página no arranca sin conexión
const EXTERNOS = ['https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(SHELL).then(() => c.addAll(EXTERNOS).catch(() => {})))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // Solo interceptar el shell propio — nunca las llamadas a Supabase ni a otros dominios
  if ((url.origin === self.location.origin && SHELL.includes(url.pathname)) || EXTERNOS.includes(e.request.url)) {
    e.respondWith(
      fetch(e.request)
        .then(r => { const copia = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copia)); return r; })
        .catch(() => caches.match(e.request))
    );
  }
});
