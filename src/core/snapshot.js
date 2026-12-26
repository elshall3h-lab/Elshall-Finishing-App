// تحقق كامل من بنية ملف النسخة الاحتياطية قبل مسح أو استبدال أي شيء.
// ملف تالف أو ناقص أو من برنامج تاني يُرفض هنا وبيانات محمد لا تُلمس.
// النسخ القديمة قبل مخازن Office ينقصها مخازن أحدث: الناقص يُعامل فارغًا،
// أما مخزن موجود بصيغة غلط أو مخزن غير معروف فيُرفض حتى لا تضيع بيانات بصمت.
import { STORES, TX_TYPES } from './schema.js';

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const fail = (msg) => { throw new Error('الملف مش نسخة صالحة لمشروعات التشطيب: ' + msg); };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function checkRecord(store, r) {
  if (!isObj(r)) fail(`سجل في «${store}» ليس كائنًا`);
  if (typeof r.id !== 'string' || !r.id.trim()) fail(`سجل في «${store}» بلا معرّف صحيح`);
  if (r.archived != null && typeof r.archived !== 'boolean') fail(`حالة أرشفة سجل في «${store}» غير صحيحة`);
  const str = (k) => { if (r[k] != null && typeof r[k] !== 'string') fail(`حقل «${k}» في «${store}» يجب أن يكون نصًا`); };
  const int = (k, min = null) => {
    if (r[k] == null) return;
    if (!Number.isInteger(r[k])) fail(`حقل «${k}» في «${store}» يجب أن يكون عددًا صحيحًا بالقروش`);
    if (min != null && r[k] < min) fail(`حقل «${k}» في «${store}» أصغر من المسموح`);
  };
  const date = (k) => { if (r[k] != null && r[k] !== '' && !DATE_RE.test(r[k])) fail(`تاريخ «${k}» في «${store}» غير صحيح`); };

  if (store === 'projects') {
    if (!String(r.name || '').trim()) fail('مشروع بلا اسم');
    str('client'); str('address'); str('status'); str('notes');
    date('startDate'); date('endDate'); int('budget', 0);
  } else if (store === 'items') {
    if (!String(r.name || '').trim()) fail('بند بلا اسم');
    if (r.order != null && !Number.isFinite(r.order)) fail('ترتيب بند غير صحيح');
  } else if (store === 'parties' || store === 'officeParties') {
    if (!String(r.name || '').trim()) fail('طرف بلا اسم');
    str('phone'); str('kind'); str('trade'); str('notes');
  } else if (store === 'officeEntries') {
    if (!r.officePartyId || typeof r.officePartyId !== 'string') fail('قيد Elshall Office بلا طرف');
    if (!['due', 'payment'].includes(r.kind)) fail('نوع قيد Elshall Office غير معروف');
    if (!Number.isInteger(r.amount) || r.amount <= 0) fail('مبلغ قيد Elshall Office غير صحيح');
    if (!DATE_RE.test(r.date || '')) fail('تاريخ قيد Elshall Office غير صحيح');
    str('method'); str('description');
  } else if (store === 'officeWorkItems') {
    if (!r.officePartyId || typeof r.officePartyId !== 'string') fail('تفصيلة شغل بلا طرف');
    if (!String(r.name || '').trim()) fail('تفصيلة شغل بلا اسم');
    if (!Number.isFinite(r.qty) || r.qty <= 0) fail('عدد تفصيلة الشغل غير صحيح');
    int('unitPrice', 0); int('total', 0);
    if (r.total !== Math.round(r.qty * r.unitPrice)) fail('إجمالي تفصيلة الشغل لا يطابق العدد × السعر');
    date('date'); str('note');
  } else if (store === 'transactions') {
    if (!TX_TYPES[r.type]) fail('حركة بنوع غير معروف');
    if (!r.projectId || typeof r.projectId !== 'string') fail('حركة بلا مشروع');
    if (!Number.isInteger(r.amount)) fail('مبلغ حركة ليس عددًا صحيحًا بالقروش');
    int('discount', 0); int('grossAmount', 0); int('unitPrice', 0);
    if (r.grossAmount != null && r.grossAmount - (r.discount || 0) !== r.amount) {
      fail('صافي حركة لا يطابق إجماليها ناقص خصمها');
    }
    if (r.qty != null && (!Number.isFinite(r.qty) || r.qty <= 0)) fail('كمية حركة غير صحيحة');
    date('date'); str('description'); str('itemId'); str('partyId'); str('itemName');
    str('paymentStatus'); str('paymentMethod'); str('notes'); str('attachmentId');
    if (r.attachmentIds != null &&
        (!Array.isArray(r.attachmentIds) || r.attachmentIds.some((x) => typeof x !== 'string'))) {
      fail('قائمة مرفقات حركة غير صحيحة');
    }
    if (r.details != null) {
      if (!Array.isArray(r.details)) fail('تفاصيل حركة ليست قائمة');
      for (const d of r.details) {
        if (!isObj(d)) fail('تفصيلة حركة ليست كائنًا');
        if (!Number.isInteger(d.amount)) fail('إجمالي تفصيلة حركة غير صحيح');
        if (d.qty != null && (!Number.isFinite(d.qty) || d.qty <= 0)) fail('كمية تفصيلة حركة غير صحيحة');
        if (d.unitPrice != null && (!Number.isInteger(d.unitPrice) || d.unitPrice < 0)) fail('سعر تفصيلة حركة غير صحيح');
        if (d.desc != null && typeof d.desc !== 'string') fail('بيان تفصيلة حركة غير صحيح');
      }
    }
  } else if (store === 'attachments') {
    str('name'); str('mime'); str('transactionId'); str('projectId'); str('officePartyId');
    if (r.dataUrl != null &&
        (typeof r.dataUrl !== 'string' || !/^data:[^;,]*;base64,[A-Za-z0-9+/=\s]+$/.test(r.dataUrl))) {
      fail('صورة مرفقة بصيغة تالفة');
    }
    // blob يعيش في الذاكرة بعد فك dataUrl وقبل الحفظ؛ في ملف JSON لا يظهر.
    if (r.blob != null && typeof r.blob !== 'object') fail('مرفق بصيغة تالفة');
  } else if (store === 'statements') {
    if (!r.projectId || typeof r.projectId !== 'string') fail('كشف مقفول بلا مشروع');
    if (!['final', 'estimate'].includes(r.kind) && r.kind != null) fail('نوع كشف مقفول غير معروف');
    if (!Number.isInteger(r.revision) || r.revision < 1) fail('رقم نسخة كشف مقفول غير صحيح');
    if (!isObj(r.summary)) fail('كشف مقفول بلا ملخص أرقام');
    for (const k of ['cost', 'collected', 'netDue', 'totalAfterProfit', 'clientTotal']) {
      if (r.summary[k] != null && !Number.isFinite(r.summary[k])) fail(`رقم «${k}» في كشف مقفول غير صحيح`);
    }
    if (r.lines != null && !Array.isArray(r.lines)) fail('سطور كشف مقفول ليست قائمة');
    if (r.project != null && !isObj(r.project)) fail('بيانات مشروع كشف مقفول تالفة');
    str('approvedAt');
  } else if (store === 'feeSettings' || store === 'estimates') {
    str('projectId');
  }
  // auditLog وmeta: المعرّف يكفي، قيمهما حرة الشكل.
}

export function validateSnapshot(snap) {
  if (!isObj(snap)) fail('الملف ليس نسخة احتياطية');
  if (snap.app !== 'finishing-app') fail('الملف ليس من برنامج التشطيبات');
  if (snap.version !== 1) fail('إصدار ملف النسخة غير مدعوم');
  if (!isObj(snap.data)) fail('لا توجد بيانات داخل الملف');
  for (const k of Object.keys(snap.data)) {
    if (!STORES[k]) fail(`مخزن غير معروف «${k}» — الملف من نسخة أحدث أو تالف`);
  }
  const counts = {};
  for (const store of Object.keys(STORES)) {
    const rows = snap.data[store];
    if (rows == null) { counts[store] = 0; continue; }
    if (!Array.isArray(rows)) fail(`مخزن «${store}» ليس قائمة`);
    const seen = new Set();
    for (const r of rows) {
      checkRecord(store, r);
      if (seen.has(r.id)) fail(`معرّف مكرر في «${store}»`);
      seen.add(r.id);
    }
    counts[store] = rows.length;
  }
  return counts;
}
