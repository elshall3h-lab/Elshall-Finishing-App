// اختبارات إصلاحات بروفة v40: استعادة آمنة ذرّية، إشارة Office في
// PDF/CSV، نسخ مقفولة كما قُفلت، سعر وحدة كما أُدخل، تاريخ محلي،
// وصور فواتير الطرف لا تدخل كشف العميل أبدًا.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Repo } from '../src/db/repo.js';
import { MemoryAdapter } from '../src/db/memory-adapter.js';
import { validateSnapshot } from '../src/core/snapshot.js';
import { localDateStr } from '../src/core/date.js';
import { buildStatementSnapshot, collectionsAfterLock, finalStatementSummary } from '../src/core/calc.js';
import { buildClientStatement, collectStatementDocuments } from '../src/ui/statement.js';
import { officeBalanceDisplay, officeReportRow, officeCsv, wrapReportText, reportText } from '../src/ui/report.js';

const snapOf = (data) => ({ app: 'finishing-app', version: 1, exportedAt: '2026-12-26T00:00:00.000Z', data });
const goodData = () => ({
  projects: [{ id: 'p1', name: 'مشروع أ', client: 'عميل أ', address: 'عنوان أ' }],
  items: [{ id: 'item-1', name: 'ألوميتال', order: 0 }],
  parties: [], officeParties: [{ id: 'o1', name: 'طرف مكتب' }],
  officeEntries: [{ id: 'e1', officePartyId: 'o1', kind: 'due', amount: 50000, date: '2026-12-01' }],
  officeWorkItems: [],
  transactions: [{ id: 't1', projectId: 'p1', type: 'petty', amount: 10000, date: '2026-12-01' }],
  attachments: [], estimates: [], feeSettings: [], statements: [], auditLog: [], meta: [],
});

test('استعادة ناجحة: نسخة أمان قبلها ومحفوظة في meta والبيانات الجديدة مكانها', async () => {
  const repo = new Repo(new MemoryAdapter());
  await repo.init();
  await repo.put('projects', { id: 'old', name: 'مشروع قديم' });
  const safety = await repo.exportAll();
  let safetySeen = null;
  await repo.restore(snapOf(goodData()), true, {
    onSafety: async (s) => { safetySeen = s; },
    safetySnapshot: safety,
  });
  assert.ok(safetySeen.data.projects.some((p) => p.id === 'old'));
  assert.deepEqual((await repo.list('projects')).map((p) => p.id), ['p1']);
  const rec = await repo.get('meta', 'preRestoreSafety');
  assert.ok(rec.value.snapshot.data.projects.some((p) => p.id === 'old'));
  // نسخة الأمان لا تدخل النسخ الاحتياطية التالية
  const next = await repo.exportAll();
  assert.ok(!next.data.meta.some((r) => r.id === 'preRestoreSafety'));
});

test('ملف تالف يُرفض قبل مسح أي شيء والبيانات الحالية سليمة', async () => {
  const repo = new Repo(new MemoryAdapter());
  await repo.init();
  await repo.put('projects', { id: 'old', name: 'مشروع قديم' });
  const corrupt = [
    null, 'نص', { app: 'other', version: 1, data: {} },
    snapOf({ projects: 'ليست قائمة' }),
    snapOf({ projects: [{ name: 'بلا معرّف' }] }),
    snapOf({ projects: [{ id: 'p1', name: 'أ' }, { id: 'p1', name: 'ب' }] }),
    snapOf({ transactions: [{ id: 't1', projectId: 'p1', type: 'petty', amount: 10.5 }] }),
    snapOf({ transactions: [{ id: 't1', projectId: 'p1', type: 'مجهول', amount: 100 }] }),
    snapOf({ officeEntries: [{ id: 'e1', officePartyId: 'o1', kind: 'x', amount: 100, date: '2026-12-01' }] }),
    snapOf({ attachments: [{ id: 'a1', dataUrl: 'data:image/png;base64,###' }] }),
    snapOf({ مخزن_غريب: [] }),
    { app: 'finishing-app', version: 99, data: {} },
  ];
  for (const bad of corrupt) {
    await assert.rejects(repo.restore(bad, true), /مش نسخة صالحة/);
    assert.deepEqual((await repo.list('projects')).map((p) => p.id), ['old']);
  }
});

