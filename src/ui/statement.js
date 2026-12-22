// كشف العميل النهائي بتفاصيل كل بند: البيان والكمية بوحدتها (متر/قطعة/
// عدد/مقطوعية) والسعر والإجمالي ومجموع البند. القديم بلا وحدة يفضل مترًا.
// التفاصيل تظهر قبل الخصم، ولكل بند فيه خصم سطر «خصم» بالسالب ثم مجموع
// البند بعد الخصم، وفي الملخص إجمالي البنود قبل الخصم وإجمالي الخصومات
// وإجمالي البنود بعد الخصم — بقرار محمد 21 ديسمبر 2026: الخصومات تظهر
// للعميل في الكشف. لو مفيش خصم تختفي سطوره كلها. نسبة إشراف المكتب
// تظهر بمبلغها لأنها تُضاف عليه، وتختفي لو صفر، وتُحسب على الصافي.
// خصم تسوية الحساب بعد نسبة الإشراف يظهر بالسالب قبل الإجمالي النهائي،
// وصفره يخفي سطريه. لا أرباح ولا أسماء موردين في الكشف.
import { formatEGP } from '../core/money.js';
import { TX_TYPES } from '../core/schema.js';
import { txGross, txDiscount } from '../core/calc.js';
import { normalizeUnit, qtyUnitText, formatQtyNumber } from '../core/units.js';

const isCost = (tx) => TX_TYPES[tx?.type]?.kind === 'cost';
const clean = (v) => String(v || '').trim();

function allocate(total, weights) {
  const sum = weights.reduce((s, w) => s + Math.max(0, w), 0);
  if (!weights.length) return [];
  if (!(sum > 0)) return weights.map(() => 0);
  const exact = weights.map((w) => (total * Math.max(0, w)) / sum);
  const out = exact.map((v) => Math.floor(v));
  let rest = total - out.reduce((s, v) => s + v, 0);
  const order = exact
    .map((v, i) => [v - Math.floor(v), i])
    .sort((a, b) => b[0] - a[0] || a[1] - b[1])
    .map(([, i]) => i);
  for (let i = 0; rest > 0 && order.length; i = (i + 1) % order.length) {
    out[order[i]] += 1;
    rest -= 1;
  }
  return out;
}

function detailRowsForTx(tx) {
  const gross = txGross(tx);
  const txDesc = clean(tx.description);
  const typeLabel = TX_TYPES[tx.type]?.label || 'بند';
  const details = Array.isArray(tx.details) ? tx.details.filter(Boolean) : [];

  if (details.length) {
    return details.map((d) => {
      const detailDesc = clean(d.desc);
      const desc = txDesc && detailDesc && txDesc !== detailDesc
        ? `${txDesc} — ${detailDesc}`
        : (detailDesc || txDesc || typeLabel);
      return {
        desc,
        qty: Number(d.qty) > 0 ? Number(d.qty) : null,
        unit: normalizeUnit(d.unit),
        sourceUnitPrice: Number(d.unitPrice) > 0 ? Number(d.unitPrice) : null,
        // وزن التفصيلة قبل الخصم؛ الخصم يظهر سطرًا مستقلًا تحت مجموع البند.
        weight: Math.max(0, Number(d.amount) || 0),
      };
    });
  }

  return [{
    desc: txDesc || typeLabel,
    qty: Number(tx.qty) > 0 ? Number(tx.qty) : null,
    unit: normalizeUnit(tx.unit),
    sourceUnitPrice: Number(tx.unitPrice) > 0 ? Number(tx.unitPrice) : null,
    weight: Math.max(0, gross),
  }];
}

