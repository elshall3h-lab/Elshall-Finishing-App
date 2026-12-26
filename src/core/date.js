// تاريخ اليوم بالتوقيت المحلي للجهاز لا UTC: فجرًا في مصر كان
// toISOString يرجّع تاريخ أمس فيدخل في الحركات والكشوف غلط.
const pad = (n) => String(n).padStart(2, '0');
export function localDateStr(d = new Date()) {
  const x = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(x.getTime())) return '';
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}
export const todayLocal = () => localDateStr(new Date());
