import { TX_TYPES } from './schema.js';

const live = (t) => !t.archived;
const kindOf = (t) => TX_TYPES[t.type]?.kind;

// إجمالي المبلغ لحركة: الكمية × سعر الوحدة إن وُجدا، وإلا المبلغ المسجّل.
export function lineAmount(tx) {
  if (tx.qty != null && tx.unitPrice != null) {
    return Math.round(Number(tx.qty) * tx.unitPrice);
  }
  return tx.amount;
}

// ملخص مشروع: التكلفة، التحصيلات، أتعاب الإشراف، وصافي مستحق العميل.
export function projectSummary(transactions, feeSetting) {
  const txs = transactions.filter(live);
  const costs = txs.filter((t) => kindOf(t) === 'cost');
  const cost = costs.reduce((s, t) => s + t.amount, 0);
  const collected = txs
    .filter((t) => kindOf(t) === 'collection')
    .reduce((s, t) => s + t.amount, 0);
  const fee = computeFee(costs, feeSetting);
  const clientTotal = cost + fee.amount;
  return { cost, fee, clientTotal, collected, netDue: clientTotal - collected };
}

// أتعاب الإشراف تُحسب عند الطلب ولا تُخزَّن كحركة، فلا يمكن احتسابها مرتين.
// feeSetting: { mode: 'percent'|'fixed'|'none', percentBp, fixedAmount, excludedItemIds }
export function computeFee(costTxs, feeSetting) {
  const s = feeSetting || { mode: 'none' };
  if (s.mode === 'none' || s.exempt) return { amount: 0, base: 0, mode: 'none' };
  const excluded = new Set(s.excludedItemIds || []);
  const base = costTxs
    .filter((t) => !excluded.has(t.itemId))
    .reduce((sum, t) => sum + t.amount, 0);
  if (s.mode === 'fixed') return { amount: s.fixedAmount || 0, base, mode: 'fixed' };
  if (s.mode === 'percent') {
    const amount = Math.round((base * (s.percentBp || 0)) / 10000);
    return { amount, base, mode: 'percent', percentBp: s.percentBp };
  }
  throw new Error('نوع الأتعاب غير معروف');
}

// رصيد طرف: المستحق له − المدفوع له.
// المستحق = الحركات الآجلة المرتبطة به − التسويات (فروق الأسعار).
// حركة مدفوعة فوراً تدخل المستحق والمدفوع معاً فلا تؤثر في الرصيد.
export function partyLedger(transactions, partyId) {
  const txs = transactions.filter((t) => live(t) && t.partyId === partyId);
  let due = 0;
  let paid = 0;
  for (const t of txs) {
    const k = kindOf(t);
    if (k === 'cost') {
      due += t.amount;
      if (t.paymentStatus === 'paid') paid += t.amount;
    } else if (k === 'payment') {
      paid += t.amount;
    } else if (k === 'adjustment') {
      due -= t.amount;
    }
  }
  return { due, paid, balance: due - paid };
}

// ترحيل حركة إلى بند آخر: يغيّر البند فقط ولا يمس المبلغ.
export function reclassify(tx, newItemId) {
  if (kindOf(tx) !== 'cost') throw new Error('الترحيل بين البنود للتكاليف فقط');
  return { ...tx, itemId: newItemId };
}

// لقطة كشف معتمد: نسخة ثابتة من الأرقام وقت الاعتماد.
export function buildStatementSnapshot({ project, transactions, feeSetting, kind, revision, now }) {
  const summary = projectSummary(transactions, feeSetting);
  return {
    projectId: project.id,
    kind,
    revision,
    approvedAt: now,
    summary,
    lines: transactions.filter(live).map((t) => ({ ...t })),
  };
}
