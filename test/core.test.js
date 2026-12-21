// اختبارات تحقق من القواعد. الأرقام هنا أمثلة اختبار فقط وليست بيانات حقيقية.
import test from 'node:test';
import assert from 'node:assert/strict';
import { toPiasters, formatEGP } from '../src/core/money.js';
import { projectSummary, partyLedger, computeFee, finalStatementSummary } from '../src/core/calc.js';
import { Repo } from '../src/db/repo.js';
import { MemoryAdapter } from '../src/db/memory-adapter.js';

const mk = async () => {
  const backups = [];
  const repo = new Repo(new MemoryAdapter(), { onBackup: (b) => backups.push(b) });
  await repo.init();
  await repo.put('projects', { id: 'p1', name: 'مشروع اختبار' });
  return { repo, backups };
};
const tx = (o) => ({ projectId: 'p1', date: '2026-12-17', ...o });

test('المبالغ: تحويل القروش والأرقام العربية', () => {
  assert.equal(toPiasters('١٢٣٫٥٠'), 12350);
  assert.equal(toPiasters('1,000'), 100000);
  assert.equal(toPiasters(0.1 + 0.2), 30);
  assert.throws(() => toPiasters('abc'));
  assert.ok(formatEGP(12350).includes('ج.م'));
});

test('الأتعاب نسبة من كل التكاليف بما فيها النثريات، وتُحسب مرة واحدة', async () => {
  const { repo } = await mk();
  await repo.put('transactions', tx({ id: 't1', type: 'material', itemId: 'item-1', amount: 1000000 }));
  await repo.put('transactions', tx({ id: 't2', type: 'petty', itemId: 'item-17', amount: 50000 }));
  await repo.put('feeSettings', { id: 'f1', projectId: 'p1', mode: 'percent', percentBp: 1000 });
  const txs = await repo.list('transactions');
  const fee = (await repo.list('feeSettings'))[0];
  const a = projectSummary(txs, fee);
  const b = projectSummary(txs, fee); // إعادة الحساب لا تضاعفها
  assert.equal(a.cost, 1050000);
  assert.equal(a.fee.amount, 105000);
  assert.deepEqual(a, b);
});

test('الإعفاء والمبلغ الثابت واستثناء بند', () => {
  const costs = [{ amount: 100000, itemId: 'a' }, { amount: 50000, itemId: 'b' }];
  assert.equal(computeFee(costs, { mode: 'none' }).amount, 0);
  assert.equal(computeFee(costs, { mode: 'percent', percentBp: 1000, exempt: true }).amount, 0);
  assert.equal(computeFee(costs, { mode: 'fixed', fixedAmount: 7777 }).amount, 7777);
  assert.equal(computeFee(costs, { mode: 'percent', percentBp: 1000, excludedItemIds: ['b'] }).amount, 10000);
});

test('رصيد المورد: الدفعة تخصم ولا تدخل التكلفة، وفرق السعر في حسابه فقط', async () => {
  const { repo } = await mk();
  await repo.put('parties', { id: 's1', name: 'مورد اختبار', kind: 'supplier' });
  await repo.put('transactions', tx({ id: 't1', type: 'material', amount: 100000, partyId: 's1', paymentStatus: 'credit' }));
  await repo.put('transactions', tx({ id: 't2', type: 'contractor_payment', amount: 60000, partyId: 's1' }));
  await repo.put('transactions', tx({ id: 't3', type: 'supplier_adjustment', amount: 5000, partyId: 's1' }));
  const txs = await repo.list('transactions');
  const led = partyLedger(txs, 's1');
  assert.deepEqual(led, { due: 95000, paid: 60000, balance: 35000 });
  assert.equal(projectSummary(txs, null).cost, 100000); // الدفعة والتسوية خارج التكلفة
});

test('حركة مدفوعة فوراً لا تغيّر رصيد الطرف', async () => {
  const { repo } = await mk();
  await repo.put('transactions', tx({ id: 't1', type: 'labor', amount: 20000, partyId: 'c1', paymentStatus: 'paid' }));
  assert.equal(partyLedger(await repo.list('transactions'), 'c1').balance, 0);
});

test('منع التكرار: نفس المعرّف لا يسجَّل مرتين', async () => {
  const { repo } = await mk();
  const rec = tx({ id: 'dup', type: 'petty', amount: 1000 });
  await repo.put('transactions', rec);
  await repo.put('transactions', rec);
  assert.equal((await repo.list('transactions')).length, 1);
  const log = (await repo.list('auditLog')).filter((l) => l.recordId === 'dup');
  assert.equal(log.length, 1);
});

test('لا حذف نهائي، والأرشفة تُسجَّل، والتحصيل لا يدخل التكلفة', async () => {
  const { repo } = await mk();
  await repo.put('transactions', tx({ id: 't1', type: 'petty', amount: 1000 }));
  await repo.put('transactions', tx({ id: 'c1', type: 'client_collection', amount: 400 }));
  await repo.archive('transactions', 't1');
  assert.equal((await repo.list('transactions')).length, 2);
  const s = projectSummary(await repo.list('transactions'), null);
  assert.equal(s.cost, 0);
  assert.equal(s.netDue, -400);
});

test('الترحيل يتطلب تأكيداً، ويغيّر البند فقط، ويأخذ نسخة احتياطية', async () => {
  const { repo, backups } = await mk();
  await repo.put('transactions', tx({ id: 't1', type: 'petty', itemId: 'item-17', amount: 5000 }));
  await assert.rejects(() => repo.reclassifyTransaction('t1', 'item-5', false));
  const r = await repo.reclassifyTransaction('t1', 'item-5', true);
  assert.equal(r.itemId, 'item-5');
  assert.equal(r.amount, 5000);
  assert.equal(backups.at(-1).reason, 'before-reclassify');
});

