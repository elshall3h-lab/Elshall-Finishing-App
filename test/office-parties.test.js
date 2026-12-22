import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const app = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
test('بوابة حسابات المكتب إضافية وداخلية والدفعة لا تدخل كشف العميل', () => {
  assert.match(app, /tile\('#\/office-parties'/);
  assert.match(app, /route\(\/\^\\\/office-parties/);
  assert.match(app, /route\(\/\^\\\/office-party/);
  assert.match(app, /type: 'contractor_payment'/);
  assert.match(app, /internalOffice: true/); // عزل داخلي بلا كلام إرشادي على الشاشة
  assert.match(app, /tile\('#\/parties'/); // بوابة الأطراف الحالية باقية
  for (const x of ['مبلط','سباك','حداد','مورد خامات','مقاول','آخر دفعة','واتساب','اتصال','الباقي','↓','↑','office-sort-dir','بيان / ملاحظة الدفعة','officeKey','طرف / صنايعي جديد','party-form/\\$\\{p\\.id\\}\\?office=1','office-party/\\$\\{p\\.id\\}']) assert.match(app, new RegExp(x));
  assert.doesNotMatch(app, /الأكبر باقيًا|office-note/); // سهم الترتيب بدل اللفظ، وبلا كلام إرشادي على الشاشة
  for (const x of ['office-reports','حسب المهنة','حسب المشروع','باقي بلا دفعة من 30 يوم','دفعات الفترة','Elshall-Office.csv']) assert.match(app, new RegExp(x));
});

test('صور فواتير الطرف في الكارت فقط ولا تدخل كشف العميل', async () => {
  const { collectStatementDocuments } = await import('../src/ui/statement.js');
  for (const x of ['صور الفواتير','كاميرا الشال','تحميل','partyInvoice: true','internalOffice: true','partyInvoicesPdfBlob','لا تظهر ولا تُطبع مع كشف العميل']) assert.match(app, new RegExp(x));
  const tx = [{ id:'t1', type:'material', date:'2026-12-23', description:'خامات', attachmentIds:['a1','a2'] }];
  const atts = [{ id:'a1', name:'فاتورة عميل.jpg', mime:'image/jpeg' }, { id:'a2', name:'فاتورة طرف.jpg', mime:'image/jpeg', partyInvoice:true, internalOffice:true }];
  assert.deepEqual(collectStatementDocuments(tx, atts, []).map((d) => d.id), ['a1']);
});
