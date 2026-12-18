// تقرير داخلي منفصل تمامًا عن كشف العميل: اختصار كل بند وتكلفته وحسب المشروع.
// داخلي فقط — لا يُرسل للعميل، ولا نسبة ولا أرباح ولا أسعار مورد فيه.
import { formatEGP } from '../core/money.js';

export function buildInternalReport({ byItem = [], byProject = [], discountTotal = 0, date } = {}) {
  const total = byItem.reduce((s, r) => s + r.amount, 0);
  return {
    title: 'تقرير داخلي — البنود والتكاليف',
    internal: true,
    date: date || new Date().toISOString().slice(0, 10),
    total,
    // سطر الخصم يظهر في التقرير الداخلي فقط لو فيه خصم أكبر من صفر.
    ...(discountTotal > 0 ? { discountTotal } : {}),
    sections: [
      { heading: 'التكلفة حسب البند', rows: byItem.map((r) => [r.units ? `${r.name} (${r.units})` : r.name, r.amount]) },
      ...(discountTotal > 0
        ? [{ heading: 'خصومات البنود (داخلي)', rows: [['إجمالي الخصم', discountTotal]] }]
        : []),
      { heading: 'حسب المشروع', rows: byProject.map((r) => [r.name, r.amount]) },
    ],
  };
}

export function reportText(rep) {
  const lines = [rep.title, 'داخلي — لا يُرسل للعميل', `التاريخ: ${rep.date}`];
  for (const sec of rep.sections) {
    lines.push('', sec.heading);
    for (const [k, v] of sec.rows) lines.push(`${k}: ${formatEGP(v)}`);
  }
  lines.push('', `الإجمالي: ${formatEGP(rep.total)}`);
  return lines.join('\n');
}

// رسم التقرير على Canvas بصفحات A4 ثم PDF حقيقي متعدد الصفحات عند الحاجة.
export async function reportPdfBlob(rep) {
  try { await document.fonts.load('700 64px Cairo'); await document.fonts.load('400 42px Cairo'); } catch {}
  const W = 1240, H = 1754;
  const lines = [];
  for (const sec of rep.sections) {
    lines.push({ heading: sec.heading });
    if (!sec.rows.length) lines.push({ k: 'لا توجد بيانات', v: '' });
    for (const [k, v] of sec.rows) lines.push({ k, v: formatEGP(v) });
  }
  lines.push({ k: 'الإجمالي', v: formatEGP(rep.total), bold: true });
  const perPage = 16;
  const pages = [];
  for (let i = 0; i < lines.length; i += perPage) pages.push(lines.slice(i, i + perPage));
  if (!pages.length) pages.push([]);
  const images = [];
  for (const [pi, chunk] of pages.entries()) {
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, W, H);
    x.fillStyle = '#c9a24b'; x.fillRect(90, 178, W - 180, 4);
    x.fillStyle = '#221a08'; x.textAlign = 'center';
    x.font = '700 56px Cairo, Tahoma, sans-serif';
    x.fillText(rep.title, W / 2, 92);
    x.font = '400 36px Cairo, Tahoma, sans-serif';
    x.fillText(`داخلي — لا يُرسل للعميل • ${rep.date}`, W / 2, 150);
    let y = 290;
    for (const ln of chunk) {
      if (ln.heading) {
        x.fillStyle = '#4a3a12'; x.textAlign = 'right';
        x.font = '700 48px Cairo, Tahoma, sans-serif';
        x.fillText(ln.heading, W - 90, y);
        y += 95;
        continue;
      }
      x.font = `${ln.bold ? '700' : '400'} 42px Cairo, Tahoma, sans-serif`;
      x.fillStyle = '#1c1f24'; x.textAlign = 'right'; x.fillText(ln.k, W - 90, y);
      x.textAlign = 'left'; x.fillText(ln.v, 90, y);
      x.strokeStyle = '#e0d6ba'; x.beginPath(); x.moveTo(90, y + 32); x.lineTo(W - 90, y + 32); x.stroke();
      y += 92;
    }
    x.fillStyle = '#6b6250'; x.textAlign = 'center';
    x.font = '400 32px Cairo, Tahoma, sans-serif';
    x.fillText(`صفحة ${pi + 1} من ${pages.length}`, W / 2, H - 90);
    const jpeg = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.92));
    images.push(new Uint8Array(await jpeg.arrayBuffer()));
  }
  const enc = new TextEncoder();
  const parts = []; const offsets = []; let len = 0;
  const push = (u8) => { parts.push(u8); len += u8.length; };
  const str = (s) => push(enc.encode(s));
  str('%PDF-1.4\n');
  const obj = (n, body) => { offsets[n] = len; str(`${n} 0 obj\n`); if (typeof body === 'string') str(body); else push(body); str('\nendobj\n'); };
  const pageObj = (i) => 3 + i * 3, imgObj = (i) => 4 + i * 3, contentObj = (i) => 5 + i * 3;
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${pages.map((_, i) => pageObj(i) + ' 0 R').join(' ')}] /Count ${pages.length} >>`);
  pages.forEach((_, i) => {
    obj(pageObj(i), `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im ${imgObj(i)} 0 R >> >> /Contents ${contentObj(i)} 0 R >>`);
    offsets[imgObj(i)] = len;
    str(`${imgObj(i)} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${images[i].length} >>\nstream\n`);
    push(images[i]); str('\nendstream\nendobj\n');
    const content = 'q 595 0 0 842 0 0 cm /Im Do Q';
    obj(contentObj(i), `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  const count = 2 + pages.length * 3;
  const xref = len;
  str(`xref\n0 ${count + 1}\n0000000000 65535 f \n`);
  for (let i = 1; i <= count; i++) str(String(offsets[i]).padStart(10, '0') + ' 00000 n \n');
  str(`trailer\n<< /Size ${count + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}
