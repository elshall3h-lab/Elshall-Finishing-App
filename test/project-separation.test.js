import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { projectSummary, finalStatementSummary, partyLedger, officeLedger } from '../src/core/calc.js';
import { buildClientStatement, statementText, collectStatementDocuments } from '../src/ui/statement.js';
import { buildInternalReport, reportText } from '../src/ui/report.js';

// 3 مشاريع وهمية بنفس البند ونفس الطرف عمدًا لاصطياد أي خلط:
// أ تكلفة 150,000 تحصيل 50,000 صافي 100,000
// ب تكلفة 70,000 تحصيل 20,000 صافي 50,000
// ج تكلفة 30,000 تحصيل 30,000 صافي 0
// مجمّعات محظورة: 250,000 / 100,000 تحصيل / 150,000 صافي.
const items = [{ id: 'alu', name: 'الألوميتال', order: 1 }];
const txs = [
  { id: 'a1', projectId: 'A', type: 'material', itemId: 'alu', partyId: 'sup', description: 'ألوميتال أ', date: '2026-12-20', amount: 15000000, paymentStatus: 'credit', attachmentIds: ['docA'] },
  { id: 'a2', projectId: 'A', type: 'client_collection', description: 'تحصيل أ', date: '2026-12-21', amount: 5000000 },
  { id: 'b1', projectId: 'B', type: 'material', itemId: 'alu', partyId: 'sup', description: 'ألوميتال ب', date: '2026-12-20', amount: 7000000, paymentStatus: 'credit', attachmentIds: ['docB'] },
  { id: 'b2', projectId: 'B', type: 'client_collection', description: 'تحصيل ب', date: '2026-12-21', amount: 2000000 },
  { id: 'c1', projectId: 'C', type: 'material', itemId: 'alu', partyId: 'sup', description: 'ألوميتال ج', date: '2026-12-20', amount: 3000000, paymentStatus: 'credit', attachmentIds: ['docC'] },
  { id: 'c2', projectId: 'C', type: 'client_collection', description: 'تحصيل ج', date: '2026-12-21', amount: 3000000 },
];
const atts = ['A', 'B', 'C'].map((x) => ({ id: 'doc' + x, projectId: x, name: `فاتورة-${x}.png`, mime: 'image/png' }));
const mine = (id) => txs.filter((t) => t.projectId === id);

test('3 مشاريع: مبالغ وكشف ومستندات كل مشروع وحده بلا مجمّع', () => {
  const expected = { A: [15000000, 5000000, 10000000], B: [7000000, 2000000, 5000000], C: [3000000, 3000000, 0] };
  for (const id of ['A', 'B', 'C']) {
    const s = projectSummary(mine(id), null);
    assert.deepEqual([s.cost, s.collected, s.netDue], expected[id]);
    const st = buildClientStatement({ name: 'مشروع ' + id }, finalStatementSummary(mine(id), 0),
      { date: '2026-12-29', draft: true, transactions: mine(id), items });
    const text = statementText(st);
    assert.ok(!text.includes('250,000.00') && !text.includes('150,000.00') || id === 'A');
    for (const other of ['A', 'B', 'C'].filter((x) => x !== id)) assert.ok(!text.includes('ألوميتال ' + other));
    assert.deepEqual(collectStatementDocuments(mine(id), atts, items).map((d) => d.id), ['doc' + id]);
  }
});

test('تقرير داخلي 3 أقسام منفصلة وطرف منفصل داخل كل مشروع', () => {
  const rep = buildInternalReport({ projects: ['A', 'B', 'C'].map((id) => {
    const s = projectSummary(mine(id), null);
    return { name: 'مشروع ' + id, byItem: [{ name: 'الألوميتال', amount: s.cost }],
      cost: s.cost, collected: s.collected, netDue: s.netDue };
  }), date: '2026-12-29' });
  const text = reportText(rep);
  assert.equal(rep.total, null);
  assert.ok(!text.includes('250,000.00'));
  assert.deepEqual(['A', 'B', 'C'].map((id) => partyLedger(mine(id), 'sup').balance),
    [15000000, 7000000, 3000000]);
  const app = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const parties = app.slice(app.indexOf("route(/^\\/parties$"), app.indexOf('// ---------- Elshall Office'));
  assert.match(parties, /منفصل داخل كل مشروع/);
  assert.doesNotMatch(parties, /partyLedger\(txs, p\.id\)|إجمالي المستحقات|الرصيد المتبقي/);
});

test('Elshall Office وحده جارٍ مشترك يدوي ولا يقرأ حركات المشاريع', () => {
  const entries = [
    { id: 'e1', officePartyId: 'o1', kind: 'due', amount: 900000, date: '2026-12-29' },
    { id: 'e2', officePartyId: 'o1', kind: 'payment', amount: 400000, date: '2026-12-29' },
  ];
  assert.deepEqual(officeLedger(entries, 'o1'), { due: 900000, paid: 400000, balance: 500000 });
  const app = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const office = app.slice(app.indexOf("route(/^\\/office-parties$"), app.indexOf("route(/^\\/settings$"));
  assert.doesNotMatch(office, /repo\.list\('transactions'\)|repo\.list\('projects'\)/);
});
