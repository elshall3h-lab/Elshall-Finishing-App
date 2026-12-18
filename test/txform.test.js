import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTransaction, visibleFields } from '../src/ui/txform.js';

const base = { projectId: 'p1', date: '2026-12-17' };

test('الحقول تظهر حسب النوع', () => {
  assert.deepEqual(visibleFields('petty'), ['desc', 'amount']);
  assert.ok(visibleFields('material').includes('details'));
  assert.ok(visibleFields('lump_sum').includes('details'));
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

test('تفاصيل البند: بيان ومتر وسعر وإجمالي تلقائي، وأكثر من تفصيلة', () => {
  const t = buildTransaction({ ...base, type: 'supply_install', itemId: 'item-7', pay: 'paid',
    details: [
      { desc: 'المطبخ', qty: '3', price: '4000' },
      { desc: 'الحمام', qty: '١٫٥', price: '4000', total: '5500' },
    ] });
  assert.equal(t.details[0].amount, 1200000);
  assert.equal(t.details[1].amount, 550000); // إجمالي معدَّل يدويًا يُحترم
  assert.equal(t.amount, 1750000);
  assert.equal(t.qty, undefined);
});

test('تفصيلة بسعر فقط، وبند بسعر فقط دون تفاصيل', () => {
  const a = buildTransaction({ ...base, type: 'supply_install', details: [{ desc: 'شباك', total: '8000' }] });
  assert.equal(a.amount, 800000);
  const b = buildTransaction({ ...base, type: 'supply_install', amount: '20000' });
  assert.equal(b.amount, 2000000);
  assert.equal(b.details, undefined);
});

test('تفصيلة ناقصة تُرفض برسالة واضحة', () => {
  assert.throws(() => buildTransaction({ ...base, type: 'material', details: [{ desc: 'المطبخ', qty: '3' }] }), /تفصيلة/);
  assert.throws(() => buildTransaction({ ...base, type: 'material' }), /السعر/);
});

test('خانة الخصم: بند 91025 وخصم 25 يبقى الصافي 91000', () => {
  const t = buildTransaction({ ...base, type: 'supply_install', itemId: 'item-7', amount: '91025', discount: '25', partyId: 's1', pay: 'credit' });
  assert.equal(t.grossAmount, 9102500);
  assert.equal(t.discount, 2500);
  assert.equal(t.amount, 9100000);
  const d = buildTransaction({ ...base, type: 'supply_install', discount: '٢٥',
    details: [{ desc: 'المطبخ', total: '91025' }] });
  assert.equal(d.amount, 9100000);
});

test('خصم صفر أو فاضي: لا يُحفظ ولا يظهر', () => {
  for (const discount of ['', '0', undefined]) {
    const t = buildTransaction({ ...base, type: 'lump_sum', amount: '1000', discount });
    assert.equal(t.discount, undefined);
    assert.equal(t.amount, 100000);
    assert.equal(t.grossAmount, 100000);
  }
});

test('خصم أكبر من البند أو غير صحيح يُرفض', () => {
  assert.throws(() => buildTransaction({ ...base, type: 'lump_sum', amount: '100', discount: '101' }), /أكبر/);
  assert.throws(() => buildTransaction({ ...base, type: 'lump_sum', amount: '100', discount: 'abc' }), /الخصم/);
  assert.throws(() => buildTransaction({ ...base, type: 'lump_sum', amount: '100', discount: '-5' }), /الخصم/);
});
