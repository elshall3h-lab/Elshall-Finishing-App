import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTransaction, visibleFields } from '../src/ui/txform.js';

const base = { projectId: 'p1', date: '2026-12-17' };

test('الحقول تظهر حسب النوع', () => {
  assert.deepEqual(visibleFields('petty'), ['desc', 'amount']);
  assert.ok(visibleFields('material').includes('qty'));
  assert.ok(!visibleFields('lump_sum').includes('qty'));
});

test('بالكمية: الإجمالي = الكمية × السعر', () => {
  const t = buildTransaction({ ...base, type: 'material', itemId: 'item-3', qty: '12', unitPrice: '2.5', partyId: 's1', pay: 'credit' });
  assert.equal(t.amount, 3000);
  assert.equal(t.paymentStatus, 'credit');
});

test('المقطوعية مبلغ فقط بلا كمية', () => {
  const t = buildTransaction({ ...base, type: 'lump_sum', amount: '١٬٥٠٠' });
  assert.equal(t.amount, 150000);
  assert.equal(t.qty, undefined);
});

test('النثريات مدفوعة وبند افتراضي', () => {
  const t = buildTransaction({ ...base, type: 'petty', amount: '50', desc: 'مواصلات' });
  assert.equal(t.paymentStatus, 'paid');
  assert.equal(t.itemId, 'item-17');
});

test('أخطاء واضحة', () => {
  assert.throws(() => buildTransaction({ ...base, type: 'petty' }), /المبلغ/);
  assert.throws(() => buildTransaction({ ...base, type: 'contractor_payment', amount: '10' }), /المورد/);
  assert.throws(() => buildTransaction({ ...base, type: 'material', qty: '1', unitPrice: '5', pay: 'credit' }), /آجلة/);
  assert.throws(() => buildTransaction({ type: 'petty', amount: '1' }), /المشروع/);
});
