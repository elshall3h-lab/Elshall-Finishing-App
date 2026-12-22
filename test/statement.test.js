import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildClientStatement, statementText, statementShareText, collectStatementDocuments } from '../src/ui/statement.js';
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

test('الخصم يظهر للعميل في الكشف بالسالب، والإجمالي بالصافي', () => {
  const txs = [{ type: 'supply_install', grossAmount: 9102500, discount: 2500, amount: 9100000, partyId: 'sup1' }];
  const st = buildClientStatement({ name: 'شقة القبطان' }, finalStatementSummary(txs, 0), { date: '2026-12-18', draft: true });
  assert.deepEqual(st.rows, [
    ['إجمالي البنود قبل الخصم', 9102500],
    ['إجمالي خصومات البنود', -2500],
    ['إجمالي البنود بعد الخصم', 9100000],
    ['الإجمالي النهائي', 9100000],
    ['المحصَّل', 0],
    ['صافي المستحق', 9100000],
  ]);
  const text = statementText(st);
  assert.match(text, /إجمالي خصومات البنود: -25\.00 ج\.م/);
  assert.ok(!/مورد|ربح|sup1/.test(text));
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
    // التفاصيل قبل الخصم، ومجموع البند بعد الخصم = قبله − خصمه.
    assert.equal(group.rows.reduce((s, r) => s + r.amount, 0), group.grossSubtotal);
    assert.equal(group.subtotal, group.grossSubtotal - group.discount);
  }
  assert.equal(st.groups[0].grossSubtotal, 9102500);
  assert.equal(st.groups[0].discount, 2500);
  assert.equal(st.groups[0].subtotal, 9100000);
  assert.equal(st.groups[1].discount, 0);
  assert.equal(st.groups.reduce((s, g) => s + g.subtotal, 0), sum.cost);
  // نسبة الإشراف على الصافي بعد الخصم، لا على الإجمالي قبله.
  assert.equal(sum.profit.amount, Math.round(sum.cost * 1000 / 10000));
  assert.deepEqual(st.rows.map((r) => r[1]),
    [sum.cost + 2500, -2500, sum.cost, sum.profit.amount, sum.totalAfterProfit, 2100000, sum.netDue]);
  assert.equal(st.rows[3][0], 'نسبة إشراف المكتب (10%)');

  const text = statementText(st);
  assert.match(text, /الألوميتال[\s\S]*المطبخ \| 3 متر \|/);
  assert.match(text, /مجموع الألوميتال قبل الخصم: 91,025\.00 ج\.م/);
  assert.match(text, /خصم الألوميتال: -25\.00 ج\.م/);
  assert.match(text, /مجموع الألوميتال بعد الخصم: 91,000\.00 ج\.م/);
  assert.match(text, /مجموع الدهانات:/);
  assert.ok(!/خصم الدهانات/.test(text)); // بند بلا خصم: لا سطر خصم له
  assert.match(text, /إجمالي البنود قبل الخصم:/);
  assert.match(text, /إجمالي خصومات البنود: -25\.00 ج\.م/);
  assert.match(text, /إجمالي البنود بعد الخصم:/);
  assert.match(text, /نسبة إشراف المكتب \(10%\):/);
  assert.ok(!/مورد|ربح|أرباح|sup-secret/.test(text));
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

test('كشف العميل: أبواب بالقطعة تظهر «عدد قطعة» والقديم يفضل مترًا والمقطوعية بسعر فقط', () => {
  const items = [{ id: 'item-doors', name: 'الأبواب', order: 1 }, { id: 'item-7', name: 'الألوميتال', order: 2 }];
  const txs = [
    { type: 'supply_install', itemId: 'item-doors', amount: 7050000,
      details: [
        { desc: 'باب غرفة', unit: 'piece', qty: 5, unitPrice: 1200000, amount: 6000000 },
        { desc: 'مقابض', unit: 'count', qty: 5, unitPrice: 50000, amount: 250000 },
        { desc: 'تركيب وتشطيب', unit: 'lump', amount: 800000 },
      ] },
    { type: 'supply_install', itemId: 'item-7', amount: 1200000,
      details: [{ desc: 'المطبخ', qty: 3, unitPrice: 400000, amount: 1200000 }] },
  ];
  const st = buildClientStatement({ name: 'شقة القبطان' }, finalStatementSummary(txs, 0),
    { date: '2026-12-19', draft: true, transactions: txs, items });
  assert.deepEqual(st.groups[0].rows.map((r) => [r.unit, r.qty]), [['piece', 5], ['count', 5], ['lump', null]]);
  assert.equal(st.groups[1].rows[0].unit, 'meter');
  const text = statementText(st);
  assert.match(text, /البيان \| الكمية \| السعر \| الإجمالي/);
  assert.match(text, /باب غرفة \| 5 قطعة \| 12,000\.00 ج\.م \| 60,000\.00 ج\.م/);
  assert.match(text, /مقابض \| 5 عدد \|/);
  assert.match(text, /تركيب وتشطيب \| مقطوعية \| — \| 8,000\.00 ج\.م/);
  assert.match(text, /المطبخ \| 3 متر \|/);
  assert.ok(!/كام متر/.test(text));
});


test('مشاركة PDF وواتساب: ملف فقط مع سطر تعريفي واحد بالمكتب والمشروع', () => {
  const txs = [{ type: 'material', description: 'باب', amount: 100000 }];
  const st = buildClientStatement({ name: 'شقه القبطان', client: 'القبطان' },
    finalStatementSummary(txs, 0), { date: '2026-12-19', draft: true, transactions: txs });
  const share = statementShareText(st);
  assert.equal(share, 'مكتب الشال للتشطيبات المعمارية — مشروع شقه القبطان');
  assert.ok(!share.includes('\n'));
  assert.ok(!/البيان|الإجمالي|ج\.م|القبطان:|التاريخ/.test(share.replace('شقه القبطان', '')));
});


test('خصم تسوية الحساب يظهر للعميل بعد الإشراف ويسوّي المبلغ الصغير المتبقي', () => {
  const txs = [
    { type: 'supply_install', grossAmount: 9102500, discount: 2500, amount: 9100000 },
    { type: 'labor', amount: 7200000 },
    { type: 'client_collection', amount: 17925000 },
  ];
  // صافي البنود 163,000 + إشراف 10% = 179,300، محصَّل 179,250، متبقٍّ 50.
  const sum = finalStatementSummary(txs, 1000, 5000);
  assert.equal(sum.totalBeforeSettlement, 17930000);
  assert.equal(sum.settlementDiscount, 5000);
  assert.equal(sum.totalAfterProfit, 17925000);
  assert.equal(sum.netDueBeforeSettlement, 5000);
  assert.equal(sum.netDue, 0);
  const st = buildClientStatement({ name: 'شقة القبطان' }, sum, { date: '2026-12-21', draft: true, transactions: txs });
  assert.deepEqual(st.rows, [
    ['إجمالي البنود قبل الخصم', 16302500],
    ['إجمالي خصومات البنود', -2500],
    ['إجمالي البنود بعد الخصم', 16300000],
    ['نسبة إشراف المكتب (10%)', 1630000],
    ['الإجمالي قبل خصم التسوية', 17930000],
    ['خصم تسوية الحساب', -5000],
    ['الإجمالي النهائي', 17925000],
    ['المحصَّل', 17925000],
    ['صافي المستحق', 0],
  ]);
  const text = statementText(st);
  assert.match(text, /خصم تسوية الحساب: -50\.00 ج\.م/);
  assert.match(text, /صافي المستحق: 0\.00 ج\.م/);
  // صفر يخفي سطري التسوية، وأكبر من المستحق أو سالب يُرفض.
  const zero = buildClientStatement({ name: 'شقة' }, finalStatementSummary(txs, 1000, 0), { draft: true, transactions: txs });
  assert.ok(!zero.rows.some(([k]) => k.includes('تسوية')));
  assert.throws(() => finalStatementSummary(txs, 1000, 5001), /أكبر من صافي المستحق/);
  assert.throws(() => finalStatementSummary(txs, 1000, -1), /خصم تسوية/);
  assert.throws(() => finalStatementSummary(txs, 1000, 10.5), /خصم تسوية/);
});

test('مستندات الكشف: مرفقات حركات التكلفة فقط، بلا تكرار، والمصححة بدل الأصل', () => {
  const txs = [
    { id: 't2', type: 'supply_install', itemId: 'i1', description: 'ألوميتال', date: '2026-12-20', attachmentIds: ['a-pdf'] },
    { id: 't1', type: 'supply_install', itemId: 'i1', description: 'ألوميتال', date: '2026-12-19', attachmentId: 'a-orig', attachmentIds: ['a-orig', 'a-corr'] },
    { id: 't3', type: 'client_collection', date: '2026-12-20', attachmentIds: ['a-client'] },
    { id: 't4', type: 'supply_install', archived: true, date: '2026-12-18', attachmentIds: ['a-arch'] },
  ];
  const atts = [
    { id: 'a-orig', name: 'فاتورة-أصل.jpg', mime: 'image/jpeg', blob: {} },
    { id: 'a-corr', name: 'فاتورة-مصححة.webp', mime: 'image/webp', blob: {} },
    { id: 'a-pdf', name: 'فاتورة.pdf', mime: 'application/pdf', blob: {} },
    { id: 'a-client', name: 'إيصال.jpg', mime: 'image/jpeg', blob: {} },
    { id: 'a-arch', name: 'قديم.jpg', mime: 'image/jpeg', blob: {} },
  ];
  const docs = collectStatementDocuments(txs, atts, [{ id: 'i1', name: 'ألوميتال' }]);
  assert.deepEqual(docs.map((d) => [d.id, d.kind]), [['a-corr', 'image'], ['a-pdf', 'pdf']]);
  assert.match(docs[0].caption, /ألوميتال/);
});
