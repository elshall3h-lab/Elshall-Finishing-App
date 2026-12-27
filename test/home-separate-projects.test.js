import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { projectSummary, finalStatementSummary } from '../src/core/calc.js';
import { buildClientStatement, statementText, collectStatementDocuments } from '../src/ui/statement.js';
import { buildInternalReport, reportText } from '../src/ui/report.js';

// كل مشروع مستقل مبالغه وبنوده ومستنداته (قرار محمد 27 ديسمبر 2026).
// بيانات وهمية: أ تكلفة 150,000 تحصيل 50,000 صافي 100,000 —
// ب تكلفة 50,000 تحصيل 20,000 صافي 30,000 — ج عنوان فقط بأصفار.
// المجمّع المحظور: تكلفة 200,000 وصافي 130,000.
const items = [
  { id: 'iAlu', name: 'الألوميتال', order: 1 },
  { id: 'iElec', name: 'الكهرباء والتأسيس', order: 2 },
  { id: 'iPaint', name: 'الدهانات', order: 3 },
  { id: 'iCer', name: 'السيراميك والبورسلين', order: 4 },
];
const txs = [
  { id: 'tA1', projectId: 'pA', type: 'material', itemId: 'iAlu', description: 'شبابيك ألوميتال مشروع أ', date: '2026-12-20', amount: 12000000, attachmentIds: ['docA'] },
  { id: 'tA2', projectId: 'pA', type: 'labor', itemId: 'iElec', description: 'تأسيس كهرباء مشروع أ', date: '2026-12-20', amount: 3000000 },
  { id: 'tA3', projectId: 'pA', type: 'client_collection', description: 'تحصيل مشروع أ', date: '2026-12-20', amount: 5000000 },
  { id: 'tB1', projectId: 'pB', type: 'material', itemId: 'iPaint', description: 'دهانات مشروع ب', date: '2026-12-20', amount: 4000000, grossAmount: 4002500, discount: 2500, attachmentIds: ['docB'] },
  { id: 'tB2', projectId: 'pB', type: 'material', itemId: 'iCer', description: 'سيراميك مشروع ب', date: '2026-12-20', amount: 1000000 },
  { id: 'tB3', projectId: 'pB', type: 'client_collection', description: 'تحصيل مشروع ب', date: '2026-12-20', amount: 2000000 },
];
const atts = [
  { id: 'docA', projectId: 'pA', name: 'فاتورة-ألوميتال-مشروع-أ.png', mime: 'image/png' },
  { id: 'docB', projectId: 'pB', name: 'فاتورة-دهانات-مشروع-ب.png', mime: 'image/png' },
  { id: 'docOffice', officePartyId: 'o1', partyInvoice: true, internalOffice: true, name: 'فاتورة-مكتب-سرية.png', mime: 'image/png' },
];
const mine = (pid) => txs.filter((t) => t.projectId === pid);

test('أرقام كل مشروع تساوي حسابه وحده، والفارغ بأصفاره', () => {
  const a = projectSummary(mine('pA'), null);
  assert.equal(a.cost, 15000000);
  assert.equal(a.collected, 5000000);
  assert.equal(a.netDue, 10000000);
  const b = projectSummary(mine('pB'), null);
  assert.equal(b.cost, 5000000);
  assert.equal(b.netDue, 3000000);
  const c = projectSummary(mine('pC'), null);
  assert.equal(c.cost, 0);
  assert.equal(c.netDue, 0);
});

test('الرئيسية: كارت منفصل لكل مشروع وعدد المشاريع، بلا حساب مجمّع', () => {
  const app = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const home = app.slice(app.indexOf("route(/^\\/$/"), app.indexOf("route(/^\\/reports$/"));
  assert.match(home, /home-project-card/);
  assert.match(home, /home-projects-count/);
  assert.match(home, /projectSummary\(txs\.filter\(\(t\) => t\.projectId === p\.id\), null\)/);
  assert.doesNotMatch(home, /const all =|all\.cost|all\.netDue|liveP\.some/);
});

test('التقارير والطباعة: قسم لكل مشروع بلا إجمالي مجمّع ولو تشابه البند', () => {
  const rep = buildInternalReport({
    projects: [
      { name: 'مشروع أ', byItem: [{ name: 'الألوميتال', amount: 12000000 }], cost: 15000000, collected: 5000000, netDue: 10000000 },
      { name: 'مشروع ب', byItem: [{ name: 'الألوميتال', amount: 4000000 }], discountTotal: 2500, cost: 5000000, collected: 2000000, netDue: 3000000 },
      { name: 'مشروع 2 — عنوان فقط', byItem: [], cost: 0, collected: 0, netDue: 0 },
    ],
    date: '2026-12-27',
  });
  const text = reportText(rep);
  assert.equal(rep.total, null);
  assert.ok(text.includes('150,000.00') && text.includes('50,000.00'));
  assert.ok(!text.includes('200,000.00') && !text.includes('130,000.00') && !text.includes('160,000.00'));
  assert.ok(!/^الإجمالي:/m.test(text));
});

test('كشف مشروع لا يحمل بندًا أو مبلغًا أو مستندًا من مشروع آخر ولا من Office', () => {
  const stA = buildClientStatement({ name: 'مشروع أ — شقة الألوميتال' },
    finalStatementSummary(mine('pA'), 0), { date: '2026-12-27', draft: true, transactions: mine('pA'), items });
  const textA = statementText(stA);
  assert.ok(textA.includes('الألوميتال') && textA.includes('150,000.00') && textA.includes('100,000.00'));
  assert.ok(!textA.includes('الدهانات') && !textA.includes('السيراميك') && !textA.includes('مشروع ب'));
  assert.ok(!textA.includes('200,000.00') && !textA.includes('130,000.00'));
  assert.deepEqual(collectStatementDocuments(mine('pA'), atts, items).map((d) => d.id), ['docA']);

  const stB = buildClientStatement({ name: 'مشروع ب — شقة الدهانات' },
    finalStatementSummary(mine('pB'), 0), { date: '2026-12-27', draft: true, transactions: mine('pB'), items });
  const textB = statementText(stB);
  assert.ok(textB.includes('الدهانات') && textB.includes('50,000.00') && textB.includes('30,000.00'));
  assert.ok(!textB.includes('الألوميتال') && !textB.includes('الكهرباء') && !textB.includes('مشروع أ'));
  assert.deepEqual(collectStatementDocuments(mine('pB'), atts, items).map((d) => d.id), ['docB']);
});

test('بوابة البند بلا إجمالي مجمّع بين المشاريع، والمبلغ داخل كل مشروع', () => {
  const app = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const itemsRoute = app.slice(app.indexOf("route(/^\\/items$/"), app.indexOf('// ---------- الموردون'));
  assert.doesNotMatch(itemsRoute, /'إجمالي البند'\)|money\(total\)/);
  assert.match(itemsRoute, /byProject/);
  assert.match(itemsRoute, /مشاريع منفصلة/);
});