export function buildClientStatement(project, summary, {
  date, revision, draft = false, transactions = [], items = [],
} = {}) {
  const total = summary.totalAfterProfit ?? summary.clientTotal ?? summary.cost ?? 0;
  const itemsTotal = summary.cost ?? total;
  const supervisionPercentBp = summary.profit?.percentBp ?? 0;
  const supervisionAmount = summary.profit?.amount ?? Math.max(0, total - itemsTotal);
  const collected = summary.collected ?? 0;
  const settlementDiscount = summary.settlementDiscount ?? 0;
  const totalBeforeSettlement = summary.totalBeforeSettlement ?? (total + settlementDiscount);
  const itemById = new Map((items || []).map((item) => [item.id, item]));
  const groupsByKey = new Map();
  const flatRows = [];

  for (const tx of (transactions || []).filter((t) => t && !t.archived && isCost(t))) {
    const item = itemById.get(tx.itemId);
    const itemName = clean(tx.itemName) || clean(item?.name) || clean(TX_TYPES[tx.type]?.label) || 'بنود أخرى';
    const key = tx.itemId || `name:${itemName}`;
    if (!groupsByKey.has(key)) {
      groupsByKey.set(key, {
        itemId: tx.itemId || null,
        name: itemName,
        order: Number.isFinite(item?.order) ? item.order : Number.MAX_SAFE_INTEGER,
        firstSeen: groupsByKey.size,
        rows: [],
        grossSubtotal: 0,
        discount: 0,
        subtotal: 0,
      });
    }
    const group = groupsByKey.get(key);
    group.discount += txDiscount(tx);
    for (const row of detailRowsForTx(tx)) {
      const placed = { ...row, group };
      group.rows.push(placed);
      flatRows.push(placed);
    }
  }

  // إجمالي الخصومات من الحركات نفسها، ولو الكشف بلا حركات ممررة من الملخص.
  const groupsDiscount = [...groupsByKey.values()].reduce((sum, g) => sum + g.discount, 0);
  const discountTotal = flatRows.length ? groupsDiscount : (summary.discountTotal ?? 0);
  const grossItemsTotal = itemsTotal + discountTotal;

  // توزيع إجمالي البنود قبل الخصم على التفاصيل بالقروش دون كسور ضائعة،
  // فيطابق مجموع كل بند قبل الخصم الرقم الظاهر للعميل تمامًا، ومجموع
  // البند بعد الخصم = قبله − خصمه، ومجموع الصوافي = إجمالي البنود بعد الخصم.
  const allocated = allocate(grossItemsTotal, flatRows.map((r) => r.weight));
  flatRows.forEach((row, i) => {
    row.amount = allocated[i] || 0;
    row.unitPrice = row.qty
      ? row.amount / row.qty
      : (row.sourceUnitPrice && row.weight > 0
        ? row.sourceUnitPrice * (row.amount / row.weight)
        : null);
    row.group.grossSubtotal += row.amount;
    delete row.weight;
    delete row.sourceUnitPrice;
    delete row.group;
  });

  const groups = [...groupsByKey.values()]
    .sort((a, b) => a.order - b.order || a.firstSeen - b.firstSeen)
    .map(({ order, firstSeen, ...group }) => ({
      ...group,
      subtotal: group.grossSubtotal - group.discount,
    }));

  return {
    title: draft ? 'الكشف النهائي — بروفة' : 'الكشف النهائي',
    draft,
    projectName: project?.name || '',
    client: project?.client || '',
    address: project?.address || '',
    date: date || new Date().toISOString().slice(0, 10),
    revision: revision ?? null,
    groups,
    itemsTotal,
    grossItemsTotal,
    discountTotal,
    supervisionPercentBp,
    supervisionAmount,
    settlementDiscount,
    totalBeforeSettlement,
    rows: [
      // الخصومات تظهر للعميل: قبل الخصم، ثم إجمالي الخصومات بالسالب،
      // ثم بعد الخصم. لو مفيش خصم يبقى سطر «إجمالي البنود» وحده كما كان.
      ...(discountTotal > 0
        ? [
          ['إجمالي البنود قبل الخصم', grossItemsTotal],
          ['إجمالي خصومات البنود', -discountTotal],
          ['إجمالي البنود بعد الخصم', itemsTotal],
        ]
        : [['إجمالي البنود', itemsTotal]]),
      // نسبة إشراف المكتب تظهر للعميل بمبلغها لأنها تُضاف عليه، وتختفي لو صفر.
      ...(supervisionPercentBp > 0
        ? [[`نسبة إشراف المكتب (${supervisionPercentBp / 100}%)`, supervisionAmount]]
        : []),
      // خصم التسوية واضح للعميل: الإجمالي قبله، ثم الخصم بالسالب، ثم النهائي.
      ...(settlementDiscount > 0
        ? [
          ['الإجمالي قبل خصم التسوية', totalBeforeSettlement],
          ['خصم تسوية الحساب', -settlementDiscount],
        ]
        : []),
      ['الإجمالي النهائي', total],
      ['المحصَّل', collected],
      ['صافي المستحق', summary.netDue ?? (total - collected)],
    ],
  };
}

