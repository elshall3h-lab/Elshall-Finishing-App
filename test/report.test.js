import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildInternalReport, reportText } from '../src/ui/report.js';

test('التقرير الداخلي: قسم مستقل لكل مشروع بلا إجمالي مجمّع، منفصل عن كشف العميل', () => {
  const rep = buildInternalReport({
    projects: [
      { name: 'شقة القبطان', byItem: [{ name: 'الألوميتال', amount: 42477000 }], cost: 42477000, collected: 1000000, netDue: 41477000 },
      { name: 'شقة الدهانات', byItem: [{ name: 'الدهانات', amount: 1000000 }], cost: 1000000, collected: 0, netDue: 1000000 },
    ],
    date: '2026-12-18',
  });
  assert.equal(rep.internal, true);
  assert.equal(rep.total, null); // لا إجمالي عام يجمع المشاريع
  const text = reportText(rep);
  assert.ok(text.includes('شقة القبطان') && text.includes('424,770.00'));
  assert.ok(text.includes('شقة الدهانات') && text.includes('10,000.00'));
  assert.ok(!text.includes('434,770.00')); // مجموع المشروعين لا يظهر أبدًا
  assert.ok(!/^الإجمالي:/m.test(text));
  assert.ok(text.includes('داخلي — لا يُرسل للعميل'));
  assert.ok(!/نسبة|ربح|%/.test(text));
});

test('سطر خصم المشروع في التقرير الداخلي يظهر في قسمه فقط لو فيه خصم', () => {
  const withD = buildInternalReport({
    projects: [{ name: 'مشروع ب', byItem: [{ name: 'الدهانات', amount: 9100000 }], discountTotal: 2500, cost: 9100000, collected: 0, netDue: 9100000 }],
    date: '2026-12-18',
  });
  assert.ok(reportText(withD).includes('إجمالي خصومات بنود المشروع'));
  assert.ok(reportText(withD).includes('25.00'));
  const noD = buildInternalReport({
    projects: [{ name: 'مشروع أ', byItem: [{ name: 'الألوميتال', amount: 9100000 }], discountTotal: 0, cost: 9100000, collected: 0, netDue: 9100000 }],
    date: '2026-12-18',
  });
  assert.ok(!reportText(noD).includes('خصم'));
});

test('التقرير الداخلي يعرض كميات بند المشروع بوحداتها داخل قسمه', () => {
  const rep = buildInternalReport({
    projects: [{ name: 'مشروع أ', byItem: [{ name: 'الأبواب', amount: 6250000, units: '5 قطعة، 5 عدد' }], cost: 6250000, collected: 0, netDue: 6250000 }],
    date: '2026-12-19',
  });
  assert.match(reportText(rep), /الأبواب \(5 قطعة، 5 عدد\): 62,500\.00 ج\.م/);
});

test('مشروع بلا حركات يظهر في التقرير بأصفاره منفصلًا', () => {
  const rep = buildInternalReport({
    projects: [{ name: 'مشروع 2 — عنوان فقط', byItem: [], cost: 0, collected: 0, netDue: 0 }],
    date: '2026-12-27',
  });
  const text = reportText(rep);
  assert.ok(text.includes('مشروع 2 — عنوان فقط'));
  assert.ok(text.includes('إجمالي تكلفة المشروع: 0.00 ج.م'));
  assert.ok(text.includes('صافي المستحق: 0.00 ج.م'));
});
