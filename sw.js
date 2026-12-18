// عامل الخدمة: يخزّن ملفات التطبيق ليعمل بدون إنترنت. البيانات نفسها في IndexedDB وليست هنا.
const CACHE = 'finishing-shell-iphone-v3';
const FILES = [
  './', './index.html', './styles.css', './manifest.webmanifest',
  './src/ui/app.js', './src/ui/txform.js', './src/ui/statement.js',
  './src/core/money.js', './src/core/schema.js', './src/core/calc.js',
  './src/db/repo.js', './src/db/idb-adapter.js',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
});