export const formatQty = formatQtyNumber;
export const formatQtyUnit = (row) => qtyUnitText(row?.qty, row?.unit);

// سطر المشاركة المرافق لملف PDF فقط: اسم المكتب والمشروع، بلا نص الكشف كله.
export function statementShareText(st) {
  const project = clean(st?.projectName);
  return project
    ? `مكتب الشال للتشطيبات المعمارية — مشروع ${project}`
    : 'مكتب الشال للتشطيبات المعمارية';
}

// مستندات الكشف: مرفقات حركات التكلفة الداخلة في الكشف نفسه، بالترتيب
// الزمني، وبلا تكرار. كاميرا الشال تحفظ الأصل والمصححة معًا؛ للطباعة
// نأخذ المصححة فقط حتى لا تتكرر الفاتورة، والأصل يفضل محفوظًا في الحركة.
export function collectStatementDocuments(transactions = [], attachments = [], items = []) {
  const byId = new Map((attachments || []).filter(Boolean).map((a) => [a.id, a]));
  const itemById = new Map((items || []).filter(Boolean).map((i) => [i.id, i]));
  const seen = new Set();
  const docs = [];
  const txs = [...(transactions || [])]
    .filter((t) => t && !t.archived && isCost(t))
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))
      || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  for (const tx of txs) {
    const ids = [...new Set([tx.attachmentId, ...(tx.attachmentIds || [])].filter(Boolean))];
    const records = ids.map((id) => byId.get(id)).filter(Boolean);
    const hasCorrected = records.some((a) => /مصححة/.test(a.name || ''));
    for (const id of ids) {
      if (seen.has(id)) continue;
      const att = byId.get(id);
      if (!att) continue;
      if (hasCorrected && /أصل/.test(att.name || '')) continue;
      seen.add(id);
      const mime = att.mime || att.blob?.type || '';
      const kind = mime.includes('pdf') || /\.pdf$/i.test(att.name || '') ? 'pdf'
        : mime.startsWith('image/') || /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(att.name || '') ? 'image' : 'other';
      const itemName = clean(tx.itemName) || clean(itemById.get(tx.itemId)?.name);
      const caption = [itemName, clean(tx.description), tx.date].filter(Boolean).join(' — ');
      docs.push({ id, name: att.name || 'مستند مرفق', mime, blob: att.blob || null, kind, caption });
    }
  }
  return docs;
}

export function statementText(st) {
  const lines = ['مكتب الشال للتشطيبات المعمارية', st.title, `المشروع: ${st.projectName}`];
  if (st.client) lines.push(`العميل: ${st.client}`);
  if (st.address) lines.push(`العنوان: ${st.address}`);
  lines.push(`التاريخ: ${st.date}`);
  for (const group of st.groups || []) {
    lines.push('', group.name, 'البيان | الكمية | السعر | الإجمالي');
    for (const r of group.rows) {
      lines.push(`${r.desc} | ${formatQtyUnit(r)} | ${r.unitPrice == null ? '—' : formatEGP(r.unitPrice)} | ${formatEGP(r.amount)}`);
    }
    if (group.discount > 0) {
      lines.push(`مجموع ${group.name} قبل الخصم: ${formatEGP(group.grossSubtotal)}`);
      lines.push(`خصم ${group.name}: ${formatEGP(-group.discount)}`);
      lines.push(`مجموع ${group.name} بعد الخصم: ${formatEGP(group.subtotal)}`);
    } else {
      lines.push(`مجموع ${group.name}: ${formatEGP(group.subtotal)}`);
    }
  }
  lines.push('');
  for (const [k, v] of st.rows) lines.push(`${k}: ${formatEGP(v)}`);
  lines.push('شكراً لتعاملكم معنا');
  return lines.join('\n');
}

