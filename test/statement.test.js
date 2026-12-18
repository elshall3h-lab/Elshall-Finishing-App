import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildClientStatement, statementText } from '../src/ui/statement.js';
import { finalStatementSummary } from '../src/core/calc.js';

test('كشف العميل بلا حركات ممررة: إجمالي البنود ونسبة إشراف المكتب والإجمالي النهائي', () => {
  const txs = [
    { type: 'supply_install', amount: 10000000, partyId: 'sup1' },
    { type: 'client_collection', amount: 4000000 },
  ];
  const sum = finalStatementSummary(txs, 1000); // 10%
  const st = buildClientStatement({ name: 'شقة', client: 'عميل', address: 'رأس البر' }, sum, { date: '2026-12-18' });
  assert.deepEqual(st.rows, [['إجمالي البنود', 10000000], ['نسبة إشراف المكتب (10%)', 1000000], ['الإجمالي النهائي', 11000000], ['المحصَّل', 4000000], ['صافي المستحق', 7000000]]);
  const text = statementText(st);
  assert.match(text, /نسبة إشراف المكتب \(10%\): 10,000\.00 ج\.م/);
  assert.ok(!/مورد|ربح|تكلفة|خصم/.test(text));
});

test('بروفـة الكشف قبل القفل: عنوان بروفة وصفر بلا سطر نسبة أو أسعار مورد', async () => {
  const { PARTY_KINDS } = await import('../src/core/schema.js');
  assert.deepEqual(PARTY_KINDS, ['supplier', 'craftsman', 'contractor', 'other']);
  const txs = [{ type: 'supply_install', amount: 42477000, partyId: 'sup1' }];
  const st = buildClientStatement({ name: 'شقة القبطان', client: 'القبطان' },
    finalStatementSummary(txs, 0), { date: '2026-12-18', draft: true });
  assert.equal(st.title, 'الكشف النهائي — بروفة');
  assert.deepEqual(st.rows.map((r) => r[1]), [42477000, 42477000, 0, 42477000]);
  assert.ok(!/مورد|نسبة|ربح|%/.test(statementText(st)));
});

test('الخصم لا يظهر للعميل في الكشف، والإجمالي بالصافي', () => {
  const txs = [{ type: 'supply_install', grossAmount: 9102500, discount: 2500, amount: 9100000, partyId: 'sup1' }];
  const st = buildClientStatement({ name: 'شقة القبطان' }, finalStatementSummary(txs, 0), { date: '2026-12-18', draft: true });
  assert.deepEqual(st.rows.map((r) => r[1]), [9100000, 9100000, 0, 9100000]);
  assert.ok(!/خصم|مورد|91,025/.test(statementText(st)));
});

test('كشف العميل يعرض كل بند بتفاصيله ومجموعه وإجمالي البنود ونسبة إشراف المكتب', () => {
  const items = [
    { id: 'item-7', name: 'الألوميتال', order: 6 },
    { id: 'item-11', name: 'الدهانات', order: 10 },
  ];
  const txs = [
    { type: 'supply_install', itemId: 'item-7', description: 'زيادات الألوميتال', partyId: 'sup-secret',
      grossAmount: 9102500, discount: 2500, amount: 9100000,
      details: [
        { desc: 'المطبخ', qty: 3, unitPrice: 2000000, amount: 6000000 },
        { desc: 'الحمام', qty: 1.5, unitPrice: 2068333, amount: 3102500 },
      ] },
    { type: 'labor', itemId: 'item-11', description: 'دهان الصالة', qty: 20, unitPrice: 50000, amount: 1000000 },
    { type: 'lump_sum', itemId: 'item-11', description: 'تشطيب نهائي', amount: 123456 },
    { type: 'client_collection', amount: 2100000 },
    { type: 'contractor_payment', amount: 500000, partyId: 'sup-secret' },
    { type: 'supplier_adjustment', amount: 2500, partyId: 'sup-secret' },
  ];
  const sum = finalStatementSummary(txs, 1000); // نسبة إشراف مكتب 10% تظهر للعميل بمبلغها
  const st = buildClientStatement(
    { name: 'شقة القبطان', client: 'القبطان', address: 'رأس البر' },
    sum,
    { date: '2026-12-18', transactions: txs, items },
  );

  assert.deepEqual(st.groups.map((g) => g.name), ['الألوميتال', 'الدهانات']);
  assert.equal(st.groups[0].rows[0].desc, 'زيادات الألوميتال — المطبخ');
  assert.equal(st.groups[0].rows[0].qty, 3);
  assert.ok(st.groups[0].rows[0].unitPrice > 0);
  assert.equal(st.groups[1].rows[0].qty, 20); // حركة قديمة بكمية وسعر وحدة
  assert.equal(st.groups[1].rows[1].qty, null); // سعر فقط دون تفاصيل
  assert.equal(st.groups[1].rows[1].unitPrice, null);
  for (const group of st.groups) {
    assert.equal(group.rows.reduce((s, r) => s + r.amount, 0), group.subtotal);
  }
  assert.equal(st.groups.reduce((s, g) => s + g.subtotal, 0), st.rows[0][1]);
  assert.deepEqual(st.rows.map((r) => r[1]), [sum.cost, sum.profit.amount, sum.totalAfterProfit, 2100000, sum.netDue]);
  assert.equal(st.rows[1][0], 'نسبة إشراف المكتب (10%)');

  const text = statementText(st);
  assert.match(text, /الألوميتال[\s\S]*المطبخ \| 3 \|/);
  assert.match(text, /مجموع الألوميتال:/);
  assert.match(text, /مجموع الدهانات:/);
  assert.match(text, /نسبة إشراف المكتب \(10%\):/);
  assert.ok(!/خصم|مورد|ربح|أرباح|sup-secret|91,025|20,000\.00/.test(text));
});

test('كشف مقفول قديم بلا أسماء بنود في اللقطة يعمل من قائمة البنود الحالية', () => {
  const txs = [{ type: 'material', itemId: 'item-7', description: 'باب المطبخ', amount: 100000 }];
  const st = buildClientStatement({ name: 'شقة' }, finalStatementSummary(txs, 0), {
    date: '2026-12-18', transactions: txs,
    items: [{ id: 'item-7', name: 'الألوميتال', order: 6 }],
  });
  assert.equal(st.groups[0].name, 'الألوميتال');
  assert.equal(st.groups[0].subtotal, 100000);
});

test('نسبة إشراف المكتب صفر: لا إضافة ولا سطر لها في كشف العميل', () => {
  const txs = [{ type: 'material', itemId: 'item-7', description: 'باب المطبخ', qty: 2, unitPrice: 500000, amount: 1000000 }];
  const sum = finalStatementSummary(txs, 0);
  assert.equal(sum.profit.amount, 0);
  assert.equal(sum.totalAfterProfit, sum.cost);
  const st = buildClientStatement({ name: 'شقة' }, sum, {
    date: '2026-12-18', transactions: txs,
    items: [{ id: 'item-7', name: 'الألوميتال', order: 6 }],
  });
  assert.equal(st.groups[0].subtotal, 1000000);
  assert.deepEqual(st.rows.map((r) => r[0]), ['إجمالي البنود', 'الإجمالي النهائي', 'المحصَّل', 'صافي المستحق']);
  assert.ok(!/إشراف|نسبة|%/.test(statementText(st)));
});
