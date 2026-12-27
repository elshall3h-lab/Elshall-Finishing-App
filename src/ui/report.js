// تقرير داخلي منفصل تمامًا عن كشف العميل: قسم مستقل لكل مشروع ببنوده وتكلفته.
// داخلي فقط — لا يُرسل للعميل، ولا نسبة ولا أرباح ولا أسعار مورد فيه.
import { formatEGP } from '../core/money.js';
import { todayLocal } from '../core/date.js';

export function buildInternalReport({ projects = [], date } = {}) {
  // كل مشروع مستقل في قسمه: بنوده وخصمه وتكلفته ومحصّله وصافيه هو فقط.
  // لا إجمالي عام يجمع المشاريع أبدًا (total = null فيختفي سطر الإجمالي).
  return {
    title: 'تقرير داخلي — البنود والتكاليف',
    internal: true,
    date: date || todayLocal(),
    total: null,
    sections: projects.map((pr) => ({
      heading: pr.name,
      rows: [
        ...(pr.byItem || []).map((r) => [r.units ? `${r.name} (${r.units})` : r.name, r.amount]),
        ...(pr.discountTotal > 0 ? [['إجمالي خصومات بنود المشروع', pr.discountTotal]] : []),
        ['إجمالي تكلفة المشروع', pr.cost || 0],
        ['المحصَّل', pr.collected || 0],
        ['صافي المستحق', pr.netDue || 0],
      ],
    })),
  };
}

// إشارة باقي Elshall Office كما الشاشة بالضبط: الباقي الخام في الدفتر
// (مستحق − مدفوع) وإشارة العرض عكسه من جهة المكتب: موجب أخضر
// «للمكتب» (مدفوع له أكثر من المستحق فهو مديون للمكتب)، سالب أحمر
// «علينا» (باقي له عندنا)، صفر «مسدد». PDF وCSV يستعملان نفس الدالة
// فلا تنعكس الإشارة بين الشاشة والمطبوع أبدًا.
export function officeBalanceDisplay(balance) {
  const value = balance === 0 ? 0 : -balance;
  return {
    value,
    label: value > 0 ? 'للمكتب' : value < 0 ? 'علينا' : 'مسدد',
    tone: value > 0 ? 'pos' : value < 0 ? 'neg' : 'zero',
  };
}

// صف تقرير Office موقّع: [البيان, قيمة العرض, تسمية الحالة, اللون]
export function officeReportRow(text, balance) {
  const d = officeBalanceDisplay(balance);
  return [text, d.value, d.label, d.tone];
}

export function officeCsv(rows) {
  const esc = (x) => `"${String(x ?? '').replace(/"/g, '""')}"`;
  const lines = [['الاسم', 'التصنيف', 'الفون', 'المستحق', 'المدفوع', 'الباقي', 'حالة الباقي', 'آخر دفعة'].join(',')];
  for (const x of rows) {
    const d = officeBalanceDisplay(x.balance);
    lines.push([x.name, x.trade, x.phone || '', (x.due / 100).toFixed(2),
      (x.paid / 100).toFixed(2), (d.value / 100).toFixed(2), d.label, x.lastPay || '']
      .map(esc).join(','));
  }
  return '\ufeff' + lines.join('\n');
}

export function reportText(rep) {
  const lines = [rep.title, 'داخلي — لا يُرسل للعميل', `التاريخ: ${rep.date}`];
  for (const sec of rep.sections) {
    lines.push('', sec.heading);
    for (const [k, v, label] of sec.rows) {
      lines.push(`${k}: ${formatEGP(v)}${label ? ' (' + label + ')' : ''}`);
    }
  }
  if (rep.total != null) {
    const totalLabel = rep.totalLabel ? ` (${rep.totalLabel})` : '';
    lines.push('', `الإجمالي: ${formatEGP(rep.total)}${totalLabel}`);
  }
  return lines.join('\n');
}

// لفّ نص طويل على أسطر ضمن عرض محدد بقياس حقيقي، حتى لا يتراكب سطر
// العمر الطويل مع المبلغ ولا يخرج عن الصفحة.
export function wrapReportText(text, maxWidth, measure) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let line = '';
  for (const word of words) {
    const trial = line ? `${line} ${word}` : word;
    if (line && measure(trial) > maxWidth) { lines.push(line); line = word; }
    else line = trial;
    while (measure(line) > maxWidth && line.length > 1) {
      let cut = line.length - 1;
      while (cut > 1 && measure(line.slice(0, cut)) > maxWidth) cut -= 1;
      lines.push(line.slice(0, cut));
      line = line.slice(cut);
    }
  }
  if (line) lines.push(line);
  return lines;
}

const TONE_COLORS = { pos: '#067647', neg: '#b42318', zero: '#6b6250' };

