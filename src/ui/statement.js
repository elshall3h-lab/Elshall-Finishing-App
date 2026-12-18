// كشف العميل النهائي: الإجمالي النهائي فقط.
// لا نسبة، لا مبلغ إضافي منفصل، لا أسعار مورد، لا بنود داخلية.
import { formatEGP } from '../core/money.js';

export function buildClientStatement(project, summary, { date, revision, draft = false } = {}) {
  const total = summary.totalAfterProfit ?? summary.clientTotal ?? summary.cost;
  const collected = summary.collected ?? 0;
  return {
    title: draft ? 'الكشف النهائي — بروفة' : 'الكشف النهائي',
    draft,
    projectName: project?.name || '',
    client: project?.client || '',
    address: project?.address || '',
    date: date || new Date().toISOString().slice(0, 10),
    revision: revision ?? null,
    rows: [
      ['الإجمالي النهائي', total],
      ['المحصَّل', collected],
      ['صافي المستحق', summary.netDue ?? (total - collected)],
    ],
  };
}

export function statementText(st) {
  const lines = [st.title, `المشروع: ${st.projectName}`];
  if (st.client) lines.push(`العميل: ${st.client}`);
  if (st.address) lines.push(`العنوان: ${st.address}`);
  lines.push(`التاريخ: ${st.date}`);
  for (const [k, v] of st.rows) lines.push(`${k}: ${formatEGP(v)}`);
  return lines.join('\n');
}

// رسم الكشف على Canvas (العربية تتشكّل بمحرك المتصفح) ثم تضمينه صورة في PDF حقيقي.
export async function statementPdfBlob(st) {
  try { await document.fonts.load('700 64px Cairo'); await document.fonts.load('400 42px Cairo'); } catch {}
  const W = 1240, H = 1754;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  x.fillStyle = '#ffffff'; x.fillRect(0, 0, W, H);
  x.fillStyle = '#1f3a5f'; x.fillRect(0, 0, W, 190);
  x.fillStyle = '#ffffff'; x.textAlign = 'center';
  x.font = '700 64px Cairo, Tahoma, sans-serif';
  x.fillText(st.title, W / 2, 118);
  x.fillStyle = '#1c1f24'; x.textAlign = 'right';
  let y = 300;
  const line = (label, value, bold = false, big = false) => {
    x.font = `${bold ? '700' : '400'} ${big ? 52 : 42}px Cairo, Tahoma, sans-serif`;
    x.fillStyle = '#6b7280'; x.fillText(label, W - 90, y);
    x.fillStyle = '#1c1f24'; x.textAlign = 'left'; x.fillText(String(value), 90, y);
    x.textAlign = 'right';
    x.strokeStyle = '#e3e5e9'; x.beginPath(); x.moveTo(90, y + 34); x.lineTo(W - 90, y + 34); x.stroke();
    y += big ? 130 : 105;
  };
  line('المشروع', st.projectName, true);
  if (st.client) line('العميل', st.client);
  if (st.address) line('العنوان', st.address);
  line('التاريخ', st.date);
  y += 40;
  st.rows.forEach(([k, v], i) => line(k, formatEGP(v), true, i !== 1));
  x.fillStyle = '#6b7280'; x.textAlign = 'center';
  x.font = '400 34px Cairo, Tahoma, sans-serif';
  x.fillText('شكراً لتعاملكم معنا', W / 2, H - 120);

  const jpeg = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.92));
  const img = new Uint8Array(await jpeg.arrayBuffer());
  // PDF بسيط من صفحة A4 واحدة بصورة JPEG مضمّنة.
  const enc = new TextEncoder();
  const parts = []; const offsets = []; let len = 0;
  const push = (u8) => { parts.push(u8); len += u8.length; };
  const str = (s) => push(enc.encode(s));
  str('%PDF-1.4\n');
  const obj = (n, body) => { offsets[n] = len; str(`${n} 0 obj\n`); if (typeof body === 'string') str(body); else push(body); str('\nendobj\n'); };
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im 4 0 R >> >> /Contents 5 0 R >>');
  offsets[4] = len;
  str(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.length} >>\nstream\n`);
  push(img); str('\nendstream\nendobj\n');
  const content = 'q 595 0 0 842 0 0 cm /Im Do Q';
  obj(5, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  const xref = len;
  str(`xref\n0 6\n0000000000 65535 f \n`);
  for (let i = 1; i <= 5; i++) str(String(offsets[i]).padStart(10, '0') + ' 00000 n \n');
  str(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}
