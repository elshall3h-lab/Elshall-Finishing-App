// منطق نموذج الحركة (بدون واجهة) حتى يمكن اختباره.
import { TX_TYPES } from '../core/schema.js';
import { toPiasters, normalizeDigits } from '../core/money.js';

export const visibleFields = (type) => TX_TYPES[type]?.fields ?? [];

const money = (x) => { try { return toPiasters(x || ''); } catch { return 0; } };
const num = (x) => {
  if (x == null || String(x).trim() === '') return NaN;
  return Number(normalizeDigits(x));
};
const hasDetails = (type) => visibleFields(type).includes('details');

// تفصيلة واحدة داخل البند: بيان (مثل المطبخ) + كام متر + سعر المتر + إجمالي.
// الإجمالي يتحسب تلقائيًا (متر × سعر) لكنه قابل للتعديل اليدوي فيُحترم كما كُتب.
export function buildDetail(line) {
  const desc = (line.desc || '').trim();
  const qty = num(line.qty);
  const unit = line.price != null && String(line.price).trim() !== '' ? money(line.price) : 0;
  const totalGiven = line.total != null && String(line.total).trim() !== '';
  if (line.qty != null && String(line.qty).trim() !== '' && !(qty > 0)) throw new Error('أدخل عدد الأمتار صحيحًا');
  if (line.price != null && String(line.price).trim() !== '' && !(unit > 0)) throw new Error('أدخل سعر المتر صحيحًا');
  let amount;
  if (totalGiven) {
    amount = money(line.total);
    if (!(amount > 0)) throw new Error('أدخل إجمالي التفصيلة صحيحًا');
  } else if (qty > 0 && unit > 0) {
    amount = Math.round(qty * unit);
  } else {
    throw new Error('كل تفصيلة تحتاج إجماليًا، أو عدد أمتار وسعر متر');
  }
  const d = { desc, amount };
  if (qty > 0) d.qty = qty;
  if (unit > 0) d.unitPrice = unit;
  return d;
}

const lineHasContent = (l) => [l?.desc, l?.qty, l?.price, l?.total].some((x) => x != null && String(x).trim() !== '');

// يحوّل قيم النموذج إلى حركة جاهزة للحفظ، أو يرمي خطأ عربياً واضحاً.
export function buildTransaction(v) {
  const def = TX_TYPES[v.type];
  if (!def) throw new Error('اختر نوع الحركة');
  if (!v.projectId) throw new Error('اختر المشروع');
  if (!v.date) throw new Error('أدخل التاريخ');
  const f = visibleFields(v.type);
  const tx = { id: v.id, projectId: v.projectId, date: v.date, type: v.type };

  if (f.includes('desc')) tx.description = (v.desc || '').trim();
  if (f.includes('item')) tx.itemId = v.itemId || undefined;
  if (v.type === 'petty') tx.itemId = v.itemId || 'item-17';
  if (v.notes) tx.notes = v.notes.trim();

  const lines = (v.details || []).filter(lineHasContent);
  let gross;
  if (hasDetails(v.type) && lines.length) {
    // تفاصيل داخل البند: إجمالي الحركة = مجموع إجماليات التفاصيل.
    tx.details = lines.map(buildDetail);
    gross = tx.details.reduce((s, d) => s + d.amount, 0);
  } else if (v.qty != null && String(v.qty).trim() !== '' && v.unitPrice != null && String(v.unitPrice).trim() !== '') {
    // توافق خلفي: حركات قديمة بكمية وسعر وحدة بلا تفاصيل.
    const qty = num(v.qty);
    if (!(qty > 0)) throw new Error('أدخل الكمية');
    const unit = money(v.unitPrice);
    if (!(unit > 0)) throw new Error('أدخل سعر الوحدة');
    tx.qty = qty;
    tx.unitPrice = unit;
    gross = Math.round(qty * unit);
  } else {
    // سعر فقط دون تفاصيل.
    const amount = money(v.amount);
    if (!(amount > 0)) throw new Error(hasDetails(v.type) ? 'أدخل السعر، أو أضف تفاصيل البند' : 'أدخل المبلغ');
    gross = amount;
  }

  // خانة الخصم: مبلغ يُخصم من إجمالي البند ويظهر الصافي.
  // لو الخصم صفر أو فاضي لا يُحفظ ولا يظهر أي سطر خصم في أي مكان.
  let discount = 0;
  if (f.includes('discount') && v.discount != null && String(v.discount).trim() !== '') {
    try { discount = toPiasters(v.discount); } catch { throw new Error('أدخل الخصم صحيحًا'); }
    if (!(discount >= 0)) throw new Error('أدخل الخصم صحيحًا');
    if (discount > gross) throw new Error('الخصم أكبر من إجمالي البند');
  }
  tx.grossAmount = gross;
  if (discount > 0) tx.discount = discount;
  tx.amount = gross - discount;

  if (f.includes('party')) {
    if (['contractor_payment', 'supplier_adjustment'].includes(v.type) && !v.partyId) {
      throw new Error('اختر المورد أو المقاول');
    }
    if (v.partyId) tx.partyId = v.partyId;
  }
  if (def.kind === 'cost') {
    tx.paymentStatus = f.includes('pay') ? (v.pay || 'paid') : 'paid';
    if (tx.paymentStatus === 'credit' && !tx.partyId) throw new Error('الحركة الآجلة تحتاج مورداً أو مقاولاً');
  }
  if (v.method) tx.paymentMethod = v.method;
  if (v.attachmentId) tx.attachmentId = v.attachmentId;
  return tx;
}
