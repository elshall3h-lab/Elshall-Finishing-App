import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { officeLedger, officeWorkTotal } from '../src/core/calc.js';
import { Repo } from '../src/db/repo.js';
import { MemoryAdapter } from '../src/db/memory-adapter.js';
import { STORES, DB_VERSION } from '../src/core/schema.js';

const app = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
const office = app.slice(app.indexOf('// ---------- Elshall Office'), app.indexOf('// ---------- الإعدادات'));

test('Elshall Office دفتر مستقل يدوي لا يقرأ كشف المشروع ولا الأطراف', () => {
  assert.match(app, /tile\('#\/office-parties'/);
  assert.match(app, /tile\('#\/parties'/);
  for (const x of ['officeParties', 'officeEntries', 'officeLedger', 'office-party-form', 'office-entry', 'المستحق له', 'مستحق جديد له', 'تفاصيل الشغل', 'office-work', 'office-work-item', 'officeWorkItems', 'إجمالي التفاصيل', 'دفعة له', 'آخر دفعة', 'واتساب', 'اتصال', 'الباقي', '↓', '↑', 'office-sort-dir', 'officeKey', 'طرف / صنايعي جديد']) {
    assert.match(office, new RegExp(x));
  }
  assert.doesNotMatch(office, /repo\.list\('transactions'\)|repo\.list\('parties'\)|repo\.list\('projects'\)/);
  assert.doesNotMatch(office, /partyLedger|contractor_payment|party-form\?office|حسب المشروع|المشروع \(اختياري\)/);
  assert.doesNotMatch(office, /الأكبر باقيًا|office-note|كل المهن/);
  for (const x of ['تصنيف', 'إضافة تصنيف', 'officeCategories', 'addOfficeCategory', 'office-category', 'إضافة نوع تعامل', 'officeKinds', 'addOfficeKind', 'officeKindLabel']) assert.match(office + app, new RegExp(x));
  for (const x of ['office-reports', 'حسب التصنيف', 'باقي بلا دفعة من 30 يوم', 'دفعات الفترة', 'Elshall-Office.csv']) assert.match(office, new RegExp(x));
  assert.ok(STORES.officeParties && STORES.officeEntries && STORES.officeWorkItems);
  assert.equal(DB_VERSION, 3);
  // قائمة Elshall Office: تصنيف واسم وبجانب كل اسم باقيه، بلا
  // رخامة إجمالي كبيرة ولا فون ولا آخر دفعة؛ التفاصيل بصفحة الطرف.
  const list = office.slice(office.indexOf("route(/^\\/office-parties$/"), office.indexOf("route(/^\\/office-party-form"));
  assert.match(list, /office-chip.*partyTrade\(p\)/s);
  assert.match(list, /office-balance.*balanceEl\(balance\)/s);
  // الباقي من جهة المكتب: موجب أخضر للمكتب (عربون)، وطالب أحمر
  // علينا، وصفر مسدد هادئ — في القائمة وصفحة الطرف والتقارير.
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  for (const x of ['signedMoney', 'balanceEl', 'balanceLabel', 'bal-pos', 'bal-neg', 'bal-zero', 'للمكتب', 'علينا', 'مسدد']) {
    assert.match(office, new RegExp(x));
  }
  assert.match(css, /\.bal-pos\{color:#3ddc84/);
  assert.match(css, /\.bal-neg\{color:#ff7a6b/);
  assert.match(css, /\.bal-zero\{color:var\(--mute\)/);
  assert.doesNotMatch(office, /مدفوع زيادة/);
  assert.match(list, /#\/office-party\/\$\{p\.id\}/);
  assert.doesNotMatch(list, /إجمالي الباقي|إجمالي المستحق|إجمالي المدفوع|office-stats|آخر دفعة|office-mini|tel:/);
  // قسم كارت الطرف «بيان الأعمال» (تفصيلة)، ونوع القيد
  // «مستحق له» فقط (مبلغ)، وتفاصيل الشغل شاشة منفصلة بزر من الكارت.
  assert.doesNotMatch(office, /واصل منه|اللي واصل|واصل جديد/);
  assert.match(office, /h\('h2', \{\}, 'بيان الأعمال'\)/);
  assert.match(office, /\['due', 'مستحق له'\]/);
  assert.match(office, /officeKey\('list', 'تفاصيل الشغل'/);
});

test('المستحق والمدفوع والباقي من قيود محمد اليدوية فقط', async () => {
  const repo = new Repo(new MemoryAdapter());
  await repo.put('officeParties', { id: 'o1', name: 'صنايعي مكتب', kind: 'craftsman', trade: 'دهان' });
  await repo.put('officeEntries', { id: 'e1', officePartyId: 'o1', kind: 'due', amount: 4500000, date: '2026-12-20', description: 'مستحق له' });
  await repo.put('officeEntries', { id: 'e2', officePartyId: 'o1', kind: 'payment', amount: 2000000, date: '2026-12-21', method: 'cash' });
  await repo.put('officeEntries', { id: 'e3', officePartyId: 'o1', kind: 'due', amount: 999900, date: '2026-12-22', archived: true });
  await repo.put('transactions', { id: 't1', type: 'labor', projectId: 'p1', partyId: 'o1', amount: 777700, date: '2026-12-22' });
  assert.deepEqual(officeLedger(await repo.list('officeEntries'), 'o1'),
    { due: 4500000, paid: 2000000, balance: 2500000 });
  const snap = await repo.exportAll();
  assert.equal(snap.data.officeParties.length, 1);
  assert.equal(snap.data.officeEntries.length, 3);
  await assert.rejects(() => repo.put('officeEntries', { id: 'bad', officePartyId: 'o1', kind: 'cost', amount: 100, date: '2026-12-23' }));
  await assert.rejects(() => repo.put('officeEntries', { id: 'bad2', kind: 'due', amount: 100, date: '2026-12-23' }));
  // تفاصيل الشغل منفصلة: عدد × سعر وإجماليها لشاشتها فقط،
  // ولا تغيّر المستحق ولا المدفوع ولا الباقي.
  await repo.put('officeWorkItems', { id: 'w1', officePartyId: 'o1', name: 'شباك مطبخ', qty: 2, unitPrice: 350000, total: 700000, date: '2026-12-22', note: '120×100' });
  await repo.put('officeWorkItems', { id: 'w2', officePartyId: 'o1', name: 'باب', qty: 1, unitPrice: 500000, total: 500000, date: '2026-12-22', archived: true });
  assert.equal(officeWorkTotal(await repo.list('officeWorkItems'), 'o1'), 700000);
  assert.deepEqual(officeLedger(await repo.list('officeEntries'), 'o1'),
    { due: 4500000, paid: 2000000, balance: 2500000 });
  const snap2 = await repo.exportAll();
  assert.equal(snap2.data.officeWorkItems.length, 2);
  await assert.rejects(() => repo.put('officeWorkItems', { id: 'badw', officePartyId: 'o1', name: 'x', qty: 2, unitPrice: 100, total: 999, date: '2026-12-23' }));
  await assert.rejects(() => repo.put('officeWorkItems', { id: 'badw2', name: 'x', qty: 1, unitPrice: 100, total: 100, date: '2026-12-23' }));
});

test('صور فواتير دفتر المكتب في الكارت فقط ولا تدخل كشف العميل', async () => {
  const { collectStatementDocuments } = await import('../src/ui/statement.js');
  for (const x of ['صور الفواتير', 'كاميرا الشال', 'تحميل', 'officePartyId: p.id', 'partyInvoice: true', 'internalOffice: true', 'partyInvoicesPdfBlob', 'لا تظهر ولا تُطبع مع كشف العميل']) {
    assert.match(office, new RegExp(x));
  }
  const tx = [{ id: 't1', type: 'material', date: '2026-12-23', description: 'خامات', attachmentIds: ['a1', 'a2'] }];
  const atts = [{ id: 'a1', name: 'فاتورة عميل.jpg', mime: 'image/jpeg' },
    { id: 'a2', name: 'فاتورة طرف.jpg', mime: 'image/jpeg', officePartyId: 'o1', partyInvoice: true, internalOffice: true }];
  assert.deepEqual(collectStatementDocuments(tx, atts, []).map((d) => d.id), ['a1']);
});