// رسم التقرير على Canvas بصفحات A4: كل سطر يُقاس ويلتف قبل الرسم،
// والتقسيم على الصفحات بالارتفاع الفعلي لا بعدد ثابت، فلا تراكب
// ولا خروج عن الصفحة مهما طال البيان أو اسم الطرف.
export async function reportPageCanvases(rep) {
  try { await document.fonts.load('700 64px Cairo'); await document.fonts.load('400 42px Cairo'); } catch {}
  const W = 1240, H = 1754, M = 90;
  const measureCanvas = document.createElement('canvas');
  const mx = measureCanvas.getContext('2d');
  const items = [];
  for (const sec of rep.sections) {
    items.push({ heading: sec.heading, height: 95 });
    if (!sec.rows.length) items.push({ kLines: ['لا توجد بيانات'], v: '', height: 92 });
    for (const [k, v, label, tone] of sec.rows) {
      const vText = formatEGP(v) + (label ? ` (${label})` : '');
      mx.font = '400 42px Cairo, Tahoma, sans-serif';
      const vWidth = mx.measureText(vText).width;
      const kLines = wrapReportText(k, W - M * 2 - vWidth - 36,
        (t) => mx.measureText(t).width);
      items.push({ kLines, v: vText, tone, height: Math.max(92, kLines.length * 54 + 38) });
    }
  }
  if (rep.total != null) {
    const totalText = formatEGP(rep.total) + (rep.totalLabel ? ` (${rep.totalLabel})` : '');
    items.push({ kLines: ['الإجمالي'], v: totalText, tone: rep.totalTone, bold: true, height: 92 });
  }

  const top = 290, bottom = H - 150;
  const pages = [[]];
  let used = 0;
  for (const item of items) {
    if (pages.at(-1).length && used + item.height > bottom - top) {
      pages.push([]); used = 0;
    }
    pages.at(-1).push(item); used += item.height;
  }

  const canvases = [];
  for (const [pi, chunk] of pages.entries()) {
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, W, H);
    x.fillStyle = '#c9a24b'; x.fillRect(M, 178, W - M * 2, 4);
    x.fillStyle = '#221a08'; x.textAlign = 'center';
    x.font = '700 56px Cairo, Tahoma, sans-serif';
    const titleLines = wrapReportText(rep.title, W - M * 2, (t) => x.measureText(t).width);
    x.fillText(titleLines[0], W / 2, 92);
    x.font = '400 36px Cairo, Tahoma, sans-serif';
    x.fillText(`داخلي — لا يُرسل للعميل • ${rep.date}`, W / 2, 150);
    let y = top;
    for (const ln of chunk) {
      if (ln.heading) {
        x.fillStyle = '#4a3a12'; x.textAlign = 'right';
        x.font = '700 48px Cairo, Tahoma, sans-serif';
        const headLines = wrapReportText(ln.heading, W - M * 2, (t) => x.measureText(t).width);
        x.fillText(headLines[0], W - M, y);
        y += ln.height;
        continue;
      }
      x.font = `${ln.bold ? '700' : '400'} 42px Cairo, Tahoma, sans-serif`;
      x.fillStyle = '#1c1f24'; x.textAlign = 'right';
      ln.kLines.forEach((line, i) => x.fillText(line, W - M, y + i * 54));
      x.fillStyle = TONE_COLORS[ln.tone] || '#1c1f24';
      x.textAlign = 'left'; x.fillText(ln.v, M, y);
      x.strokeStyle = '#e0d6ba'; x.beginPath();
      x.moveTo(M, y + ln.height - 60); x.lineTo(W - M, y + ln.height - 60); x.stroke();
      y += ln.height;
    }
    x.fillStyle = '#6b6250'; x.textAlign = 'center';
    x.font = '400 32px Cairo, Tahoma, sans-serif';
    x.fillText(`صفحة ${pi + 1} من ${pages.length}`, W / 2, H - 90);
    canvases.push(c);
  }
  return canvases;
}

export async function reportPdfBlob(rep) {
  const canvases = await reportPageCanvases(rep);
  const W = 1240, H = 1754;
  const images = [];
  for (const c of canvases) {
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
  obj(2, `<< /Type /Pages /Kids [${canvases.map((_, i) => pageObj(i) + ' 0 R').join(' ')}] /Count ${canvases.length} >>`);
  canvases.forEach((_, i) => {
    obj(pageObj(i), `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im ${imgObj(i)} 0 R >> >> /Contents ${contentObj(i)} 0 R >>`);
    offsets[imgObj(i)] = len;
    str(`${imgObj(i)} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${images[i].length} >>\nstream\n`);
    push(images[i]); str('\nendstream\nendobj\n');
    const content = 'q 595 0 0 842 0 0 cm /Im Do Q';
    obj(contentObj(i), `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  const count = 2 + canvases.length * 3;
  const xref = len;
  str(`xref\n0 ${count + 1}\n0000000000 65535 f \n`);
  for (let i = 1; i <= count; i++) str(String(offsets[i]).padStart(10, '0') + ' 00000 n \n');
  str(`trailer\n<< /Size ${count + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}
