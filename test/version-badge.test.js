import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const html = read('index.html');
const app = read('src/ui/app.js');
const css = read('styles.css');
const sw = read('sw.js');
const help = read('src/ui/help.js');

const version = app.match(/const APP_VERSION = '(\d+)'/)?.[1];

test('شارة الإصدار: الرقم متزامن بين الشاشة والكود وكاش عامل الخدمة', () => {
  assert.ok(version, 'APP_VERSION موجود');
  assert.match(html, new RegExp(`id="versionBadge"[^>]*>نسخة ${version}</button>`));
  assert.match(sw, new RegExp(`finishing-shell-iphone-v${version}'`));
});

test('الشارة تحت العنوان في منتصف الهيدر، صغيرة، وهدف لمسها 44', () => {
  assert.match(html, /class="bar-title"><h1 id="title">[^<]*<\/h1><button[^>]*id="versionBadge"/);
  assert.match(css, /\.bar-title\{[^}]*flex-direction:column;align-items:center/);
  assert.match(css, /#bar #versionBadge\{[^}]*height:44px;[^}]*margin:-11px 0;[^}]*font-size:11px/);
  assert.match(css, /#bar #versionBadge::before\{[^}]*inset:13px 0/);
  assert.match(css, /#bar #versionBadge\.has-update::before\{background:linear-gradient/);
});

test('«تحديث» تاخد مكان الرقم، والضغطة تفعّل المنتظر فقط', () => {
  assert.match(app, /b\.textContent = updateReady \? 'تحديث' : 'نسخة ' \+ APP_VERSION/);
  assert.match(app, /if \(!waitingWorker\) return;/);
  assert.match(app, /waitingWorker\.postMessage\(\{ type: 'SKIP_WAITING' \}\)/);
  assert.match(app, /reg\.waiting && navigator\.serviceWorker\.controller/);
  assert.match(app, /w\.state === 'installed' && navigator\.serviceWorker\.controller/);
});

test('لا تفعيل صامت ولا إعادة تحميل إلا بضغطة «تحديث»', () => {
  const install = sw.match(/addEventListener\('install'[\s\S]*?\}\);/)?.[0] || '';
  // التفعيل الفوري في التثبيت مشروط حصرًا بالانتقال من v33 قبل الشارة
  assert.match(install, /if \(ks\.includes\('finishing-shell-iphone-v33'\)\) return self\.skipWaiting\(\);/);
  assert.equal((install.match(/self\.skipWaiting\(\)/g) || []).length, 1);
  assert.match(sw, /e\.data\.type === 'SKIP_WAITING'\) self\.skipWaiting\(\)/);
  assert.match(app, /if \(updateRequested\) \{/);
  assert.match(app, /waitingWorker = null; paintVersionBadge\(false\);/);
});

test('عامل الخدمة: كاش النسخة الحالية أولًا، وخارجي Drive لا يُعترض', () => {
  assert.match(sw, /caches\.match\(e\.request\)\.then\(\(hit\) => hit \|\| fetch/);
  assert.match(sw, /new URL\(e\.request\.url\)\.origin !== self\.location\.origin\) return;/);
});

test('المساعدة تشرح الشارة وكلمة «تحديث»', () => {
  assert.match(help, /رقم النسخة مكتوب بخط صغير تحت العنوان/);
  assert.match(help, /كلمة «تحديث» تاخد مكان الرقم/);
});
