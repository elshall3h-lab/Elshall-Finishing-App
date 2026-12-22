// عامل الخدمة: قشرة التطبيق من كاش النسخة الحالية، والتحديث الجديد
// ينتظر ضغطة «تحديث» في الشارة تحت العنوان ولا يفعّل نفسه صامتًا
// (قاعدة محمد 22 ديسمبر 2026). البيانات نفسها في IndexedDB وليست هنا.
// رقم الكاش يتزامن مع APP_VERSION في src/ui/app.js وشارة index.html.
const CACHE = 'finishing-shell-iphone-v34';
const FILES = [
  './', './index.html', './styles.css', './manifest.webmanifest',
  './src/ui/app.js', './src/ui/camera.js', './src/ui/vendor/scanic.js', './src/ui/vendor/pdf.min.mjs', './src/ui/vendor/pdf.worker.min.mjs', './src/drive.js', './src/ui/txform.js', './src/ui/statement.js', './src/ui/report.js', './src/ui/help.js',
  './src/core/money.js', './src/core/schema.js', './src/core/calc.js', './src/core/units.js',
  './src/db/repo.js', './src/db/idb-adapter.js',
  './icons/icon-512.png?v=11', './icons/icon-192.png?v=11', './icons/icon-180.png?v=11', './icons/favicon-32.png?v=11',
  './src/ui/logo.js',
  './icons/3d-printer.png', './icons/3d-pdf.png', './icons/3d-share.png', './icons/3d-whatsapp.png',
  './fonts/cairo-arabic-400-normal.woff2', './fonts/cairo-arabic-600-normal.woff2',
  './fonts/cairo-arabic-700-normal.woff2', './fonts/cairo-arabic-800-normal.woff2',
  './fonts/cairo-latin-400-normal.woff2', './fonts/cairo-latin-600-normal.woff2',
  './fonts/cairo-latin-700-normal.woff2', './fonts/cairo-latin-800-normal.woff2',
];
self.addEventListener('install', (e) => {
  // النسخة الجديدة تتحمّل كاملة وتنتظر، والشارة تعرض «تحديث» مكان
  // الرقم لحد ما يضغطها محمد. استثناء انتقالي واحد: v33 اللي قبل
  // الشارة ما عندهاش زرار يضغطه، فوصول v34 منها يفعّل فورًا زي كل
  // تحديثاته اللي فاتت (قفل وفتح)، والانتظار يبدأ من النسخة اللي بعدها.
  // سطر الانتقال ده يتشال في v35.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES))
    .then(() => caches.keys())
    .then((ks) => { if (ks.includes('finishing-shell-iphone-v33')) return self.skipWaiting(); }));
});
self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  // طلبات خارجية (Google Drive وتسجيل الدخول) لا تُعترض ولا تُكاش أبدًا:
  // الكاش لقشرة التطبيق فقط، وردود Drive تحمل بيانات النسخ.
  if (new URL(e.request.url).origin !== self.location.origin) return;
  // الكاش أولًا: تفضل النسخة الحالية شغالة كما هي لحد ضغطة «تحديث»،
  // فلا تختلط ملفات نسختين ولا يتحدث البرنامج من وراه. ما ليس في الكاش
  // ييجي من الشبكة ويتحفظ، والأوفلاين يرجع لصفحة التطبيق.
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match('./index.html')))
  );
});