test('فشل نسخة الأمان يوقف الاستعادة قبل أي استبدال', async () => {
  const repo = new Repo(new MemoryAdapter());
  await repo.init();
  await repo.put('projects', { id: 'old', name: 'مشروع قديم' });
  await assert.rejects(
    repo.restore(snapOf(goodData()), true, { onSafety: async () => { throw new Error('فشل التنزيل'); } }),
    /فشل التنزيل/);
  assert.deepEqual((await repo.list('projects')).map((p) => p.id), ['old']);
});

test('فشل الكتابة الذرّية لا يترك قاعدة نصف ممسوحة', async () => {
  class FailingAdapter extends MemoryAdapter {
    async replaceAll() { throw new Error('انقطع في النص'); }
  }
  const repo = new Repo(new FailingAdapter());
  await repo.init();
  await repo.put('projects', { id: 'old', name: 'مشروع قديم' });
  await assert.rejects(repo.restore(snapOf(goodData()), true), /انقطع/);
  assert.deepEqual((await repo.list('projects')).map((p) => p.id), ['old']);
  assert.ok((await repo.list('items')).length > 0);
});

test('نسخة قديمة قبل مخازن Office تُقبل والمخازن الناقصة فارغة', async () => {
  const repo = new Repo(new MemoryAdapter());
  await repo.init();
  const old = snapOf({ projects: [{ id: 'p9', name: 'قديم' }], transactions: [] });
  validateSnapshot(old);
  await repo.restore(old, true);
  assert.deepEqual((await repo.list('projects')).map((p) => p.id), ['p9']);
  assert.deepEqual(await repo.list('officeParties'), []);
});

test('إشارة Office في التقرير وCSV كما الشاشة: موجب للمكتب وسالب علينا وصفر مسدد', () => {
  // الخام = مستحق − مدفوع. مدفوع أكثر (خام سالب) = موجب للمكتب أخضر.
  assert.deepEqual(officeBalanceDisplay(-50000), { value: 50000, label: 'للمكتب', tone: 'pos' });
  assert.deepEqual(officeBalanceDisplay(50000), { value: -50000, label: 'علينا', tone: 'neg' });
  assert.deepEqual(officeBalanceDisplay(0), { value: 0, label: 'مسدد', tone: 'zero' });
  assert.deepEqual(officeReportRow('طرف — الباقي منذ 40 يوم', 50000),
    ['طرف — الباقي منذ 40 يوم', -50000, 'علينا', 'neg']);
  const csv = officeCsv([
    { name: 'أ', trade: 'سباك', phone: '0100', due: 100000, paid: 150000, balance: -50000, lastPay: '2026-12-01' },
    { name: 'ب', trade: 'نجار', phone: '', due: 80000, paid: 30000, balance: 50000, lastPay: '' },
    { name: 'ج', trade: 'حداد', phone: '', due: 20000, paid: 20000, balance: 0, lastPay: '2026-12-02' },
  ]);
  assert.match(csv, /"500\.00","للمكتب"/);
  assert.match(csv, /"-500\.00","علينا"/);
  assert.match(csv, /"0\.00","مسدد"/);
  assert.match(reportText({ title: 'ت', date: '2026-12-26', total: -50000, totalLabel: 'علينا',
    sections: [{ heading: 'ق', rows: [officeReportRow('طرف', 50000)] }] }), /علينا/);
});

test('سطر تقرير طويل يلتف داخل العرض ولا يخرج عنه', () => {
  const measure = (t) => t.length * 10;
  const lines = wrapReportText('طرف اسمه طويل جدًا — الباقي منذ ٤٥ يوم • آخر دفعة مسجلة', 200, measure);
  assert.ok(lines.length > 1);
  for (const l of lines) assert.ok(measure(l) <= 200, l);
});

