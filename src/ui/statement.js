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
import { OFFICE_LOGO, OFFICE_LOGO_WATERMARK } from './logo.js';
import { todayLocal } from '../core/date.js';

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
    // سعر الوحدة كما أُدخل وكما في فاتورة المورد: لا يُعاد حسابه من
    // الإجمالي المعدّل فيخالف المدخل. الاشتقاق فقط لو لم يُدخل سعر أصلًا.
    row.unitPrice = row.sourceUnitPrice != null
      ? row.sourceUnitPrice
      : (row.qty ? row.amount / row.qty : null);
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
    title: draft ? 'الكشف النهائي — بروفة'
      : (revision != null ? `الكشف النهائي — نسخة ${revision}` : 'الكشف النهائي'),
    draft,
    projectName: project?.name || '',
    client: project?.client || '',
    address: project?.address || '',
    date: date || todayLocal(),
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
  const byId = new Map((attachments || []).filter((a) => a && !a.internalOffice && !a.partyInvoice).map((a) => [a.id, a])); // صور فواتير كارت الطرف داخلية: لا تظهر ولا تُطبع مع كشف العميل أبدًا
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
      docs.push({ id, name: att.name || 'مستند مرفق', mime, blob: att.blob || null, kind, caption, projectId: tx.projectId || att.projectId || '' });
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
async function documentPageCanvases(documents, W, H, M, heading = 'المستندات المرفقة') {
  const canvases = [];
  const makePage = (doc, sub = '') => {
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, W, H);
    x.fillStyle = '#221a08'; x.textAlign = 'center';
    x.font = '700 30px Cairo, Tahoma, sans-serif';
    x.fillText(heading, W / 2, 58);
    x.fillStyle = '#c9a24b'; x.fillRect(M, 72, W - M * 2, 3);
    x.direction = 'rtl'; x.fillStyle = '#4a3a12'; x.font = '700 26px Cairo, Tahoma, sans-serif';
    const title = [doc.caption, sub].filter(Boolean).join(' — ') || doc.name;
    wrapText(x, title, W - M * 2).slice(0, 2)
      .forEach((line, i) => x.fillText(line, W / 2, 112 + i * 34));
    x.fillStyle = '#6b6250'; x.font = '400 22px Cairo, Tahoma, sans-serif';
    x.fillText(doc.name, W / 2, 182);
    return { c, x };
  };
  const fitDraw = (x, source, sw, sh) => {
    const boxW = W - M * 2, boxH = H - 200 - 70;
    const scale = Math.min(boxW / sw, boxH / sh);
    const dw = Math.round(sw * scale), dh = Math.round(sh * scale);
    x.drawImage(source, Math.round((W - dw) / 2), 200 + Math.round((boxH - dh) / 2), dw, dh);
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
          const scale = Math.min(1128 / base.width, 1484 / base.height);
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
      x.fillStyle = '#8a2b1d'; x.font = '700 30px Cairo, Tahoma, sans-serif';
      x.fillText('تعذّر رسم هذا المستند', W / 2, 700);
      x.fillStyle = '#6b6250'; x.font = '400 26px Cairo, Tahoma, sans-serif';
      x.fillText('افتحه من مكانه في البرنامج واطبعه من هناك', W / 2, 760);
      canvases.push(c);
    }
  }
  return canvases;
}

