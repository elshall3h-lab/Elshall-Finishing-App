// وحدة كمية التفصيلة داخل البند: متر (الافتراضي القديم)، قطعة للأبواب
// ونحوها، عدد، أو مقطوعية بسعر فقط دون كمية.
export const DETAIL_UNITS = [
  ['meter', 'متر'],
  ['piece', 'قطعة'],
  ['count', 'عدد'],
  ['lump', 'مقطوعية'],
];

export const normalizeUnit = (unit) =>
  DETAIL_UNITS.some(([k]) => k === unit) ? unit : 'meter';

export const unitLabel = (unit) =>
  DETAIL_UNITS.find(([k]) => k === normalizeUnit(unit))[1];

export const qtyLabel = (unit) => ({
  meter: 'كام متر',
  piece: 'عدد القطع',
  count: 'العدد',
  lump: 'الكمية',
}[normalizeUnit(unit)]);

export const priceLabel = (unit) => ({
  meter: 'سعر المتر',
  piece: 'سعر القطعة',
  count: 'سعر العدد',
  lump: 'السعر',
}[normalizeUnit(unit)]);

export const formatQtyNumber = (qty) => qty == null
  ? '—'
  : new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 }).format(qty);

// نص الكمية كما يظهر للعميل وداخليًا: «5 قطعة» و«12 متر» و«مقطوعية».
export function qtyUnitText(qty, unit) {
  const u = normalizeUnit(unit);
  if (u === 'lump') return 'مقطوعية';
  if (qty == null || !(Number(qty) > 0)) return '—';
  return `${formatQtyNumber(Number(qty))} ${unitLabel(u)}`;
}