function wrapText(x, text, maxWidth) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let line = '';
  for (const word of words) {
    const trial = line ? `${line} ${word}` : word;
    if (line && x.measureText(trial).width > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = trial;
    }
    while (x.measureText(line).width > maxWidth && line.length > 1) {
      let cut = line.length - 1;
      while (cut > 1 && x.measureText(line.slice(0, cut)).width > maxWidth) cut -= 1;
      lines.push(line.slice(0, cut));
      line = line.slice(cut);
    }
  }
  if (line) lines.push(line);
  return lines;
}


async function decodeDocumentImage(blob) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(blob); } catch {}
  }
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = rej;
      img.src = url;
    });
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

// صفحات المستندات المرفقة بعد صفحات الكشف: صورة كاملة في صفحة A4 بعنوانها،
// وصفحات PDF المرفق تُرسم محليًا بـPDF.js (يُحمَّل كسولًا عند الحاجة فقط).
// أي مستند يتعذر رسمه تخرج له صفحة تنبيه باسمه بدل ما يختفي بصمت.
async function documentPageCanvases(documents, W, H, M) {
  const canvases = [];
  const makePage = (doc, sub = '') => {
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, W, H);
    x.fillStyle = '#221a08'; x.textAlign = 'center';
    x.font = '700 40px Cairo, Tahoma, sans-serif';
    x.fillText('المستندات المرفقة', W / 2, 76);
    x.fillStyle = '#c9a24b'; x.fillRect(M, 96, W - M * 2, 4);
    x.direction = 'rtl'; x.fillStyle = '#4a3a12'; x.font = '700 34px Cairo, Tahoma, sans-serif';
    const title = [doc.caption, sub].filter(Boolean).join(' — ') || doc.name;
    wrapText(x, title, W - M * 2).slice(0, 2)
      .forEach((line, i) => x.fillText(line, W / 2, 148 + i * 44));
    x.fillStyle = '#6b6250'; x.font = '400 28px Cairo, Tahoma, sans-serif';
    x.fillText(doc.name, W / 2, 240);
    return { c, x };
  };
  const fitDraw = (x, source, sw, sh) => {
    const boxW = W - M * 2, boxH = H - 270 - 90;
    const scale = Math.min(boxW / sw, boxH / sh);
    const dw = Math.round(sw * scale), dh = Math.round(sh * scale);
    x.drawImage(source, Math.round((W - dw) / 2), 270 + Math.round((boxH - dh) / 2), dw, dh);
  };
  for (const doc of documents || []) {
    try {
      if (!doc.blob) throw new Error('missing');
      if (doc.kind === 'image') {
        const img = await decodeDocumentImage(doc.blob);
        const { c, x } = makePage(doc);
        fitDraw(x, img, img.width || img.naturalWidth, img.height || img.naturalHeight);
        canvases.push(c);
        img.close?.();
      } else if (doc.kind === 'pdf') {
        const pdfjs = await import('./vendor/pdf.min.mjs');
        pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;
        const pdf = await pdfjs.getDocument({ data: await doc.blob.arrayBuffer() }).promise;
        for (let n = 1; n <= pdf.numPages; n++) {
          const page = await pdf.getPage(n);
          const base = page.getViewport({ scale: 1 });
          const scale = Math.min(1080 / base.width, 1394 / base.height);
          const viewport = page.getViewport({ scale });
          const src = document.createElement('canvas');
          src.width = Math.ceil(viewport.width); src.height = Math.ceil(viewport.height);
          await page.render({ canvasContext: src.getContext('2d'), viewport }).promise;
          const { c, x } = makePage(doc, pdf.numPages > 1 ? `صفحة ${n} من ${pdf.numPages}` : '');
          fitDraw(x, src, src.width, src.height);
          canvases.push(c);
        }
        await pdf.destroy?.();
      } else {
        throw new Error('unsupported');
      }
    } catch {
      const { c, x } = makePage(doc);
      x.fillStyle = '#8a2b1d'; x.font = '700 38px Cairo, Tahoma, sans-serif';
      x.fillText('تعذّر رسم هذا المستند داخل الكشف', W / 2, 700);
      x.fillStyle = '#6b6250'; x.font = '400 32px Cairo, Tahoma, sans-serif';
      x.fillText('افتحه من حركته في البرنامج واطبعه من هناك', W / 2, 760);
      canvases.push(c);
    }
  }
  return canvases;
}