// رسم الكشف المفصّل على Canvas بصفحات A4 (العربية تتشكّل بمحرك المتصفح)
// ثم تضمين الصور في PDF حقيقي متعدد الصفحات عند الحاجة.
export async function statementPdfBlob(st, documents = []) {
  try {
    await document.fonts.load('700 34px Cairo');
    await document.fonts.load('700 28px Cairo');
    await document.fonts.load('400 26px Cairo');
  } catch {}
  // شعار مكتب الشال في ترويسة الكشف المطبوع؛ لو فشل تحميله يخرج الكشف بدونه.
  const loadImg = (src) => new Promise((res) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(null);
    img.src = src;
  });
  // لوجو مكتب الشال الجديد للغلاف والترويسة، ونسخته الشفافة علامة مائية
  // خفيفة خلف صفحات الكشف؛ لو فشل تحميل أيٍّ منهما يخرج الكشف بدونه.
  const [logo, watermark] = await Promise.all([
    loadImg(OFFICE_LOGO),
    loadImg(OFFICE_LOGO_WATERMARK),
  ]);
  const W = 1240, H = 1754, M = 56;
  const docCanvases = await documentPageCanvases(documents, W, H, M);
  const blocks = [];

  const info = [['المشروع', st.projectName]];
  if (st.client) info.push(['العميل', st.client]);
  if (st.address) info.push(['العنوان', st.address]);
  info.push(['التاريخ', st.date]);
  if (st.revision != null) info.push(['نسخة الكشف', String(st.revision)]);

  for (const group of st.groups || []) {
    blocks.push({ kind: 'group', text: group.name, height: 52 });
    blocks.push({ kind: 'tableHead', height: 42 });
    for (const r of group.rows) blocks.push({ kind: 'detail', row: r });
    if (group.discount > 0) {
      // سطور قبل الخصم/خصم/بعد الخصم لا تنفصل عن بعضها بين الصفحات.
      blocks.push({ kind: 'subtotal', text: `مجموع ${group.name} قبل الخصم`, amount: group.grossSubtotal, height: 50, keepWithNext: 104 });
      blocks.push({ kind: 'subtotal', text: `خصم ${group.name}`, amount: -group.discount, height: 50, discount: true, keepWithNext: 56 });
      blocks.push({ kind: 'subtotal', text: `مجموع ${group.name} بعد الخصم`, amount: group.subtotal, height: 50 });
    } else {
      blocks.push({ kind: 'subtotal', text: `مجموع ${group.name}`, amount: group.subtotal, height: 50 });
    }
  }
  // سطور الملخص كتل منفصلة تتدفق بين الصفحات بدل كتلة واحدة تقفز لصفحة
  // فارغة، والمحصَّل لا ينفصل عن صافي المستحق.
  blocks.push({ kind: 'spacer', height: 10 });
  for (const [label, value] of st.rows) {
    blocks.push({ kind: 'totalRow', label, value, height: 52,
      keepWithNext: label === 'المحصَّل' ? 52 : 0 });
  }

  const measureCanvas = document.createElement('canvas');
  const mx = measureCanvas.getContext('2d');
  mx.font = '400 26px Cairo, Tahoma, sans-serif';
  for (const block of blocks) {
    if (block.kind === 'detail') {
      block.descLines = wrapText(mx, block.row.desc, 350);
      block.height = Math.max(48, block.descLines.length * 34 + 16);
    }
  }

  const pages = [[{ kind: 'cover', rows: info, height: 0 }]];
  let page = [];
  let used = 0;
  const pageCapacity = H - 262 - 84;
  for (const block of blocks) {
    const keepWithNext = (block.kind === 'group' || block.kind === 'tableHead')
      ? 104 : (block.keepWithNext || 0);
    if (page.length && used + block.height + keepWithNext > pageCapacity) {
      pages.push(page);
      page = [];
      used = 0;
    }
    page.push(block);
    used += block.height;
  }
  if (page.length) pages.push(page);

  const images = [];
  pages.forEach((chunk, pageIndex) => {
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    // ترويسة طباعة اقتصادية: ورق أبيض، لوجو متوسط، خط ذهبي رفيع — بلا مساحات حبر كبيرة.
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, W, H);
    if (chunk[0]?.kind === 'cover') {
      // غلاف ملف المشروع: صفحة أولى مستقلة بتخطيط محترم، والتفاصيل من الصفحة التالية.
      const rows = chunk[0].rows;
      const project = rows.find(([l]) => l === 'المشروع')?.[1] || '';
      const rest = rows.filter(([l]) => l !== 'المشروع');
      // إطار مزدوج رفيع بزوايا ذهبية
      x.strokeStyle = '#c9a24b'; x.lineWidth = 3;
      x.strokeRect(42, 42, W - 84, H - 84);
      x.strokeStyle = '#e7dcbd'; x.lineWidth = 1;
      x.strokeRect(56, 56, W - 112, H - 112);
      x.fillStyle = '#c9a24b';
      for (const [cx, cy] of [[42, 42], [W - 42, 42], [42, H - 42], [W - 42, H - 42]]) {
        x.save(); x.translate(cx, cy); x.rotate(Math.PI / 4);
        x.fillRect(-9, -9, 18, 18); x.restore();
      }
      // علامة مائية كبيرة خفيفة جدًا خلف محتوى الغلاف
      if (watermark) {
        const s = 980;
        x.save(); x.globalAlpha = 0.045;
        x.drawImage(watermark, W / 2 - s / 2, H / 2 - s / 2 + 180, s, s);
        x.restore();
      }
      x.textAlign = 'center';
      x.fillStyle = '#8a6d1f';
      x.font = '700 25px Cairo, Tahoma, sans-serif';
      x.fillText('مـلـف مـشـروع تـشـطـيـب', W / 2, 150);
      if (logo) {
        // اللوجو نفسه يحمل اسم المكتب و«م / محمد الشال» فلا يتكرر الاسم تحته
        const s = 400;
        x.drawImage(logo, W / 2 - s / 2, 180, s, s);
      }
      // فاصل ذهبي بمعيّن في الوسط
      x.strokeStyle = '#c9a24b'; x.lineWidth = 2;
      x.beginPath(); x.moveTo(W / 2 - 240, 625); x.lineTo(W / 2 - 26, 625); x.stroke();
      x.beginPath(); x.moveTo(W / 2 + 26, 625); x.lineTo(W / 2 + 240, 625); x.stroke();
      x.fillStyle = '#c9a24b';
      x.save(); x.translate(W / 2, 625); x.rotate(Math.PI / 4); x.fillRect(-10, -10, 20, 20); x.restore();
      // عنوان الكشف في شريط ذهبي فاتح
      x.font = '700 34px Cairo, Tahoma, sans-serif';
      while (x.measureText(st.title).width > W - 340 && parseInt(x.font) > 22) {
        x.font = `700 ${parseInt(x.font) - 2}px Cairo, Tahoma, sans-serif`;
      }
      const titleW = Math.min(W - 180, Math.max(360, x.measureText(st.title).width + 90));
      x.fillStyle = '#f6ecd2';
      x.beginPath(); x.roundRect(W / 2 - titleW / 2, 660, titleW, 72, 36); x.fill();
      x.strokeStyle = '#c9a24b'; x.lineWidth = 2;
      x.beginPath(); x.roundRect(W / 2 - titleW / 2, 660, titleW, 72, 36); x.stroke();
      x.fillStyle = '#6b5a2a';
      x.fillText(st.title, W / 2, 710);
      // اسم المشروع بطل الغلاف
      x.fillStyle = '#8a6d1f';
      x.font = '700 26px Cairo, Tahoma, sans-serif';
      x.fillText('المشروع', W / 2, 825);
      x.fillStyle = '#1c1f24';
      x.font = '700 58px Cairo, Tahoma, sans-serif';
      let projectLines = wrapText(x, String(project), W - 260);
      while (projectLines.length > 2 && parseInt(x.font) > 34) {
        x.font = `700 ${parseInt(x.font) - 6}px Cairo, Tahoma, sans-serif`;
        projectLines = wrapText(x, String(project), W - 260);
      }
      projectLines.slice(0, 3)
        .forEach((line, i) => x.fillText(line, W / 2, 900 + i * 72));
      // بطاقة بيانات المشروع: تبدأ بعد اسم المشروع مهما طال
      const cardX = 170, cardW = W - 340, rowH = 96;
      const cardY = 1045 + Math.max(0, projectLines.length - 1) * 72;
      // قيمة طويلة (عنوان مثلًا) تلتف داخل البطاقة بارتفاع ديناميكي،
      // لا تخرج عن البطاقة ولا عن الصفحة.
      x.font = '700 33px Cairo, Tahoma, sans-serif';
      const cardRows = rest.map(([label, value]) => ({
        label,
        lines: wrapText(x, String(value), cardW - 300),
      }));
      const cardH = cardRows.reduce((sum, r) => sum + Math.max(rowH, r.lines.length * 44 + 52), 0) + 40;
      x.fillStyle = '#faf7ee';
      x.beginPath(); x.roundRect(cardX, cardY, cardW, cardH, 22); x.fill();
      x.strokeStyle = '#e0d6ba'; x.lineWidth = 2;
      x.beginPath(); x.roundRect(cardX, cardY, cardW, cardH, 22); x.stroke();
      let cy = cardY + 20;
      cardRows.forEach(({ label, lines }, i) => {
        const h = Math.max(rowH, lines.length * 44 + 52);
        x.font = '700 27px Cairo, Tahoma, sans-serif';
        x.fillStyle = '#8a6d1f'; x.textAlign = 'right';
        x.fillText(label, cardX + cardW - 42, cy + 60);
        x.font = '700 33px Cairo, Tahoma, sans-serif';
        x.fillStyle = '#1c1f24'; x.textAlign = 'left';
        lines.forEach((line, li) => x.fillText(line, cardX + 42, cy + 60 + li * 44));
        cy += h;
        if (i < cardRows.length - 1) {
          x.strokeStyle = '#e7dcbd'; x.lineWidth = 1;
          x.beginPath(); x.moveTo(cardX + 34, cy + 6); x.lineTo(cardX + cardW - 34, cy + 6); x.stroke();
        }
      });
      x.textAlign = 'center'; x.fillStyle = '#6b6250';
      x.font = '400 26px Cairo, Tahoma, sans-serif';
      // التذييل لا يزاحم رقم الصفحة مهما طالت بطاقة البيانات
      const noteY = Math.min(cy + 105, H - 175);
      if (noteY > cy + 55) x.fillText('تفاصيل البنود والمستندات المرفقة في الصفحات التالية', W / 2, noteY);
      if (noteY + 35 < H - 120) {
        x.strokeStyle = '#c9a24b'; x.lineWidth = 2;
        x.beginPath(); x.moveTo(W / 2 - 150, noteY + 35); x.lineTo(W / 2 + 150, noteY + 35); x.stroke();
      }
      x.fillStyle = '#6b6250';
      x.font = '400 24px Cairo, Tahoma, sans-serif';
      x.fillText(`صفحة 1 من ${pages.length + docCanvases.length}`, W / 2, H - 92);
      images.push(c);
      return;
    }
    // علامة مائية خفيفة في قلب الصفحة خلف البنود، لا تعيق القراءة
    if (watermark) {
      const s = 780;
      x.save(); x.globalAlpha = 0.07;
      x.drawImage(watermark, W / 2 - s / 2, H / 2 - s / 2 + 60, s, s);
      x.restore();
    }
    if (logo) {
      const s = 104;
      x.drawImage(logo, W / 2 - s / 2, 18, s, s);
    }
    x.fillStyle = '#221a08'; x.textAlign = 'center';
    x.font = '700 34px Cairo, Tahoma, sans-serif';
    x.fillText('مكتب الشال للتشطيبات المعمارية', W / 2, 164);
    x.fillStyle = '#6b5a2a';
    x.font = '700 28px Cairo, Tahoma, sans-serif';
    x.fillText(st.title, W / 2, 206);
    x.fillStyle = '#c9a24b'; x.fillRect(M, 226, W - M * 2, 3);
    x.fillStyle = '#221a08'; x.fillRect(M, 233, W - M * 2, 1);

    let y = 262;
    const rule = (yy) => {
      x.strokeStyle = '#e0d6ba'; x.lineWidth = 2;
      x.beginPath(); x.moveTo(M, yy); x.lineTo(W - M, yy); x.stroke();
    };
    const moneyText = (v) => formatEGP(v).replace(' ج.م', '');

    for (const block of chunk) {
      if (block.kind === 'info') {
        for (const [label, value] of block.rows) {
          x.font = '400 28px Cairo, Tahoma, sans-serif';
          x.fillStyle = '#6b6250'; x.textAlign = 'right'; x.fillText(label, W - M, y + 30);
          x.fillStyle = '#1c1f24'; x.textAlign = 'left'; x.fillText(String(value), M, y + 30);
          rule(y + 40);
          y += 46;
        }
        y += 12;
      } else if (block.kind === 'group') {
        x.fillStyle = '#f6ecd2'; x.fillRect(M, y, W - M * 2, 48);
        x.fillStyle = '#4a3a12'; x.textAlign = 'right';
        x.font = '700 30px Cairo, Tahoma, sans-serif';
        x.fillText(block.text, W - M - 18, y + 35);
        y += block.height;
      } else if (block.kind === 'tableHead') {
        x.fillStyle = '#faf7ee'; x.fillRect(M, y, W - M * 2, 40);
        x.fillStyle = '#6b5a2a'; x.font = '700 24px Cairo, Tahoma, sans-serif';
        x.textAlign = 'right'; x.fillText('البيان', W - M - 14, y + 29);
        x.textAlign = 'center'; x.fillText('الكمية', 760, y + 29);
        x.fillText('السعر', 540, y + 29);
        x.textAlign = 'left'; x.fillText('الإجمالي', M + 14, y + 29);
        y += block.height;
      } else if (block.kind === 'detail') {
        const r = block.row;
        x.fillStyle = '#1c1f24'; x.font = '400 26px Cairo, Tahoma, sans-serif';
        x.textAlign = 'right';
        block.descLines.forEach((line, i) => x.fillText(line, W - M - 14, y + 32 + i * 34));
        x.textAlign = 'center';
        x.fillText(formatQtyUnit(r), 760, y + 33);
        x.fillText(r.unitPrice == null ? '—' : moneyText(r.unitPrice), 540, y + 33);
        x.font = '700 26px Cairo, Tahoma, sans-serif';
        x.textAlign = 'left';
        x.fillText(moneyText(r.amount), M + 14, y + 33);
        rule(y + block.height - 6);
        y += block.height;
      } else if (block.kind === 'subtotal') {
        x.fillStyle = block.discount ? '#0e7a3c' : '#4a3a12'; x.font = '700 28px Cairo, Tahoma, sans-serif';
        x.textAlign = 'right'; x.fillText(block.text, W - M - 14, y + 34);
        x.textAlign = 'left'; x.fillText(formatEGP(block.amount), M + 14, y + 34);
        rule(y + 44);
        y += block.height;
      } else if (block.kind === 'spacer') {
        y += block.height;
      } else if (block.kind === 'totalRow') {
        const { label, value } = block;
        const big = label === 'الإجمالي النهائي' || label === 'صافي المستحق';
        x.font = `700 ${big ? 34 : 28}px Cairo, Tahoma, sans-serif`;
        x.fillStyle = '#6b6250'; x.textAlign = 'right'; x.fillText(label, W - M, y + 35);
        x.fillStyle = (label === 'المحصَّل' || label === 'إجمالي خصومات البنود' || label === 'خصم تسوية الحساب') ? '#0e7a3c' : '#1c1f24';
        x.textAlign = 'left'; x.fillText(formatEGP(value), M, y + 35);
        rule(y + 46);
        y += block.height;
      }
    }

    x.fillStyle = '#6b6250'; x.textAlign = 'center';
    x.font = '400 24px Cairo, Tahoma, sans-serif';
    if (pageIndex === pages.length - 1) x.fillText('شكراً لتعاملكم معنا', W / 2, H - 80);
    x.fillText(`صفحة ${pageIndex + 1} من ${pages.length + docCanvases.length}`, W / 2, H - 42);
    images.push(c);
  });

  docCanvases.forEach((c, i) => {
    const x = c.getContext('2d');
    x.fillStyle = '#6b6250'; x.textAlign = 'center';
    x.font = '400 24px Cairo, Tahoma, sans-serif';
    x.fillText(`صفحة ${pages.length + i + 1} من ${pages.length + docCanvases.length}`, W / 2, H - 42);
    images.push(c);
  });
  return canvasesPdfBlob(images, W, H);
}

async function canvasesPdfBlob(images, W, H) {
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

// صور فواتير الطرف من كارت الطرف فقط: PDF داخلي خاص بالمكتب،
// لا يدخل كشف العميل ولا يُطبع معه أبدًا.
export async function partyInvoicesPdfBlob(partyName, documents = []) {
  try { await document.fonts.load('700 30px Cairo'); await document.fonts.load('400 22px Cairo'); } catch {}
  const W = 1240, H = 1754, M = 56;
  const pages = await documentPageCanvases(documents, W, H, M, `صور فواتير ${partyName} — داخلي`);
  pages.forEach((c, i) => {
    const x = c.getContext('2d');
    x.fillStyle = '#6b6250'; x.textAlign = 'center';
    x.font = '400 24px Cairo, Tahoma, sans-serif';
    x.fillText(`صفحة ${i + 1} من ${pages.length}`, W / 2, H - 42);
  });
  return canvasesPdfBlob(pages, W, H);
}