test('الكشف المعتمد ثابت، والنسخة الجديدة برقم تعديل أعلى', async () => {
  const { repo } = await mk();
  await repo.put('transactions', tx({ id: 't1', type: 'material', itemId: 'item-1', amount: 100000 }));
  await repo.put('feeSettings', { id: 'f1', projectId: 'p1', mode: 'percent', percentBp: 1000 });
  await assert.rejects(() => repo.approveStatement('p1', 'client', false));
  const s1 = await repo.approveStatement('p1', 'client', true);
  await repo.reclassifyTransaction('t1', 'item-2', true);
  const stored = await repo.get('statements', s1.id);
  assert.equal(stored.lines[0].itemId, 'item-1'); // اللقطة لم تتغير
  const s2 = await repo.approveStatement('p1', 'client', true);
  assert.equal(s2.revision, 2);
  assert.equal(s2.summary.fee.amount, 10000);
  await assert.rejects(() => repo.put('statements', { ...s1, revision: 9 }));
});

test('الاستعادة تتطلب تأكيداً وتحفظ نسخة قبلها', async () => {
  const { repo, backups } = await mk();
  await repo.put('transactions', tx({ id: 't1', type: 'petty', amount: 1000 }));
  const snap = await repo.exportAll();
  await repo.put('transactions', tx({ id: 't2', type: 'petty', amount: 2000 }));
  await assert.rejects(() => repo.restore(snap, false));
  await repo.restore(snap, true);
  assert.equal((await repo.list('transactions')).length, 1);
  assert.equal(backups.at(-1).reason, 'before-restore');
});

test('رفض الحركات غير الصالحة', async () => {
  const { repo } = await mk();
  await assert.rejects(() => repo.put('transactions', { id: 'x', type: 'petty', amount: 10.5, projectId: 'p1' }));
  await assert.rejects(() => repo.put('transactions', { id: 'y', type: 'petty', amount: 100 }));
  await assert.rejects(() => repo.put('transactions', { id: 'z', type: 'nope', amount: 100, projectId: 'p1' }));
});

test('الكشف النهائي: النسبة تُضاف على الإجمالي عند القفل فقط', async () => {
  const { repo } = await mk();
  await repo.put('transactions', tx({ id: 't1', type: 'supply_install', itemId: 'item-7', amount: 1000000,
    details: [{ desc: 'المطبخ', qty: 3, unitPrice: 300000, amount: 900000 }, { desc: 'الحمام', amount: 100000 }] }));
  await repo.put('transactions', tx({ id: 'c1', type: 'client_collection', amount: 400000 }));
  const txs = await repo.list('transactions');
  // الشاشة العادية: إجمالي بلا أي نسبة مضافة
  assert.equal(projectSummary(txs, null).clientTotal, 1000000);
  const fin = finalStatementSummary(txs, 1000); // 10%
  assert.equal(fin.cost, 1000000);
  assert.equal(fin.totalAfterProfit, 1100000);
  assert.equal(fin.netDue, 700000);
  assert.throws(() => finalStatementSummary(txs, null), /نسبة/);
  const closed = await repo.approveStatement('p1', 'final', true, 1000, 5000);
  assert.equal(closed.summary.settlementDiscount, 5000);
  assert.equal(closed.summary.totalBeforeSettlement, 1100000);
  assert.equal(closed.summary.totalAfterProfit, 1095000);
  assert.equal(closed.summary.netDue, 695000);
  assert.equal(closed.summary.profit.percentBp, 1000);
  assert.equal(closed.lines.find((l) => l.id === 't1').itemName, 'الألوميتال');
});

test('الخصم يدخل حساب المشروع وحساب الطرف بالصافي، والقديم بلا خصم كما هو', async () => {
  const { repo } = await mk();
  await repo.put('transactions', tx({ id: 't1', type: 'supply_install', itemId: 'item-7',
    grossAmount: 9102500, discount: 2500, amount: 9100000, partyId: 's1', paymentStatus: 'credit' }));
  await repo.put('transactions', tx({ id: 't2', type: 'material', itemId: 'item-1', amount: 100000 }));
  const txs = await repo.list('transactions');
  const s = projectSummary(txs, null);
  assert.equal(s.cost, 9200000);
  assert.equal(s.discountTotal, 2500);
  assert.deepEqual(partyLedger(txs, 's1'), { due: 9100000, paid: 0, balance: 9100000 });
  const fin = finalStatementSummary(txs, 1000);
  assert.equal(fin.cost, 9200000);
  assert.equal(fin.totalAfterProfit, 10120000);
  await assert.rejects(() => repo.put('transactions',
    tx({ id: 'bad', type: 'material', grossAmount: 1000, discount: 100, amount: 1000 })), /الصافي/);
});

test('حذف بوابة فاضية، وحماية بوابة فيها حركات أو تفاصيل', async () => {
  const { repo, backups } = await mk();
  const wrong = await repo.put('items', { name: 'الوميتاال', order: 99, archived: false });
  await assert.rejects(() => repo.deleteEmptyItem(wrong.id, false), /تأكيد/);
  await repo.deleteEmptyItem(wrong.id, true);
  assert.equal(await repo.get('items', wrong.id), undefined);
  assert.ok(backups.length > 0);
  await repo.put('transactions', tx({ id: 't9', type: 'material', itemId: 'item-1', amount: 1000,
    details: [{ desc: 'قطاع', qty: 2, unitPrice: 500, amount: 1000 }] }));
  await assert.rejects(() => repo.deleteEmptyItem('item-1', true), /لا يمكن حذف.*1 حركة.*بتفاصيل/);
  assert.ok(await repo.get('items', 'item-1'));
});