// رسم الكشف المفصّل على Canvas بصفحات A4 (العربية تتشكّل بمحرك المتصفح)
// ثم تضمين الصور في PDF حقيقي متعدد الصفحات عند الحاجة.
export async function statementPdfBlob(st, documents = []) {
  try {
    await document.fonts.load('700 64px Cairo');
    await document.fonts.load('700 38px Cairo');
    await document.fonts.load('400 34px Cairo');
  } catch {}
  // شعار مكتب الشال في ترويسة الكشف المطبوع؛ لو فشل تحميله يخرج الكشف بدونه.
  const logo = await new Promise((res) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(null);
    img.src = 'icons/icon-512.png';
  });
  const W = 1240, H = 1754, M = 80;
  const docCanvases = await documentPageCanvases(documents, W, H, M);
  const blocks = [];

  const info = [['المشروع', st.projectName]];
  if (st.client) info.push(['العميل', st.client]);
  if (st.address) info.push(['العنوان', st.address]);
  info.push(['التاريخ', st.date]);
  blocks.push({ kind: 'info', rows: info, height: info.length * 64 + 20 });

  for (const group of st.groups || []) {
    blocks.push({ kind: 'group', text: group.name, height: 72 });
    blocks.push({ kind: 'tableHead', height: 56 });
    for (const r of group.rows) blocks.push({ kind: 'detail', row: r });
    if (group.discount > 0) {
      // سطور قبل الخصم/خصم/بعد الخصم لا تنفصل عن بعضها بين الصفحات.
      blocks.push({ kind: 'subtotal', text: `مجموع ${group.name} قبل الخصم`, amount: group.grossSubtotal, height: 70, keepWithNext: 150 });
      blocks.push({ kind: 'subtotal', text: `خصم ${group.name}`, amount: -group.discount, height: 70, discount: true, keepWithNext: 80 });
      blocks.push({ kind: 'subtotal', text: `مجموع ${group.name} بعد الخصم`, amount: group.subtotal, height: 70 });
    } else {
      blocks.push({ kind: 'subtotal', text: `مجموع ${group.name}`, amount: group.subtotal, height: 70 });
    }
  }
  // سطور الملخص كتل منفصلة تتدفق بين الصفحات بدل كتلة واحدة تقفز لصفحة
  // فارغة، والمحصَّل لا ينفصل عن صافي المستحق.
  blocks.push({ kind: 'spacer', height: 16 });
  for (const [label, value] of st.rows) {
    blocks.push({ kind: 'totalRow', label, value, height: 74,
      keepWithNext: label === 'المحصَّل' ? 74 : 0 });
  }

  const measureCanvas = document.createElement('canvas');
  const mx = measureCanvas.getContext('2d');
  mx.font = '400 34px Cairo, Tahoma, sans-serif';
  for (const block of blocks) {
    if (block.kind === 'detail') {
      block.descLines = wrapText(mx, block.row.desc, 320);
      block.height = Math.max(68, block.descLines.length * 44 + 24);
    }
  }

  const pages = [];
  let page = [];
  let used = 0;
  const pageCapacity = H - 380 - 110;
  for (const block of blocks) {
    const keepWithNext = (block.kind === 'group' || block.kind === 'tableHead')
      ? 150 : (block.keepWithNext || 0);
    if (page.length && used + block.height + keepWithNext > pageCapacity) {
      pages.push(page);
      page = [];
      used = 0;
    }
    page.push(block);
    used += block.height;
  }
  if (page.length || !pages.length) pages.push(page);

  const images = [];
  pages.forEach((chunk, pageIndex) => {
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    // ترويسة طباعة اقتصادية: ورق أبيض، لوجو متوسط، خط ذهبي رفيع — بلا مساحات حبر كبيرة.
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, W, H);
    if (logo) {
      const s = 150, lx = W / 2 - s / 2, ly = 34, r = 24;
      x.save();
      x.beginPath(); x.roundRect(lx, ly, s, s, r); x.clip();
      x.drawImage(logo, lx, ly, s, s);
      x.restore();
      x.strokeStyle = '#c9a24b'; x.lineWidth = 3;
      x.beginPath(); x.roundRect(lx, ly, s, s, r); x.stroke();
    }
    x.fillStyle = '#221a08'; x.textAlign = 'center';
    x.font = '700 44px Cairo, Tahoma, sans-serif';
    x.fillText('مكتب الشال للتشطيبات المعمارية', W / 2, 240);
    x.fillStyle = '#6b5a2a';
    x.font = '700 36px Cairo, Tahoma, sans-serif';
    x.fillText(st.title, W / 2, 292);
    x.fillStyle = '#c9a24b'; x.fillRect(M, 322, W - M * 2, 4);
    x.fillStyle = '#221a08'; x.fillRect(M, 330, W - M * 2, 1);

    let y = 380;
    const rule = (yy) => {
      x.strokeStyle = '#e0d6ba'; x.lineWidth = 2;
      x.beginPath(); x.moveTo(M, yy); x.lineTo(W - M, yy); x.stroke();
    };
    const moneyText = (v) => formatEGP(v).replace(' ج.م', '');

    for (const block of chunk) {
      if (block.kind === 'info') {
        for (const [label, value] of block.rows) {
          x.font = '400 38px Cairo, Tahoma, sans-serif';
          x.fillStyle = '#6b6250'; x.textAlign = 'right'; x.fillText(label, W - M, y + 38);
          x.fillStyle = '#1c1f24'; x.textAlign = 'left'; x.fillText(String(value), M, y + 38);
          rule(y + 54);
          y += 64;
        }
        y += 20;
      } else if (block.kind === 'group') {
        x.fillStyle = '#f6ecd2'; x.fillRect(M, y, W - M * 2, 66);
        x.fillStyle = '#4a3a12'; x.textAlign = 'right';
        x.font = '700 40px Cairo, Tahoma, sans-serif';
        x.fillText(block.text, W - M - 22, y + 46);
        y += block.height;
      } else if (block.kind === 'tableHead') {
        x.fillStyle = '#faf7ee'; x.fillRect(M, y, W - M * 2, 54);
        x.fillStyle = '#6b5a2a'; x.font = '700 30px Cairo, Tahoma, sans-serif';
        x.textAlign = 'right'; x.fillText('البيان', W - M - 18, y + 38);
        x.textAlign = 'center'; x.fillText('الكمية', 745, y + 38);
        x.fillText('السعر', 525, y + 38);
        x.textAlign = 'left'; x.fillText('الإجمالي', M + 18, y + 38);
        y += block.height;
      } else if (block.kind === 'detail') {
        const r = block.row;
        x.fillStyle = '#1c1f24'; x.font = '400 34px Cairo, Tahoma, sans-serif';
        x.textAlign = 'right';
        block.descLines.forEach((line, i) => x.fillText(line, W - M - 18, y + 40 + i * 44));
        x.textAlign = 'center';
        x.fillText(formatQtyUnit(r), 745, y + 42);
        x.fillText(r.unitPrice == null ? '—' : moneyText(r.unitPrice), 525, y + 42);
        x.font = '700 34px Cairo, Tahoma, sans-serif';
        x.textAlign = 'left';
        x.fillText(moneyText(r.amount), M + 18, y + 42);
        rule(y + block.height - 8);
        y += block.height;
      } else if (block.kind === 'subtotal') {
        x.fillStyle = block.discount ? '#0e7a3c' : '#4a3a12'; x.font = '700 38px Cairo, Tahoma, sans-serif';
        x.textAlign = 'right'; x.fillText(block.text, W - M - 18, y + 44);
        x.textAlign = 'left'; x.fillText(formatEGP(block.amount), M + 18, y + 44);
        rule(y + 60);
        y += block.height;
      } else if (block.kind === 'spacer') {
        y += block.height;
      } else if (block.kind === 'totalRow') {
        const { label, value } = block;
        const big = label === 'الإجمالي النهائي' || label === 'صافي المستحق';
        x.font = `700 ${big ? 46 : 38}px Cairo, Tahoma, sans-serif`;
        x.fillStyle = '#6b6250'; x.textAlign = 'right'; x.fillText(label, W - M, y + 44);
        x.fillStyle = (label === 'المحصَّل' || label === 'إجمالي خصومات البنود' || label === 'خصم تسوية الحساب') ? '#0e7a3c' : '#1c1f24';
        x.textAlign = 'left'; x.fillText(formatEGP(value), M, y + 44);
        rule(y + 62);
        y += block.height;
      }
    }

    x.fillStyle = '#6b6250'; x.textAlign = 'center';
    x.font = '400 32px Cairo, Tahoma, sans-serif';
    if (pageIndex === pages.length - 1) x.fillText('شكراً لتعاملكم معنا', W / 2, H - 112);
    x.fillText(`صفحة ${pageIndex + 1} من ${pages.length + docCanvases.length}`, W / 2, H - 62);
    images.push(c);
  });

  docCanvases.forEach((c, i) => {
    const x = c.getContext('2d');
    x.fillStyle = '#6b6250'; x.textAlign = 'center';
    x.font = '400 32px Cairo, Tahoma, sans-serif';
    x.fillText(`صفحة ${pages.length + i + 1} من ${pages.length + docCanvases.length}`, W / 2, H - 62);
    images.push(c);
  });
  const totalPages = images.length;

  const jpegImages = [];
  for (const c of images) {
    const jpeg = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.92));
    jpegImages.push(new Uint8Array(await jpeg.arrayBuffer()));
  }

  const enc = new TextEncoder();
  const parts = []; const offsets = []; let len = 0;
  const push = (u8) => { parts.push(u8); len += u8.length; };
  const str = (s) => push(enc.encode(s));
  str('%PDF-1.4\n');
  const obj = (n, body) => {
    offsets[n] = len;
    str(`${n} 0 obj\n`);
    if (typeof body === 'string') str(body); else push(body);
    str('\nendobj\n');
  };
  const pageObj = (i) => 3 + i * 3;
  const imgObj = (i) => 4 + i * 3;
  const contentObj = (i) => 5 + i * 3;
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${images.map((_, i) => pageObj(i) + ' 0 R').join(' ')}] /Count ${totalPages} >>`);
  images.forEach((_, i) => {
    const img = jpegImages[i];
    obj(pageObj(i), `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im ${imgObj(i)} 0 R >> >> /Contents ${contentObj(i)} 0 R >>`);
    offsets[imgObj(i)] = len;
    str(`${imgObj(i)} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.length} >>\nstream\n`);
    push(img); str('\nendstream\nendobj\n');
    const content = 'q 595 0 0 842 0 0 cm /Im Do Q';
    obj(contentObj(i), `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  const count = 2 + totalPages * 3;
  const xref = len;
  str(`xref\n0 ${count + 1}\n0000000000 65535 f \n`);
  for (let i = 1; i <= count; i++) str(String(offsets[i]).padStart(10, '0') + ' 00000 n \n');
  str(`trailer\n<< /Size ${count + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}
