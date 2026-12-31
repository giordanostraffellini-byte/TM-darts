// TM Darts senza rete.
// La pagina si chiede sempre prima al sito: con la rete si vede subito l'ultima versione pubblicata.
// La copia salvata serve solo se la rete manca o non risponde entro 4 secondi.
const CACHE = 'tm-darts-v1'; // cambiare il numero solo se cambiano foto o icone
const FILES = ['./', 'Ture%20MT.jpeg', 'tm-voice-provider.js', 'manifest.webmanifest', 'icona-192.png', 'icona-512.png'];
const FIXED = /\.(jpe?g|png)$/i; // immagini: prima la copia salvata
const OUTSIDE = ['fonts.googleapis.com', 'fonts.gstatic.com', 'cdn.jsdelivr.net'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(FILES.map(f => c.add(f).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('tm-darts-') && n !== CACHE).map(n => caches.delete(n)))).then(() => self.clients.claim()));
});

const store = (key, res) => {
  if ((res.ok || res.type === 'opaque') && !res.redirected) { const copy = res.clone(); return caches.open(CACHE).then(c => c.put(key, copy)).catch(() => {}); }
};
async function cacheFirst(req) {
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  store(req, res);
  return res;
}
async function networkFirst(e, key) {
  // 'no-cache': il browser chiede sempre al sito se c'e' una versione nuova, invece di riusare la sua copia recente
  const net = fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }).then(res => { e.waitUntil(Promise.resolve(store(key, res))); return res; });
  net.catch(() => {});
  const saved = await caches.match(key);
  if (!saved) return net;
  return Promise.race([net.catch(() => saved), new Promise(r => setTimeout(() => r(saved), 4000))]);
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (OUTSIDE.includes(url.hostname)) { e.respondWith(cacheFirst(e.request)); return; }
  if (url.origin !== location.origin) return;
  const home = new URL('./', self.registration.scope).pathname;
  if (e.request.mode === 'navigate') {
    if (url.pathname === home || url.pathname === home + 'index.html') e.respondWith(networkFirst(e, './'));
    return; // le altre pagine, come il banco di prova della telecamera, non passano da qui
  }
  if (FIXED.test(url.pathname)) e.respondWith(cacheFirst(e.request));
  else if (/\.(js|webmanifest)$/.test(url.pathname)) e.respondWith(networkFirst(e, e.request));
});
