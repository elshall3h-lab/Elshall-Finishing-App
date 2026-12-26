import { TX_TYPES } from './schema.js';

const live = (t) => !t.archived;
const kindOf = (t) => TX_TYPES[t.type]?.kind;

// خصم البند: مبلغ نزّله المستخدم من المورد/الصنايعي/المقاول (مثال: بند
// 91,025 وخصم 25 فيبقى الصافي 91,000). amount هو الصافي بعد الخصم دائمًا،
// وgrossAmount هو الإجمالي قبل الخصم. الحركات القديمة بلا خصم: الصافي = amount.
export const txDiscount = (tx) =>
  Number.isInteger(tx?.discount) && tx.discount > 0 ? tx.discount : 0;
export const txGross = (tx) =>
  Number.isInteger(tx?.grossAmount) ? tx.grossAmount : (tx?.amount || 0) + txDiscount(tx);
export const txNet = (tx) => txGross(tx) - txDiscount(tx);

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
  const cost = costs.reduce((s, t) => s + txNet(t), 0);
  const discountTotal = costs.reduce((s, t) => s + txDiscount(t), 0);
  const collected = txs
    .filter((t) => kindOf(t) === 'collection')
    .reduce((s, t) => s + t.amount, 0);
  const fee = computeFee(costs, feeSetting);
  const clientTotal = cost + fee.amount;
  return { cost, discountTotal, fee, clientTotal, collected, netDue: clientTotal - collected };
}

// أتعاب الإشراف تُحسب عند الطلب ولا تُخزَّن كحركة، فلا يمكن احتسابها مرتين.
// feeSetting: { mode: 'percent'|'fixed'|'none', percentBp, fixedAmount, excludedItemIds }
export function computeFee(costTxs, feeSetting) {
  const s = feeSetting || { mode: 'none' };
  if (s.mode === 'none' || s.exempt) return { amount: 0, base: 0, mode: 'none' };
  const excluded = new Set(s.excludedItemIds || []);
  const base = costTxs
    .filter((t) => !excluded.has(t.itemId))
    .reduce((sum, t) => sum + txNet(t), 0);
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
      // المستحق على الطرف هو الصافي بعد خصمه، لا الإجمالي قبل الخصم.
      due += txNet(t);
      if (t.paymentStatus === 'paid') paid += txNet(t);
    } else if (k === 'payment') {
      paid += t.amount;
    } else if (k === 'adjustment') {
      due -= t.amount;
    }
  }
  return { due, paid, balance: due - paid };
}

// إجمالي تفاصيل شغل طرف واحد لشاشتها المنفصلة فقط.
export function officeWorkTotal(items, officePartyId) {
  let total = 0;
  for (const x of items || []) {
    if (!live(x) || x.officePartyId !== officePartyId) continue;
    total += Number.isInteger(x.total) ? x.total : Math.round((x.qty || 0) * (x.unitPrice || 0));
  }
  return total;
}

// دفتر Elshall Office المستقل تمامًا: المستحق والمدفوع والباقي
// من قيود يدوية officeEntries فقط (due = مستحق له،
// payment = دفعة له). لا يقرأ transactions ولا كشف المشروع أبدًا.
// تفاصيل الشغل officeWorkItems مرجع منفصل لا يدخل هذا الحساب.
export function officeLedger(entries, officePartyId) {
  let due = 0;
  let paid = 0;
  for (const e of entries || []) {
    if (!live(e) || e.officePartyId !== officePartyId) continue;
    if (e.kind === 'due') due += e.amount;
    else if (e.kind === 'payment') paid += e.amount;
  }
  return { due, paid, balance: due - paid };
}
// عمر الباقي «علينا» (مستحق − مدفوع موجب): الدفعات تُخصم من
// أقدم مستحق أولًا، والعمر من تاريخ أقدم مستحق لم يُسدد بعد —
// فمستحق اليوم بلا دفعة عمره صفر «من اليوم» لا 30 يومًا، ودفعة
// جزئية قديمة لا تُقدّم عمر مستحق جديد. بلا باقٍ موجب لا عمر.
export function officeBalanceAge(entries, officePartyId, todayStr) {
  const mine = (entries || []).filter((e) => live(e) && e.officePartyId === officePartyId);
  const dateOf = (e) => String(e.date || e.createdAt || todayStr).slice(0, 10);
  const dues = mine.filter((e) => e.kind === 'due')
    .sort((a, b) => dateOf(a).localeCompare(dateOf(b)));
  const pays = mine.filter((e) => e.kind === 'payment')
    .sort((a, b) => dateOf(b).localeCompare(dateOf(a)));
  const { balance } = officeLedger(entries, officePartyId);
  const lastPay = pays[0] ? dateOf(pays[0]) : '';
  if (balance <= 0) return { balance, days: null, since: '', lastPay };
  let remainingPaid = pays.reduce((s, e) => s + e.amount, 0);
  let since = dateOf(dues[dues.length - 1] || { date: todayStr });
  for (const d of dues) {
    if (remainingPaid >= d.amount) { remainingPaid -= d.amount; continue; }
    since = dateOf(d);
    break;
  }
  const dayMs = 86400000;
  const days = Math.max(0, Math.round(
    (Date.parse(`${todayStr}T00:00:00Z`) - Date.parse(`${since}T00:00:00Z`)) / dayMs));
  return { balance, days, since, lastPay };
}

