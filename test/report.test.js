import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildInternalReport, reportText } from '../src/ui/report.js';

test('التقرير الداخلي: كل بند وتكلفته، منفصل عن كشف العميل', () => {
  const rep = buildInternalReport({
    byItem: [{ name: 'الألوميتال', amount: 42477000 }, { name: 'الدهانات', amount: 1000000 }],
    byProject: [{ name: 'شقة القبطان', amount: 42477000 }],
    date: '2026-12-18',
  });
  assert.equal(rep.internal, true);
  assert.equal(rep.total, 43477000);
  const text = reportText(rep);
  assert.ok(text.includes('الألوميتال') && text.includes('424,770.00'));
  assert.ok(text.includes('داخلي — لا يُرسل للعميل'));
  assert.ok(!/نسبة|ربح|%/.test(text));
});

test('سطر الخصم في التقرير الداخلي يظهر فقط لو فيه خصم', () => {
  const withD = buildInternalReport({ byItem: [{ name: 'الألوميتال', amount: 9100000 }], discountTotal: 2500, date: '2026-12-18' });
  assert.ok(reportText(withD).includes('إجمالي الخصم'));
  assert.ok(reportText(withD).includes('25.00'));
  const noD = buildInternalReport({ byItem: [{ name: 'الألوميتال', amount: 9100000 }], discountTotal: 0, date: '2026-12-18' });
  assert.ok(!reportText(noD).includes('خصم'));
  assert.equal(noD.discountTotal, undefined);
});
