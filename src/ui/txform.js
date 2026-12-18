// منطق نموذج الحركة (بدون واجهة) حتى يمكن اختباره.
import { TX_TYPES } from '../core/schema.js';
import { toPiasters } from '../core/money.js';

export const visibleFields = (type) => TX_TYPES[type]?.fields ?? [];

const money = (x) => { try { return toPiasters(x || ''); } catch { return 0; } };

const hasQty = (type) => visibleFields(type).includes('qty');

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

  if (hasQty(v.type)) {
    const qty = Number(String(v.qty).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
    if (!(qty > 0)) throw new Error('أدخل الكمية');
    const unit = money(v.unitPrice);
    if (!(unit > 0)) throw new Error('أدخل سعر الوحدة');
    tx.qty = qty;
    tx.unitPrice = unit;
    tx.amount = Math.round(qty * unit);
  } else {
    const amount = money(v.amount);
    if (!(amount > 0)) throw new Error('أدخل المبلغ');
    tx.amount = amount;
  }

  if (f.includes('party')) {
    if (['contractor_payment', 'supplier_adjustment'].includes(v.type) && !v.partyId) {
      throw new Error('اختر المورد أو المقاول');
    }
    if (v.partyId) tx.partyId = v.partyId;
  }
  if (def.kind === 'cost') {
    // النثريات تُدفع فوراً دائماً. غير ذلك يُحدَّد مدفوع أو آجل.
    tx.paymentStatus = f.includes('pay') ? (v.pay || 'paid') : 'paid';
    if (tx.paymentStatus === 'credit' && !tx.partyId) throw new Error('الحركة الآجلة تحتاج مورداً أو مقاولاً');
  }
  if (v.method) tx.paymentMethod = v.method;
  if (v.attachmentId) tx.attachmentId = v.attachmentId;
  return tx;
}