test('صور فواتير الطرف لا تدخل مستندات كشف العميل أبدًا ولو ربطتها حركة', () => {
  const txs = [{ id: 't1', type: 'material', amount: 1000, attachmentIds: ['a1', 'a2', 'a3'] }];
  const atts = [
    { id: 'a1', name: 'فاتورة مورد.jpg', mime: 'image/jpeg' },
    { id: 'a2', name: 'فاتورة طرف.jpg', mime: 'image/jpeg', partyInvoice: true, internalOffice: true, officePartyId: 'o1' },
    { id: 'a3', name: 'داخلي.jpg', mime: 'image/jpeg', internalOffice: true },
  ];
  const docs = collectStatementDocuments(txs, atts, []);
  assert.deepEqual(docs.map((d) => d.id), ['a1']);
  // طباعة صور الطرف من كارت الطرف فقط في الواجهة
  const app = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  assert.ok((app.match(/partyInvoicesPdfBlob\(/g) || []).length >= 1); // v41: بوابتا البنود والأطراف أيضًا، والمكتب من كارته فقط
});

test('النسخة المقفولة تحمل بيانات المشروع ورقمها وتُبنى منها لا من الحي', () => {
  const project = { id: 'p1', name: 'الاسم وقت القفل', client: 'عميل القفل', address: 'عنوان القفل' };
  const txs = [{ id: 't1', projectId: 'p1', type: 'petty', amount: 10000, description: 'نثريات' }];
  const snap = buildStatementSnapshot({ project, transactions: txs, items: [], kind: 'final',
    revision: 2, now: '2026-12-20T10:00:00.000Z', profitPercentBp: 1000 });
  assert.deepEqual(snap.project, { name: 'الاسم وقت القفل', client: 'عميل القفل', address: 'عنوان القفل' });
  const st = buildClientStatement(snap.project, snap.summary,
    { revision: snap.revision, date: '2026-12-20', transactions: snap.lines, items: [] });
  assert.equal(st.projectName, 'الاسم وقت القفل');
  assert.equal(st.title, 'الكشف النهائي — نسخة 2');
  assert.equal(st.revision, 2);
});

test('تحصيل بعد القفل يُكتشف بمبلغه ولا يشمله صافي المقفولة', () => {
  const closed = { projectId: 'p1', revision: 1, approvedAt: '2026-12-20T10:00:00.000Z' };
  const txs = [
    { id: 'c1', projectId: 'p1', type: 'client_collection', amount: 5000, createdAt: '2026-12-19T10:00:00.000Z' },
    { id: 'c2', projectId: 'p1', type: 'client_collection', amount: 7000, createdAt: '2026-12-21T10:00:00.000Z' },
    { id: 'c3', projectId: 'p1', type: 'client_collection', amount: 9000, createdAt: '2026-12-22T10:00:00.000Z', archived: true },
  ];
  assert.deepEqual(collectionsAfterLock(txs, closed), { amount: 7000, count: 1 });
});

test('سعر وحدة الكشف كما أُدخل لا يُعاد حسابه مخالفًا المدخل', () => {
  const txs = [{ id: 't1', projectId: 'p1', type: 'material', itemId: 'item-1', amount: 25000,
    grossAmount: 25000, description: 'ألوميتال',
    details: [{ desc: 'شباك', qty: 2, unit: 'meter', unitPrice: 10000, amount: 25000 }] }];
  const st = buildClientStatement({ name: 'مشروع' }, finalStatementSummary(txs, 0),
    { draft: true, transactions: txs, items: [{ id: 'item-1', name: 'الألوميتال', order: 0 }] });
  assert.equal(st.groups[0].rows[0].unitPrice, 10000);
  assert.equal(st.groups[0].rows[0].amount, 25000);
});

test('تاريخ اليوم محلي لا UTC', () => {
  // 2026-12-26 01:30 بتوقيت القاهرة = 2026-12-25 UTC؛ المحلي يرجع 26.
  const d = new Date(2026, 11, 26, 1, 30);
  assert.equal(localDateStr(d), '2026-12-26');
});

test('خانات الأرقام والهاتف بلوحة إنجليزية وتحويل فوري في الواجهة', () => {
  const app = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  assert.match(app, /NUM_ATTRS = \{ inputmode: 'decimal', lang: 'en', dir: 'ltr'/);
  assert.match(app, /TEL_ATTRS = \{ type: 'tel', inputmode: 'tel', lang: 'en', dir: 'ltr'/);
  assert.ok(!/inputmode: 'decimal'(?!, lang)/.test(app.replace(/NUM_ATTRS = \{[^}]+\}/, '')));
  assert.match(app, /٠١٢٣٤٥٦٧٨٩/);
});