// ترحيل حركة إلى بند آخر: يغيّر البند فقط ولا يمس المبلغ.
export function reclassify(tx, newItemId) {
  if (kindOf(tx) !== 'cost') throw new Error('الترحيل بين البنود للتكاليف فقط');
  return { ...tx, itemId: newItemId };
}

// الكشف النهائي فقط: نسبة إشراف المكتب يحددها المستخدم عند القفل وتُضاف على
// صافي البنود بعد خصوماتها، أو يخليها صفر فلا إضافة، وتظهر للعميل بمبلغها.
// خصم تسوية الحساب مبلغ اختياري يتنازل عنه المكتب في آخر الحساب (فكة أو مبلغ
// صغير لتسوية صافي المستحق): يُخصم بعد نسبة الإشراف، ويظهر للعميل بالسالب،
// وصفره يخفي سطوره. لا يتجاوز صافي المستحق قبل التسوية حتى لا يصير المستحق
// سالبًا، ولا يغيّر تكلفة البنود ولا أساس نسبة الإشراف.
export function finalStatementSummary(transactions, profitPercentBp, settlementDiscount = 0) {
  if (!Number.isInteger(profitPercentBp) || profitPercentBp < 0 || profitPercentBp > 10000) {
    throw new Error('أدخل نسبة إشراف المكتب بين 0 و 100');
  }
  if (!Number.isInteger(settlementDiscount) || settlementDiscount < 0) {
    throw new Error('أدخل خصم تسوية الحساب مبلغًا صحيحًا أو صفر');
  }
  const base = projectSummary(transactions, null);
  const profitAmount = Math.round((base.cost * profitPercentBp) / 10000);
  const totalBeforeSettlement = base.cost + profitAmount;
  const netDueBeforeSettlement = totalBeforeSettlement - base.collected;
  if (settlementDiscount > Math.max(0, netDueBeforeSettlement)) {
    throw new Error('خصم تسوية الحساب أكبر من صافي المستحق قبل التسوية');
  }
  const totalAfterProfit = totalBeforeSettlement - settlementDiscount;
  return {
    cost: base.cost,
    discountTotal: base.discountTotal,
    profit: { percentBp: profitPercentBp, amount: profitAmount },
    totalBeforeSettlement,
    settlementDiscount,
    totalAfterProfit,
    collected: base.collected,
    netDueBeforeSettlement,
    netDue: totalAfterProfit - base.collected,
  };
}

// لقطة كشف معتمد: نسخة ثابتة من الأرقام وقت الاعتماد.
export function buildStatementSnapshot({ project, transactions, items = [], feeSetting, kind, revision, now, profitPercentBp, settlementDiscount = 0 }) {
  const summary = kind === 'final'
    ? finalStatementSummary(transactions, profitPercentBp, settlementDiscount)
    : projectSummary(transactions, feeSetting);
  const itemName = Object.fromEntries((items || []).map((item) => [item.id, item.name]));
  return {
    projectId: project.id,
    kind,
    revision,
    approvedAt: now,
    // بيانات المشروع كما كانت وقت القفل: النسخة المقفولة تُفتح وتُطبع
    // كما سُلّمت حتى لو تغيّر اسم المشروع أو العميل أو العنوان بعدها.
    project: { name: project.name || '', client: project.client || '', address: project.address || '' },
    summary,
    // اسم البند داخل اللقطة حتى يبقى الكشف المقفول ثابتًا لو تغيّر اسم البند بعد القفل.
    lines: transactions.filter(live).map((t) => ({ ...t, itemName: t.itemName || itemName[t.itemId] || undefined })),
  };
}

// تحصيل دخل بعد قفل نسخة: صافي النسخة المقفولة لا يشمله، فلا يُرسل
// بثقة على أنه الأحدث. يرجع مجموع وعدد التحصيلات الحية بعد وقت القفل
// (بوقت الإنشاء إن وجد، وإلا بتاريخ الحركة بعد يوم القفل).
export function collectionsAfterLock(transactions, closed) {
  if (!closed?.approvedAt) return { amount: 0, count: 0 };
  const approvedDay = String(closed.approvedAt).slice(0, 10);
  let amount = 0, count = 0;
  for (const t of transactions || []) {
    if (!live(t) || kindOf(t) !== 'collection' || t.projectId !== closed.projectId) continue;
    const after = t.createdAt ? String(t.createdAt) > String(closed.approvedAt)
      : String(t.date || '') > approvedDay;
    if (after) { amount += t.amount || 0; count++; }
  }
  return { amount, count };
}
