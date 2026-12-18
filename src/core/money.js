// كل المبالغ تُخزَّن بالقروش كأعداد صحيحة (جنيه = 100 قرش) لتجنب أخطاء الكسور.

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

export function normalizeDigits(s) {
  return String(s)
    .replace(/[٠-٩]/g, (d) => AR_DIGITS.indexOf(d))
    .replace(/٫/g, '.')
    .replace(/[٬,\s]/g, '');
}

// يحوّل نصاً أو رقماً (بالجنيه) إلى قروش. يقبل الأرقام العربية.
export function toPiasters(input) {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new Error('رقم غير صالح');
    return Math.round(input * 100);
  }
  const s = normalizeDigits(input);
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) throw new Error('رقم غير صالح');
  const frac = (m[3] || '').padEnd(3, '0');
  let p = Number(m[2]) * 100 + Number(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) p += 1; // تقريب للأعلى عند نصف قرش
  return m[1] ? -p : p;
}

export function formatEGP(piasters) {
  const n = new Intl.NumberFormat('ar-EG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(piasters / 100);
  return `${n} ج.م`;
}
