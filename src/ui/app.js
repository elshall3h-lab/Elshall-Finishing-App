import { IdbAdapter } from '../db/idb-adapter.js';
import { Repo, newId } from '../db/repo.js';
import { TX_TYPES, PROJECT_STATUS, PARTY_KINDS } from '../core/schema.js';
import { projectSummary, partyLedger, officeLedger, officeBalanceAge, officeWorkTotal, finalStatementSummary, txDiscount, txGross, txNet, collectionsAfterLock } from '../core/calc.js';
import { toPiasters, formatEGP, normalizeDigits } from '../core/money.js';
import { buildTransaction, visibleFields, saveExitHash, saveNewHash } from './txform.js';
import { buildClientStatement, statementShareText, statementPdfBlob, collectStatementDocuments, formatQtyUnit, partyInvoicesPdfBlob } from './statement.js';
import { DETAIL_UNITS, normalizeUnit, qtyLabel, priceLabel, qtyUnitText } from '../core/units.js';
import { buildInternalReport, reportPdfBlob, officeBalanceDisplay, officeReportRow, officeCsv } from './report.js';
import { todayLocal, localDateStr } from '../core/date.js';
import { validateSnapshot } from '../core/snapshot.js';
import { HELP_SECTIONS, helpSectionForPath } from './help.js';
import { openDocumentCamera } from './camera.js';
import { OFFICE_LOGO } from './logo.js';
import * as Drive from '../drive.js';

// رقم الإصدار الظاهر في الشارة تحت العنوان. كل نشر جديد يزوّده واحدًا،
// ويتزامن مع اسم كاش عامل الخدمة في sw.js ونص الشارة في index.html.
const APP_VERSION = '43';

let repo;
const $ = (id) => document.getElementById(id);
const main = $('main');

// ---------- أدوات واجهة ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
  return el;
}
const toast = (msg) => { feedback('ok'); const t = $('toast'); t.textContent = msg; t.classList.add('on'); setTimeout(() => t.classList.remove('on'), 2200); };
// تراجع فوري بعد حذف/أرشفة: شريط صغير ثابت لا يسرق التركيز، وزر واضح
// 44px، ويختفي وحده. الاسترجاع الدائم موجود أيضًا في قائمة المؤرشفة.
let undoTimer;
function showUndo(msg, onUndo) {
  document.getElementById('undo-bar')?.remove();
  clearTimeout(undoTimer);
  const btn = h('button', { class: 'undo-btn', type: 'button' }, 'تراجع');
  const bar = h('div', { id: 'undo-bar', class: 'undo-bar', role: 'status' },
    h('span', {}, msg), btn);
  btn.addEventListener('click', () => guard(btn, async () => {
    await onUndo();
    bar.remove();
    toast('تم التراجع');
    render();
  }));
  document.body.append(bar);
  undoTimer = setTimeout(() => bar.remove(), 9000);
}
async function archiveTransactionWithUndo(tx, after) {
  const revisions = await repo.transactionLockedRevisions(tx.id);
  const lockedWarning = revisions.length
    ? `\n\nتنبيه: الحركة دخلت كشفًا مقفولًا (نسخة ${revisions.join('، ')}). الكشف المقفول ثابت ولن يتغير، لكن الحساب الحي سيتغير وأي قفل جديد سيصدر برقم نسخة أعلى.`
    : '';
  if (!confirm(`حذف هذه الحركة؟ ستخرج من الحسابات بأرشفة آمنة ويمكن التراجع واسترجاعها من المؤرشفة.${lockedWarning}`)) return false;
  await repo.archive('transactions', tx.id);
  if (after) after();
  showUndo('تم حذف الحركة من الحسابات', () => repo.unarchive('transactions', tx.id));
  return true;
}
const money = (p) => formatEGP(p);
const today = todayLocal; // تاريخ محلي لا UTC: فجرًا لا يرجع لأمس
const typeLabel = (t) => TX_TYPES[t]?.label ?? t;
const STATUS_AR = { active: 'جارٍ', paused: 'متوقف', done: 'منتهٍ', archived: 'مؤرشف' };
const KIND_AR = { supplier: 'مورد', craftsman: 'صنايعي', contractor: 'مقاول', other: 'أخرى' };
const KIND_PLURAL = { supplier: 'الموردون', craftsman: 'الصنايعية', contractor: 'المقاولون', other: 'أطراف أخرى' };
const TRADES = ['صنايعي عام','مبلط','سباك','حداد','نجار','كهربائي','دهان','محارة','جبس','ألوميتال','رخام','تكييف','زجاج','مورد خامات','مقاول','أخرى'];
const METHOD_AR = { cash: 'نقدي', transfer: 'تحويل', cheque: 'شيك', wallet: 'محفظة' };
const partyTrade = (p) => p.trade || (p.kind === 'supplier' ? 'مورد خامات' : p.kind === 'contractor' ? 'مقاول' : p.kind === 'craftsman' ? 'صنايعي عام' : 'أخرى');
// تصنيفات Elshall Office: الأساسية + ما يضيفه محمد بزر الزائد، محفوظة
// في meta داخل نفس قاعدة التطبيق فتدخل النسخ الاحتياطي والاستعادة.
async function officeCategories(parties = []) {
  const saved = (await repo.get('meta', 'officeCategories'))?.value;
  return [...new Set([...TRADES, ...(Array.isArray(saved) ? saved : []), ...parties.map(partyTrade)])].filter(Boolean);
}
async function addOfficeCategory(name) {
  const clean = String(name || '').trim();
  if (!clean) return '';
  const saved = (await repo.get('meta', 'officeCategories'))?.value;
  const custom = Array.isArray(saved) ? saved : [];
  if (!TRADES.includes(clean) && !custom.includes(clean)) {
    await repo.put('meta', { id: 'officeCategories', value: [...custom, clean] });
  }
  return clean;
}
// أنواع تعامل Elshall Office: الأساسية + ما يضيفه محمد بزر الزائد،
// محفوظة في meta فتدخل النسخ الاحتياطي والاستعادة.
const officeKindLabel = (k) => KIND_AR[k] || k || 'أخرى';
async function officeKinds(parties = []) {
  const saved = (await repo.get('meta', 'officeKinds'))?.value;
  return [...new Set([...PARTY_KINDS, ...(Array.isArray(saved) ? saved : []), ...parties.map((x) => x.kind)])].filter(Boolean);
}
async function addOfficeKind(name) {
  const clean = String(name || '').trim();
  if (!clean) return '';
  const existing = PARTY_KINDS.find((k) => KIND_AR[k] === clean);
  if (existing) return existing;
  const saved = (await repo.get('meta', 'officeKinds'))?.value;
  const custom = Array.isArray(saved) ? saved : [];
  if (!custom.includes(clean)) await repo.put('meta', { id: 'officeKinds', value: [...custom, clean] });
  return clean;
}
const phoneDigits = (p) => String(p.phone || '').replace(/\D/g, '');
const waHref = (p) => { const d = phoneDigits(p); return d ? `https://wa.me/${d.startsWith('20') ? d : '20' + d.replace(/^0/, '')}` : ''; };
const prefs = { sound: () => ls.get('sound') !== '0', vib: () => ls.get('vib') !== '0' };
let audioCtx;
function feedback(kind = 'tap') {
  if (prefs.vib() && navigator.vibrate) navigator.vibrate(kind === 'ok' ? [18, 40, 18] : 12);
  if (!prefs.sound()) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = kind === 'ok' ? 880 : 520; o.type = 'sine';
    g.gain.setValueAtTime(0.06, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.12);
    o.connect(g).connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + 0.13);
  } catch {}
}
// خانات الأرقام والأسعار والهاتف: لوحة إنجليزية على طول (inputmode/lang/dir)
// وأي رقم عربي يتحول إنجليزي فورًا أثناء الكتابة أو اللصق، في كل النماذج.
const NUM_ATTRS = { inputmode: 'decimal', lang: 'en', dir: 'ltr', autocomplete: 'off' };
const TEL_ATTRS = { type: 'tel', inputmode: 'tel', lang: 'en', dir: 'ltr', autocomplete: 'tel' };
document.addEventListener('input', (e) => {
  const el = e.target;
  if (!el || el.tagName !== 'INPUT') return;
  if (!el.hasAttribute('inputmode') && el.type !== 'tel') return;
  const before = el.value;
  const after = before.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/٫/g, '.');
  if (after === before) return;
  const pos = el.selectionStart;
  el.value = after;
  try { el.setSelectionRange(pos, pos); } catch {}
}, true);
// لوحة المفاتيح: ارتفاعها من visualViewport يرفع شريط الحفظ فوقها
// ويوسّع هامش تمرير الخانات، فلا يغطي الشريط أي خانة مركزة أبدًا.
// سبب قفزة v40: --kb كان يطرح offsetTop ويتحدث مع تمرير visualViewport
// نفسه، فكل تمرير من سفاري غيّر --kb فغيّر هامش التمرير فقفز النموذج.
// الآن الارتفاع ثابت من فرق النافذتين فقط وعلى resize وحده، بلا scroll.
function syncKeyboardInset() {
  const vv = window.visualViewport;
  const kb = vv ? Math.max(0, window.innerHeight - vv.height) : 0;
  document.documentElement.style.setProperty('--kb', (kb > 60 ? Math.round(kb) : 0) + 'px');
}
if (window.visualViewport) window.visualViewport.addEventListener('resize', syncKeyboardInset);
document.addEventListener('focusin', (e) => {
  const el = e.target;
  if (!el || !/INPUT|SELECT|TEXTAREA/.test(el.tagName)) return;
  // لا تمرير إلا لو الخانة محجوبة فعلًا تحت شريط الحفظ/الكيبورد،
  // وبأقل قدر وبلا قفزة للمنتصف: خانة الاسم الظاهرة لا تتحرك أصلًا.
  setTimeout(() => {
    if (document.activeElement !== el) return;
    const vv = window.visualViewport;
    const visibleBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    const r = el.getBoundingClientRect();
    const obscuredBy = r.bottom - (visibleBottom - 84);
    if (obscuredBy > 0) window.scrollBy({ top: obscuredBy, behavior: 'auto' });
    else if (r.top < 64) window.scrollBy({ top: r.top - 64, behavior: 'auto' });
  }, 350);
});
const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

// التسمية مرتبطة بخانتها (for/id) حتى يقرأها قارئ الشاشة والضغط عليها يركّز الخانة.
let fieldSeq = 0;
function field(label, input) {
  if (input && !input.id) input.id = 'field-' + (++fieldSeq);
  return h('div', {}, h('label', { for: input?.id }, label), input);
}
function select(options, value, attrs = {}) {
  const s = h('select', attrs);
  for (const [v, t] of options) s.append(h('option', { value: v, selected: v === value }, t));
  return s;
}
async function guard(btn, fn) {
  btn.disabled = true;
  try { await fn(); } catch (e) { toast(e.message || 'حدث خطأ'); } finally { btn.disabled = false; }
}
// مفاتيح المشاركة والطباعة بأيقوناتنا الثلاثية الأصلية (نفس أيقونات البرتقالي
// المتمركزة في دائرتها)، في كل المواضع: الكشف النهائي وبروفته والتقرير
// الداخلي وعرض PDF المرفق. مفتاح صغير أنيق: الأيقونة متمركزة بالضبط فوق
// التسمية، وهدف اللمس أكبر من 44، والوظائف كما هي بلا أي تغيير.
const SHARE_ICONS = {
  print: 'icons/3d-printer.png',
  pdf: 'icons/3d-pdf.png',
  share: 'icons/3d-share.png',
  whatsapp: 'icons/3d-whatsapp.png',
};
function shareKey(kind, label, sub, aria, cls = '') {
  return h('button', { class: 'share-key' + (cls ? ' ' + cls : ''), type: 'button', 'aria-label': aria },
    h('img', {
      class: 'share-key-icon', src: SHARE_ICONS[kind], alt: '', 'aria-hidden': 'true',
      width: '40', height: '40', draggable: 'false',
    }),
    h('span', { class: 'share-key-label' }, label),
    sub ? h('span', { class: 'share-key-sub' }, sub) : null);
}
// مفاتيح Elshall Office: أيقونة واضحة بلا كلام وبلا مساحة مهدورة،
// والاسم لقارئ الشاشة فقط. هدف لمس 44 والرمز متمركز في دائرته.
const OFFICE_ICONS = {
  plus: [['path', { d: 'M12 5v14M5 12h14' }]],
  phone: [['path', { d: 'M5 4h4l2 5-2.5 1.5a12 12 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z' }]],
  edit: [['path', { d: 'M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1z' }], ['path', { d: 'm14.5 6.5 3 3' }]],
  camera: [['path', { d: 'M4 8h3l2-3h6l2 3h3v11H4z' }], ['circle', { cx: '12', cy: '13', r: '3.5' }]],
  smartCamera: [['path', { d: 'M3 9h3l2-3h5l2 3h3v10H3z' }], ['circle', { cx: '10.5', cy: '14', r: '3' }], ['path', { d: 'M19 3l.7 1.8 1.8.7-1.8.7L19 8l-.7-1.8-1.8-.7 1.8-.7z' }]],
  upload: [['path', { d: 'M12 15V4m0 0L8 8m4-4 4 4' }], ['path', { d: 'M4 16v4h16v-4' }]],
  check: [['path', { d: 'M4.5 12.5l5 5L19.5 7' }]],
  chart: [['path', { d: 'M5 20V11M12 20V4M19 20v-7' }]],
  wallet: [['path', { d: 'M4 7a2 2 0 0 1 2-2h13v3' }], ['path', { d: 'M4 7v11a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1H6a2 2 0 0 1-2-2z' }], ['circle', { cx: '16.5', cy: '15', r: '1', fill: 'currentColor' }]],
  download: [['path', { d: 'M12 4v11m0 0l-4-4m4 4l4-4' }], ['path', { d: 'M4 16v4h16v-4' }]],
  x: [['path', { d: 'M6 6l12 12M18 6L6 18' }]],
  list: [['path', { d: 'M9 6h11M9 12h11M9 18h11' }], ['circle', { cx: '4.5', cy: '6', r: '1', fill: 'currentColor' }], ['circle', { cx: '4.5', cy: '12', r: '1', fill: 'currentColor' }], ['circle', { cx: '4.5', cy: '18', r: '1', fill: 'currentColor' }]],
};
// اختيار المستندات قبل الطباعة (قرار 26 ديسمبر): كل البوابات ما عدا
// بوابة المكتب تطبع كل المستندات مع ميزة اختيار متوفرة — الكل مختار
// افتراضيًا ويقدر يلغي أي مستند. صور فواتير Office لا تدخل هنا أصلًا
// لأن collectStatementDocuments يستبعدها.
const downloadBlob = (blob, name) => { const url = URL.createObjectURL(blob); const a = h('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove(); };
function docPicker(docsFn) {
  const box = h('section', { class: 'doc-picker', 'aria-label': 'اختيار المستندات للطباعة' });
  const draw = () => {
    const docs = docsFn();
    box.replaceChildren();
    if (!docs.length) { box.append(h('div', { class: 'doc-picker-head' }, 'المستندات: لا توجد')); return; }
    const count = h('span', { class: 'doc-count' });
    const update = () => { count.textContent = `${box.querySelectorAll('input:checked').length}/${docs.length} مختار`; };
    const all = h('button', { class: 'doc-mini', type: 'button' }, 'الكل');
    const none = h('button', { class: 'doc-mini', type: 'button' }, 'لا شيء');
    all.addEventListener('click', () => { box.querySelectorAll('input').forEach((i) => { i.checked = true; }); update(); });
    none.addEventListener('click', () => { box.querySelectorAll('input').forEach((i) => { i.checked = false; }); update(); });
    box.append(h('div', { class: 'doc-picker-head' },
      h('span', {}, 'المستندات مع الطباعة'), count, all, none));
    for (const d of docs) {
      const cb = h('input', { type: 'checkbox', checked: true, 'data-doc-id': d.id, 'aria-label': d.caption || d.name });
      cb.addEventListener('change', update);
      box.append(h('label', { class: 'doc-row' }, cb,
        h('span', { class: 'doc-name' }, d.caption || d.name)));
    }
    update();
  };
  draw();
  return { el: box, redraw: draw,
    selected: () => { const ids = new Set([...box.querySelectorAll('input:checked')].map((i) => i.dataset.docId));
      return docsFn().filter((d) => ids.has(d.id)); } };
}
function officeKey(icon, aria, { href = '', cls = '', target = '', label = '' } = {}) {
  const el = h(href ? 'a' : 'button', {
    class: 'office-key' + (cls ? ' ' + cls : ''), type: href ? null : 'button',
    href: href || null, target: target || null, rel: target ? 'noopener' : null, 'aria-label': aria,
  });
  if (icon === 'whatsapp') {
    el.append(h('img', { class: 'office-key-img', src: SHARE_ICONS.whatsapp, alt: '', 'aria-hidden': 'true', width: '26', height: '26', draggable: 'false' }));
  } else {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.9', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) svg.setAttribute(k, v);
    for (const [tag, attrs] of OFFICE_ICONS[icon]) {
      const node = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      svg.append(node);
    }
    el.append(svg);
  }
  if (!label) return el;
  // دلالة مكتوبة تحت الأيقونة غير الفورية (قاعدة محمد 23 ديسمبر)
  return h('span', { class: 'office-key-wrap' }, el, h('small', { class: 'office-key-label' }, label));
}
const pdfMiniIcon = () => h('img', {
  class: 'mini-3d-icon', src: SHARE_ICONS.pdf, alt: '', 'aria-hidden': 'true',
  width: '24', height: '24', draggable: 'false',
});
// بروفة الكشف كما سيظهر للعميل بالضبط: كل بند بتفاصيله (بيان وكمية
// بوحدتها متر/قطعة/عدد/مقطوعية وسعر
// وإجمالي) ومجموع كل بند، ثم الإجمالي النهائي والمحصَّل وصافي المستحق.
// نسبة إشراف المكتب ظاهرة بمبلغها لأنها تُضاف على العميل وتختفي لو صفر،
// والخصومات ظاهرة للعميل بقرار محمد: تفاصيل قبل الخصم وسطر خصم بالسالب
// ومجموع البند بعد الخصم، وبلا أرباح ولا أسماء موردين. تُعرض في أي وقت
// قبل القفل أو الطباعة.
function statementPaper(st) {
  const row = (k, v, cls = '') => h('div', { class: 'row' }, h('span', { class: 'k' }, k), h('span', { class: 'num ' + cls }, v));
  const detailTable = (group) => h('div', { class: 'statement-group' },
    h('div', { class: 'statement-group-head' }, group.name),
    h('div', { class: 'statement-table' },
      h('div', { class: 'statement-tr statement-th' },
        h('span', {}, 'البيان'), h('span', {}, 'الكمية'), h('span', {}, 'السعر'), h('span', {}, 'الإجمالي')),
      ...group.rows.map((r) => h('div', { class: 'statement-tr' },
        h('span', { class: 'statement-desc' }, r.desc),
        h('span', { class: 'num' }, formatQtyUnit(r)),
        h('span', { class: 'num' }, r.unitPrice == null ? '—' : money(r.unitPrice).replace(' ج.م', '')),
        h('span', { class: 'num statement-amount' }, money(r.amount).replace(' ج.م', ''))))),
    ...(group.discount > 0
      ? [
        h('div', { class: 'statement-subtotal' },
          h('span', {}, `مجموع ${group.name} قبل الخصم`), h('span', { class: 'num' }, money(group.grossSubtotal))),
        h('div', { class: 'statement-subtotal statement-discount' },
          h('span', {}, `خصم ${group.name}`), h('span', { class: 'num' }, money(-group.discount))),
        h('div', { class: 'statement-subtotal' },
          h('span', {}, `مجموع ${group.name} بعد الخصم`), h('span', { class: 'num' }, money(group.subtotal))),
      ]
      : [h('div', { class: 'statement-subtotal' },
        h('span', {}, `مجموع ${group.name}`), h('span', { class: 'num' }, money(group.subtotal)))]));
  return h('div', { class: 'paper' },
    h('div', { class: 'paper-head' },
      h('img', { class: 'paper-logo', src: OFFICE_LOGO, alt: 'شعار مكتب الشال للتشطيبات المعمارية' }),
      h('div', { class: 'paper-office' }, 'مكتب الشال للتشطيبات المعمارية'),
      h('div', { class: 'paper-title' }, st.title)),
    h('div', { class: 'paper-body' },
      row('المشروع', st.projectName, 'val'),
      st.client && row('العميل', st.client, 'val'),
      st.address && row('العنوان', st.address, 'val'),
      row('التاريخ', st.date, 'val'),
      st.revision != null && row('نسخة الكشف', String(st.revision), 'val'),
      ...(st.groups || []).map(detailTable),
      ...st.rows.map(([k, v]) => row(k, money(v), (k === 'المحصَّل' || k === 'إجمالي خصومات البنود' || k === 'خصم تسوية الحساب') ? 'pos' : (k === 'الإجمالي النهائي' || k === 'صافي المستحق' ? 'big' : ''))),
      h('div', { class: 'paper-foot' }, 'شكراً لتعاملكم معنا')));
}

// ---------- التوجيه ----------
const routes = [];
const route = (re, fn) => routes.push([re, fn]);
let currentHelpSection = 'home';
async function render() {
  const hash = location.hash.replace(/^#/, '') || '/';
  const path = hash.split('?')[0];
  currentHelpSection = helpSectionForPath(path);
  const query = new URLSearchParams(hash.split('?')[1] || '');
  for (const [re, fn] of routes) {
    const m = re.exec(path);
    if (m) {
      $('back').textContent = '› رجوع';
      $('back').classList.toggle('hide', path === '/');
      $('home').classList.toggle('hide', path === '/');
      $('bar').classList.toggle('is-home', path === '/');
      const out = await fn(m, query);
      $('title').textContent = out.title;
      $('title').classList.toggle('long', out.title.length > 20);
      out.view.classList.add('view'); main.replaceChildren(out.view);
      window.scrollTo(0, 0);
      return;
    }
  }
  location.hash = '#/';
}
$('back').addEventListener('click', () => {
  if ((location.hash.replace(/^#/, '') || '/') === '/') return;
  history.length > 1 ? history.back() : (location.hash = '#/');
});
// زرار الرئيسية مستقل عن الرجوع: يرجّع للرئيسية من أي شاشة مهما كان العمق.
$('home').addEventListener('click', () => { location.hash = '#/'; });
const soundBtn = $('sound');
const SOUND_ON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5L13 19V5L7.5 9.5H4z"/><path d="M16 9.2a4 4 0 0 1 0 5.6M18.4 6.8a7.4 7.4 0 0 1 0 10.4"/></svg>';
const SOUND_OFF = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5L13 19V5L7.5 9.5H4z"/><path d="m16.5 9.5 5 5m0-5-5 5"/></svg>';
const drawSound = () => { soundBtn.innerHTML = prefs.sound() ? SOUND_ON : SOUND_OFF; soundBtn.setAttribute('aria-label', prefs.sound() ? 'كتم الصوت' : 'تشغيل الصوت'); };
soundBtn.addEventListener('click', () => { ls.set('sound', prefs.sound() ? '0' : '1'); drawSound(); feedback('tap'); });
drawSound();

// ---------- المساعدة والدعم ----------
// زر «؟» ثابت في الترويسة يفتح شيت فيه توضيحات كل شاشة مرتبة،
// ويفتح على قسم الشاشة الحالية. الشاشات نفسها بلا مستطيلات تعليمات.
function openHelp() {
  closeHelp();
  const sheet = h('div', { class: 'help-overlay', id: 'help-overlay' });
  const closeBtn = h('button', { class: 'help-close', type: 'button', 'aria-label': 'إغلاق المساعدة' }, '✕');
  closeBtn.addEventListener('click', closeHelp);
  const sections = HELP_SECTIONS.map((sec) => {
    const d = h('details', { class: 'help-sec', 'data-help': sec.id },
      h('summary', {}, h('span', { class: 'help-sec-icon', 'aria-hidden': 'true' }, sec.icon), sec.title,
        sec.id === currentHelpSection ? h('span', { class: 'help-here' }, 'أنت هنا') : null),
      h('ul', {}, ...sec.points.map((pt) => h('li', {}, pt))));
    if (sec.id === currentHelpSection) d.open = true;
    return d;
  });
  const panel = h('section', { class: 'help-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'المساعدة والدعم' },
    h('div', { class: 'help-head' },
      h('div', {}, h('div', { class: 'help-title' }, 'المساعدة والدعم'),
        h('div', { class: 'help-sub' }, 'شرح كل شاشة في مكان واحد')),
      closeBtn),
    h('div', { class: 'help-body' }, ...sections,
      h('div', { class: 'help-foot' }, 'مكتب الشال للتشطيبات المعمارية — بياناتك على فونك، وخد نسخة احتياطية من الإعدادات بانتظام.')));
  sheet.append(panel);
  sheet.addEventListener('click', (e) => { if (e.target === sheet) closeHelp(); });
  document.body.append(sheet);
  document.body.classList.add('help-open');
  const here = panel.querySelector(`[data-help="${currentHelpSection}"]`);
  if (here) here.scrollIntoView({ block: 'start' });
  closeBtn.focus();
}
function closeHelp() {
  document.getElementById('help-overlay')?.remove();
  document.body.classList.remove('help-open');
}
$('help').addEventListener('click', openHelp);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeHelp(); });
window.addEventListener('hashchange', render);
document.addEventListener('click', (e) => { if (e.target.closest('button,.btn,.tile,.item')) feedback('tap'); });

// ---------- الرئيسية ----------
route(/^\/$/, async () => {
  const v = h('div');
  const manualLast = (await repo.get('meta', 'lastBackupAt'))?.value;
  const driveLast = driveCfg().enabled ? driveCfg().lastBackupAt : '';
  const last = [manualLast, driveLast].filter(Boolean).sort().at(-1);
  const days = last ? (Date.now() - new Date(last)) / 864e5 : Infinity;
  if (days > 7) {
    v.append(h('div', { class: 'banner' }, last ? 'مضى أكثر من أسبوع على آخر نسخة احتياطية.' : 'لم تأخذ نسخة احتياطية بعد.', ' ',
      h('a', { href: '#/settings' }, 'خذ نسخة الآن')));
  }
  v.append(h('div', { class: 'logoWrap' }, h('img', { class: 'logo3d', src: 'icons/icon-512.png', alt: 'مكتب الشال للتشطيبات المعمارية' })));
  const [projects, txs] = await Promise.all([repo.list('projects'), repo.list('transactions')]);
  const liveP = projects.filter((p) => !p.archived);
  // كل مشروع مستقل مبالغه وبنوده ومستنداته (قرار محمد 27 ديسمبر 2026):
  // لا إجمالي مجمّع بين المشاريع في الرئيسية أبدًا — كارت منفصل لكل
  // مشروع باسمه وإجمالي تكلفته هو وصافي مستحقه هو، والمشروع بلا حركات
  // يظهر بأصفاره. الإشراف وخصم التسوية في كشف كل مشروع لا هنا.
  v.append(h('div', { class: 'home-projects-head' },
    h('h2', {}, 'المشاريع'),
    h('span', { class: 'home-projects-count' }, String(liveP.length), ' مشروع')));
  if (!liveP.length) {
    v.append(h('div', { class: 'card home-projects-empty' }, 'لا توجد مشروعات بعد.'));
  }
  for (const p of liveP) {
    const s = projectSummary(txs.filter((t) => t.projectId === p.id), null);
    v.append(h('a', { class: 'card home-project-card', href: `#/project/${p.id}` },
      h('div', { class: 'home-project-name' }, p.name),
      h('div', { class: 'home-project-figures' },
        h('div', { class: 'home-project-figure' },
          h('small', {}, 'إجمالي التكلفة'), h('b', { class: 'num' }, money(s.cost))),
        h('div', { class: 'home-project-figure' },
          h('small', {}, 'صافي المستحق'), h('b', { class: 'num' }, money(s.netDue))))));
  }
  const tile = (href, icon, label, pri) => h('a', { class: 'tile' + (pri ? ' pri' : ''), href }, h('span', { class: 'tic' }, icon), label);
  v.append(h('div', { class: 'grid' },
    tile('#/projects', '🏗️', 'مشروعاتي'),
    tile('#/tx/new', '➕', 'إضافة مصروف', true),
    tile('#/tx/new?scan=1', '🧾', 'فاتورة: تصوير أو رفع'),
    tile('#/items', '🚪', 'بوابة البنود'),
    tile('#/statements', '🧾', 'الكشوف النهائية'),
    tile('#/parties', '👷', 'الأطراف'),
    tile('#/office-parties', '🔒', 'Elshall Office'),
    tile('#/reports', '📊', 'التقارير'),
  ));
  v.append(h('a', { class: 'btn', href: '#/settings' }, 'الإعدادات والنسخ الاحتياطي'));
  return { title: 'الرئيسية', view: v };
});
route(/^\/reports$/, async () => {
  const [projects, txs, items] = await Promise.all([repo.list('projects'), repo.list('transactions'), repo.list('items')]);
  const v = h('div');
  const itemName = Object.fromEntries(items.map((i) => [i.id, i.name]));
  // كل مشروع مستقل: بنوده وخصوماته وتكلفته ومحصّله وصافيه في قسمه هو
  // فقط، في الشاشة والطباعة، بلا أي إجمالي مجمّع بين المشاريع.
  const liveP = projects.filter((p) => !p.archived);
  const perProject = liveP.map((p) => {
    const mine = txs.filter((t) => t.projectId === p.id);
    const costTxs = mine.filter((t) => !t.archived && TX_TYPES[t.type]?.kind === 'cost');
    const byItem = new Map();
    const unitsByItem = new Map();
    for (const t of costTxs) {
      byItem.set(t.itemId || '', (byItem.get(t.itemId || '') || 0) + txNet(t));
      // كميات كل بند بوحداتها داخل مشروعه فقط: أبواب بالقطعة وألوميتال بالمتر.
      const lines = (t.details || []).length ? t.details
        : (t.qty != null ? [{ qty: t.qty, unit: t.unit }] : []);
      for (const d of lines) {
        const unit = normalizeUnit(d.unit);
        if (unit !== 'lump' && !(Number(d.qty) > 0)) continue;
        const key = t.itemId || '';
        if (!unitsByItem.has(key)) unitsByItem.set(key, new Map());
        const m = unitsByItem.get(key);
        m.set(unit, (m.get(unit) || 0) + (unit === 'lump' ? 1 : Number(d.qty)));
      }
    }
    const unitsText = (id) => [...(unitsByItem.get(id) || [])]
      .map(([unit, qty]) => unit === 'lump' ? (qty > 1 ? `${qty} مقطوعية` : 'مقطوعية') : qtyUnitText(qty, unit))
      .join('، ');
    const s = projectSummary(mine, null);
    return {
      project: p, summary: s,
      rows: [...byItem.entries()].sort((a, b) => b[1] - a[1])
        .map(([id, amt]) => ({ name: itemName[id] || 'بدون بند', amount: amt, units: unitsText(id) })),
    };
  });
  if (!perProject.length) v.append(h('div', { class: 'empty' }, 'لا توجد مشروعات.'));
  for (const { project: p, summary: s, rows } of perProject) {
    v.append(h('h2', {}, p.name));
    const c = h('div', { class: 'card' });
    if (!rows.length) c.append(h('div', { class: 'empty' }, 'لا توجد تكاليف بعد.'));
    for (const r of rows) c.append(h('div', { class: 'row' },
      h('span', { class: 'k' }, r.name, r.units && h('span', { class: 'sub' }, ` (${r.units})`)),
      h('span', { class: 'num' }, money(r.amount))));
    // سطر خصم هذا المشروع وحده، ويظهر فقط لو فيه خصم أكبر من صفر.
    if (s.discountTotal > 0) c.append(h('div', { class: 'row' },
      h('span', { class: 'k' }, 'إجمالي خصومات بنود المشروع'), h('span', { class: 'num' }, money(s.discountTotal))));
    c.append(
      h('div', { class: 'row' }, h('span', { class: 'k' }, 'إجمالي تكلفة المشروع'), h('span', { class: 'num big' }, money(s.cost))),
      h('div', { class: 'row' }, h('span', { class: 'k' }, 'المحصَّل'), h('span', { class: 'num' }, money(s.collected))),
      h('div', { class: 'row' }, h('span', { class: 'k' }, 'صافي المستحق'), h('span', { class: 'num big' }, money(s.netDue))));
    v.append(c);
  }
  // طباعة/مشاركة التقرير الداخلي: قسم منفصل لكل مشروع، بلا إجمالي عام.
  const internalReport = () => buildInternalReport({
    projects: perProject.map(({ project: p, summary: s, rows }) => ({
      name: p.name, byItem: rows, discountTotal: s.discountTotal,
      cost: s.cost, collected: s.collected, netDue: s.netDue,
    })),
  });
  const shareReport = async () => {
    const rep = internalReport();
    const blob = await reportPdfBlob(rep);
    const file = new File([blob], 'تقرير-داخلي-البنود-والتكاليف.pdf', { type: 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: rep.title, text: 'مكتب الشال للتشطيبات المعمارية — تقرير داخلي — لا يُرسل للعميل' });
    } else {
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: file.name }); document.body.append(a); a.click(); a.remove();
      toast('نزّل ملف PDF التقرير الداخلي');
    }
  };
  const printRepBtn = shareKey('print', 'طباعة التقرير', 'داخلي — PDF', 'طباعة التقرير الداخلي');
  printRepBtn.addEventListener('click', () => guard(printRepBtn, async () => {
    const blob = await reportPdfBlob(internalReport());
    const url = URL.createObjectURL(blob);
    const w = window.open(url, '_blank');
    if (!w) { const a = h('a', { href: url, download: 'تقرير-داخلي-البنود-والتكاليف.pdf' }); document.body.append(a); a.click(); a.remove(); }
  }));
  const shareRepBtn = shareKey('share', 'مشاركة', 'PDF داخلي', 'مشاركة PDF التقرير الداخلي', 'main');
  shareRepBtn.addEventListener('click', () => guard(shareRepBtn, shareReport));
  v.prepend(h('div', { class: 'share-keys share-keys2' }, printRepBtn, shareRepBtn));
  return { title: 'التقارير الداخلية', view: v };
});
route(/^\/statements$/, async () => {
  const [projects, statements] = await Promise.all([repo.list('projects'), repo.list('statements')]);
  const v = h('div');
  const finals = statements.filter((x) => x.kind === 'final').sort((a, b) => (b.approvedAt || '').localeCompare(a.approvedAt || ''));
  const c = h('div', { class: 'card' });
  if (!finals.length) c.append(h('div', { class: 'empty' }, 'لا توجد كشوف نهائية مقفولة بعد. اقفل كشفًا من داخل المشروع.'));
  for (const st of finals) {
    const p = projects.find((x) => x.id === st.projectId);
    c.append(h('a', { class: 'item', href: `#/statement/${st.projectId}/${st.revision}` },
      h('div', {}, h('div', {}, st.project?.name || p?.name || 'مشروع'), h('div', { class: 'sub' }, `نسخة ${st.revision} • ${new Date(st.approvedAt).toLocaleDateString('ar-EG-u-nu-latn')}`)),
      h('div', { class: 'num' }, money(st.summary.totalAfterProfit ?? st.summary.clientTotal))));
  }
  v.append(c);
  return { title: 'الكشوف النهائية', view: v };
});

// كشف مقفول يُبنى من لقطته هو: بيانات المشروع ورقم النسخة وتاريخ القفل
// من النسخة المقفولة لا من المشروع الحي، فتُفتح وتُطبع كما قُفلت.
// النسخ القديمة قبل تثبيت بيانات المشروع ترجع للحي كحل أخير فقط.
const lockedStatement = (closed, liveProject, items, liveTxs) => buildClientStatement(
  closed.project?.name ? closed.project : liveProject,
  closed.summary,
  { revision: closed.revision, date: localDateStr(closed.approvedAt),
    transactions: closed.lines || liveTxs, items });
// تنبيه تحصيل بعد القفل: صافي النسخة المقفولة لا يشمله فلا يُرسل بثقة.
const collectionWarning = (closed, txs) => {
  const after = collectionsAfterLock(txs, closed);
  if (!after.count) return null;
  return h('div', { class: 'banner warn-banner', role: 'alert' },
    `تنبيه: فيه تحصيل بعد قفل نسخة ${closed.revision} بمبلغ ${money(after.amount)} ` +
    'لا يشمله صافي هذه النسخة. اقفل نسخة جديدة قبل إرسال الكشف للعميل.');
};

// نسخة مقفولة بعينها: تُفتح وتُطبع وتُشارك كما قُفلت برقمها وبياناتها.
route(/^\/statement\/([^/]+)\/(\d+)$/, async (m) => {
  const [project, statements, items, attachments, allTx] = await Promise.all([
    repo.get('projects', m[1]), repo.list('statements'), repo.list('items'),
    repo.list('attachments'), repo.list('transactions')]);
  const closed = statements.find((x) => x.projectId === m[1] && x.kind === 'final'
    && x.revision === Number(m[2]));
  if (!closed) return { title: 'غير موجود', view: h('div', { class: 'empty' }, 'النسخة المقفولة غير موجودة.') };
  const liveTxs = allTx.filter((t) => t.projectId === m[1] && !t.archived);
  const st = lockedStatement(closed, project, items, liveTxs);
  const allDocs = () => collectStatementDocuments(closed.lines || liveTxs, attachments, items);
  const picker = docPicker(allDocs);
  const docs = () => picker.selected();
  const fileName = `الكشف-النهائي-نسخة-${closed.revision}-${st.projectName}.pdf`;
  const printBtn = shareKey('print', 'طباعة', 'PDF', 'طباعة النسخة المقفولة');
  printBtn.addEventListener('click', () => guard(printBtn, async () => {
    const blob = await statementPdfBlob(st, docs());
    const url = URL.createObjectURL(blob);
    if (!window.open(url, '_blank')) await downloadStatementPdf(st, fileName, docs());
  }));
  const shareBtn = shareKey('share', 'مشاركة', 'PDF', 'مشاركة PDF النسخة المقفولة', 'main');
  shareBtn.addEventListener('click', () => guard(shareBtn, () => shareStatementPdf(st, fileName, false, docs())));
  const waBtn = shareKey('whatsapp', 'واتساب', 'PDF', 'مشاركة PDF النسخة المقفولة واتساب', 'wa-key');
  waBtn.addEventListener('click', () => guard(waBtn, () => shareStatementPdf(st, fileName, true, docs())));
  const v = h('div', { class: 'preview-screen' },
    collectionWarning(closed, liveTxs),
    h('div', { class: 'share-keys' }, printBtn, shareBtn, waBtn), picker.el,
    statementPaper(st),
    h('a', { class: 'btn', href: '#/statements' }, 'كل الكشوف النهائية'));
  return { title: `كشف مقفول — نسخة ${closed.revision}`, view: v };
});

// ---------- المشروعات ----------
route(/^\/projects$/, async () => {
  const [projects, txs] = await Promise.all([repo.list('projects'), repo.list('transactions')]);
  const v = h('div');
  const live = projects.filter((p) => !p.archived);
  if (!live.length) v.append(h('div', { class: 'empty' }, 'لا توجد مشروعات بعد. أضف أول مشروع.'));
  const c = h('div', { class: 'card' });
  for (const p of live) {
    const s = projectSummary(txs.filter((t) => t.projectId === p.id), null);
    c.append(h('a', { class: 'item', href: `#/project/${p.id}` },
      h('div', {}, h('div', {}, p.name), h('div', { class: 'sub' }, [p.client, STATUS_AR[p.status]].filter(Boolean).join(' • '))),
      h('div', { class: 'num' }, money(s.cost))));
  }
  if (live.length) v.append(c);
  const search = h('input', { type: 'search', placeholder: 'ابحث عن مشروع أو عميل…', class: 'search' });
  search.addEventListener('input', () => {
    const q = search.value.trim();
    for (const el of c.children) el.style.display = !q || el.textContent.includes(q) ? '' : 'none';
  });
  if (live.length) v.prepend(search);
  const archivedCount = projects.filter((x) => x.archived).length
    + txs.filter((t) => t.archived).length;
  v.append(h('div', { class: 'actions2 compact-actions' },
    h('a', { class: 'btn pri', href: '#/project-form' }, '+ مشروع جديد'),
    h('a', { class: 'btn', href: '#/archived' }, `المؤرشفة (${archivedCount})`)));
  return { title: 'مشروعاتي', view: v };
});

route(/^\/archived$/, async () => {
  const [projects, txs, items] = await Promise.all([
    repo.list('projects'), repo.list('transactions'), repo.list('items')]);
  const projectName = Object.fromEntries(projects.map((x) => [x.id, x.name]));
  const itemName = Object.fromEntries(items.map((x) => [x.id, x.name]));
  const v = h('div');
  const archivedProjects = projects.filter((x) => x.archived);
  v.append(h('h2', {}, 'مشاريع مؤرشفة'));
  const pc = h('div', { class: 'card' });
  if (!archivedProjects.length) pc.append(h('div', { class: 'empty' }, 'لا توجد مشاريع مؤرشفة.'));
  for (const pr of archivedProjects) {
    const restore = h('button', { class: 'mini', type: 'button' }, 'استرجاع');
    restore.addEventListener('click', () => guard(restore, async () => {
      await repo.restoreProject(pr.id); toast('تم استرجاع المشروع'); render();
    }));
    pc.append(h('div', { class: 'archived-row' },
      h('a', { class: 'archived-main', href: `#/project/${pr.id}` },
        h('div', {}, pr.name), h('div', { class: 'sub' }, pr.client || 'مشروع مؤرشف')),
      restore));
  }
  v.append(pc, h('h2', {}, 'حركات محذوفة من الحسابات'));
  const archivedTxs = txs.filter((t) => t.archived)
    .sort((a, b) => (b.archivedAt || b.updatedAt || '').localeCompare(a.archivedAt || a.updatedAt || ''));
  const tc = h('div', { class: 'card' });
  if (!archivedTxs.length) tc.append(h('div', { class: 'empty' }, 'لا توجد حركات مؤرشفة.'));
  for (const t of archivedTxs) {
    const restore = h('button', { class: 'mini', type: 'button' }, 'استرجاع');
    restore.addEventListener('click', () => guard(restore, async () => {
      await repo.unarchive('transactions', t.id); toast('تم استرجاع الحركة'); render();
    }));
    tc.append(h('div', { class: 'archived-row' },
      h('div', { class: 'archived-main' },
        h('div', {}, t.description || itemName[t.itemId] || typeLabel(t.type)),
        h('div', { class: 'sub' }, [projectName[t.projectId], t.date, money(txNet(t))].filter(Boolean).join(' • '))),
      restore));
  }
  v.append(tc);
  return { title: 'المؤرشفة', view: v };
});

route(/^\/project-form(?:\/(.+))?$/, async (m) => {
  const p = (m[1] && (await repo.get('projects', m[1]))) || { id: newId(), status: 'active' };
  const f = {
    name: h('input', { value: p.name || '' }), client: h('input', { value: p.client || '' }),
    address: h('input', { value: p.address || '' }),
    start: h('input', { type: 'date', lang: 'en', dir: 'ltr', value: p.startDate || '' }), end: h('input', { type: 'date', lang: 'en', dir: 'ltr', value: p.endDate || '' }),
    budget: h('input', { ...NUM_ATTRS, value: p.budget != null ? String(p.budget / 100) : '' }),
    status: select(PROJECT_STATUS.filter((s) => s !== 'archived').map((s) => [s, STATUS_AR[s]]), p.status === 'archived' ? (p.statusBeforeArchive || 'active') : p.status),
    notes: h('textarea', {}, p.notes || ''),
  };
  const save = h('button', { class: 'btn pri' }, 'حفظ');
  save.addEventListener('click', () => guard(save, async () => {
    if (!f.name.value.trim()) throw new Error('أدخل اسم المشروع');
    await repo.put('projects', {
      ...p, name: f.name.value.trim(), client: f.client.value.trim(), address: f.address.value.trim(),
      startDate: f.start.value, endDate: f.end.value, budget: f.budget.value ? toPiasters(f.budget.value) : undefined,
      status: p.archived ? 'archived' : f.status.value,
      statusBeforeArchive: p.archived ? f.status.value : p.statusBeforeArchive,
      notes: f.notes.value.trim(),
    });
    ls.set('lastProject', p.id);
    toast('تم الحفظ');
    location.hash = `#/project/${p.id}`;
  }));
  f.notes.rows = 2;
  save.classList.add('save-small');
  const dangerActions = h('div', { class: 'danger-actions' });
  if (m[1]) {
    const state = await repo.projectDeleteState(p.id);
    if (p.archived) {
      const restore = h('button', { class: 'btn', type: 'button' }, 'استرجاع المشروع');
      restore.addEventListener('click', () => guard(restore, async () => {
        await repo.restoreProject(p.id); toast('تم استرجاع المشروع'); location.hash = `#/project/${p.id}`;
      }));
      dangerActions.append(restore);
    } else {
      const archive = h('button', { class: 'btn', type: 'button' }, 'أرشفة المشروع');
      archive.addEventListener('click', () => guard(archive, async () => {
        const warn = state.locked ? ' المشروع له كشف مقفول، فالأرشفة هي الخيار الآمن وبياناته محفوظة.' : '';
        if (!confirm(`أرشفة مشروع «${p.name}»؟ سيختفي من القوائم وتبقى بياناته قابلة للاسترجاع.${warn}`)) return;
        await repo.archiveProject(p.id, true);
        location.hash = '#/projects';
        showUndo('تمت أرشفة المشروع', () => repo.restoreProject(p.id));
      }));
      dangerActions.append(archive);
    }
    if (state.canDelete) {
      const del = h('button', { class: 'btn bad', type: 'button' },
        state.empty ? 'حذف فارغ' : 'حذف غير مكتمل');
      del.addEventListener('click', () => guard(del, async () => {
        const counts = `${state.linked.transactions.length} حركة و${state.linked.attachments.length} مرفق`;
        if (!confirm(`حذف مشروع «${p.name}» نهائيًا؟ فيه ${counts}. ستنزل نسخة أمان أولًا ويمكن التراجع فورًا.`)) return;
        if (!confirm('تأكيد أخير: حذف المشروع وبياناته غير المكتملة نهائيًا؟')) return;
        const bundle = await repo.deleteProject(p.id, true, {
          onSafety: async () => downloadJson(await snapshotForBackup(), `نسخة-أمان-قبل-حذف-مشروع-${today()}.json`),
        });
        location.hash = '#/projects';
        showUndo('تم حذف المشروع', () => repo.restoreDeletedProject(bundle));
      }));
      dangerActions.append(del);
    } else {
      dangerActions.append(h('div', { class: 'danger-note', role: 'note' },
        state.locked ? 'الحذف ممنوع: المشروع له كشف مقفول — الأرشفة فقط.'
          : 'الحذف ممنوع: المشروع مكتمل — الأرشفة فقط.'));
    }
  }
  return {
    title: m[1] ? 'تعديل المشروع' : 'مشروع جديد',
    // المهم فوق وملاحظات تحت، أزواج منظمة، وحفظ صغير لاصق فوق الكيبورد.
    view: h('div', { class: 'project-form' }, field('اسم المشروع', f.name), field('اسم العميل', f.client),
      field('العنوان', f.address),
      h('div', { class: 'pair' }, field('تاريخ البداية', f.start), field('تاريخ النهاية', f.end)),
      h('div', { class: 'pair' }, field('الميزانية التقديرية (ج.م)', f.budget), field('الحالة', f.status)),
      field('ملاحظات', f.notes), dangerActions,
      h('div', { class: 'actions2 save-actions' }, save)),
  };
});

route(/^\/project\/(.+)$/, async (m) => {
  const id = m[1];
  const p = await repo.get('projects', id);
  if (!p) return { title: 'غير موجود', view: h('div', { class: 'empty' }, 'المشروع غير موجود.') };
  ls.set('lastProject', id);
  const [allTx, items, parties] = await Promise.all([repo.list('transactions'), repo.list('items'), repo.list('parties')]);
  const txs = allTx.filter((t) => t.projectId === id && !t.archived).sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
  // الشاشة العادية بالإجمالي فقط؛ النسبة المئوية تُدخل عند قفل الكشف النهائي.
  const s = projectSummary(txs, null);
  const itemName = Object.fromEntries(items.map((i) => [i.id, i.name]));
  const partyName = Object.fromEntries(parties.map((x) => [x.id, x.name]));
  const v = h('div');
  if (p.archived) {
    const restore = h('button', { class: 'mini', type: 'button' }, 'استرجاع');
    restore.addEventListener('click', () => guard(restore, async () => {
      await repo.restoreProject(id); toast('تم استرجاع المشروع'); render();
    }));
    v.append(h('div', { class: 'banner archived-banner' }, h('span', {}, 'مشروع مؤرشف — بياناته محفوظة.'), restore));
  }
  v.append(h('div', { class: 'card' },
    h('div', { class: 'sub' }, [p.client, p.address].filter(Boolean).join(' • ')),
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'إجمالي التكلفة (الصافي)'), h('span', { class: 'num big' }, money(s.cost))),
    s.discountTotal > 0 && h('div', { class: 'row' }, h('span', { class: 'k' }, 'منها خصومات بنود'), h('span', { class: 'num' }, money(s.discountTotal))),
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'المحصَّل من العميل'), h('span', { class: 'num pos' }, money(s.collected))),
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'صافي المستحق'), h('span', { class: 'num big' }, money(s.netDue))),
    p.budget != null && h('div', { class: 'row' }, h('span', { class: 'k' }, 'الميزانية التقديرية'), h('span', { class: 'num' }, money(p.budget))),
  ));
  v.append(h('a', { class: 'btn pri', href: `#/tx/new?project=${id}` }, '+ حركة جديدة'));
  v.append(h('div', { class: 'actions2' },
    h('a', { class: 'btn', href: `#/statement-preview/${id}` }, '👁️ بروفة الكشف'),
    h('a', { class: 'btn', href: `#/final/${id}` }, 'قفل الكشف النهائي')));

  v.append(h('h2', {}, 'الحركات'));
  const list = h('div', { class: 'card' });
  if (!txs.length) list.append(h('div', { class: 'empty' }, 'لا توجد حركات.'));
  for (const t of txs) {
    list.append(h('a', { class: 'item', href: `#/tx/${t.id}` },
      h('div', {}, h('div', {}, t.description || itemName[t.itemId] || typeLabel(t.type)),
        h('div', { class: 'sub' }, [t.date, typeLabel(t.type), itemName[t.itemId], partyName[t.partyId],
          txDiscount(t) > 0 ? `قبل الخصم ${money(txGross(t))} • خصم ${money(txDiscount(t))}` : '',
          (t.details || []).map((d) => [d.desc, qtyUnitText(d.qty, d.unit) !== '—' ? qtyUnitText(d.qty, d.unit) : ''].filter(Boolean).join(' ')).filter(Boolean).join('، ')].filter(Boolean).join(' • '))),
      h('div', { class: 'num' }, money(txNet(t)))));
  }
  v.append(list);

  const archivedTxCount = allTx.filter((t) => t.projectId === id && t.archived).length;
  v.append(h('div', { class: 'actions2 compact-actions' },
    h('a', { class: 'btn', href: `#/project-form/${id}` }, 'تعديل / حذف المشروع'),
    h('a', { class: 'btn', href: '#/archived' }, `المؤرشفة (${archivedTxCount})`)));
  return { title: p.name, view: v };
});

// ---------- نموذج الحركة ----------
route(/^\/tx\/(.+)$/, async (m, q) => {
  const [projects, items, parties, allAtts] = await Promise.all([repo.list('projects'), repo.list('items'), repo.list('parties'), repo.list('attachments')]);
  const existing = m[1] === 'new' ? null : await repo.get('transactions', m[1]);
  const live = projects.filter((p) => !p.archived);
  if (!live.length) return { title: 'حركة جديدة', view: h('div', { class: 'empty' }, 'أضف مشروعاً أولاً.', h('a', { class: 'btn pri', href: '#/project-form' }, '+ مشروع جديد')) };

  const st = existing
    ? { ...existing, desc: existing.description, amount: String(txGross(existing) / 100),
        discount: txDiscount(existing) > 0 ? String(txDiscount(existing) / 100) : '',
        pay: existing.paymentStatus, method: existing.paymentMethod,
        details: (existing.details?.length ? existing.details : (existing.qty != null && existing.unitPrice != null
          ? [{ desc: existing.description || '', qty: existing.qty, unit: existing.unit, unitPrice: existing.unitPrice, amount: txGross(existing) }] : []))
          .map((d) => ({ desc: d.desc || '', unit: normalizeUnit(d.unit), qty: d.qty != null ? String(d.qty) : '', price: d.unitPrice != null ? String(d.unitPrice / 100) : '',
            total: String(d.amount / 100), _edited: !(d.qty != null && d.unitPrice != null && Math.round(d.qty * d.unitPrice) === d.amount) })) }
    : { id: newId(), projectId: q.get('project') || ls.get('lastProject') || live[0].id, date: q.get('date') || today(),
        type: TX_TYPES[q.get('type')] ? q.get('type') : (ls.get('lastType') || 'petty'), pay: 'paid', method: 'cash',
        details: [], itemId: q.get('item') || undefined, partyId: q.get('party') || undefined };
  let newFiles = [];
  // المرفقات القديمة بمفردها (attachmentId) والجديدة بقائمة (attachmentIds) متوافقة معًا.
  let keepAttIds = existing ? [...new Set([existing.attachmentId, ...(existing.attachmentIds || [])].filter(Boolean))] : [];
  const view = h('div');

  function draw() {
    const f = visibleFields(st.type);
    const body = h('div');
    const bind = (el, key) => { el.addEventListener('input', () => { st[key] = el.value; }); return el; };
    body.append(field('المشروع', bind(select(live.map((p) => [p.id, p.name]), st.projectId), 'projectId')));
    body.append(field('التاريخ', bind(h('input', { type: 'date', lang: 'en', dir: 'ltr', value: st.date }), 'date')));
    const typeSel = select(Object.entries(TX_TYPES).map(([k, d]) => [k, d.label]), st.type);
    typeSel.addEventListener('change', () => { st.type = typeSel.value; ls.set('lastType', st.type); draw(); });
    body.append(field('نوع الحركة', typeSel));

    if (f.includes('item')) {
      const opts = items.filter((i) => !i.archived).sort((a, b) => a.order - b.order).map((i) => [i.id, i.name]);
      const sel = select([['', 'اختر البند'], ...opts, ['__new', '+ بند جديد…']], st.itemId || '');
      sel.addEventListener('change', async () => {
        if (sel.value !== '__new') { st.itemId = sel.value; return; }
        const name = (prompt('اسم البند الجديد') || '').trim();
        if (!name) { sel.value = st.itemId || ''; return; }
        const rec = await repo.put('items', { name, order: items.length, archived: false });
        items.push(rec); st.itemId = rec.id; draw();
      });
      body.append(field('البند', sel));
    }
    if (f.includes('desc')) body.append(field(f.includes('details') ? 'بيان عام (اختياري)' : 'البيان', bind(h('input', { value: st.desc || '' }), 'desc')));
    let totalEl;
    if (f.includes('details')) {
      // تفاصيل اختيارية داخل نفس البند: بيان + كمية بوحدة (متر/قطعة/عدد)
      // + سعر الوحدة + إجمالي، أو مقطوعية بسعر فقط، أو بلا تفاصيل أصلًا.
      const box = h('div', { class: 'detail-box' },
        h('div', { class: 'detail-title' }, 'تفاصيل البند (اختياري)'));
      const numAr = (x) => Number(String(x || '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace('٫', '.'));
      (st.details || []).forEach((line, i) => {
        line.unit = normalizeUnit(line.unit);
        const descIn = h('input', { value: line.desc || '', placeholder: 'البيان: باب الغرفة، المطبخ…' });
        const unitSel = select(DETAIL_UNITS, line.unit);
        const qtyIn = h('input', { ...NUM_ATTRS, value: line.qty || '', placeholder: qtyLabel(line.unit) });
        const priceIn = h('input', { ...NUM_ATTRS, value: line.price || '', placeholder: priceLabel(line.unit) });
        const totalIn = h('input', { ...NUM_ATTRS, value: line.total || '', placeholder: 'الإجمالي' });
        const sync = () => {
          line.desc = descIn.value; line.qty = qtyIn.value; line.price = priceIn.value; line.total = totalIn.value;
          refreshTotal();
        };
        const autoTotal = () => {
          if (!line._edited) {
            const qv = numAr(qtyIn.value); let pv = 0;
            try { pv = toPiasters(priceIn.value || ''); } catch {}
            totalIn.value = qv > 0 && pv > 0 ? String(Math.round(qv * pv) / 100) : '';
          }
          sync();
        };
        unitSel.addEventListener('change', () => {
          line.unit = unitSel.value;
          if (line.unit === 'lump') { line.qty = ''; line.price = ''; }
          draw();
        });
        descIn.addEventListener('input', sync);
        qtyIn.addEventListener('input', autoTotal);
        priceIn.addEventListener('input', autoTotal);
        totalIn.addEventListener('input', () => { line._edited = totalIn.value.trim() !== ''; sync(); });
        const del = h('button', { class: 'del-btn', type: 'button', 'aria-label': 'حذف التفصيلة' }, '✕');
        del.addEventListener('click', () => { st.details.splice(i, 1); draw(); });
        box.append(h('div', { class: 'detail-row' },
          h('div', { class: 'detail-head' }, field('البيان', descIn), del),
          field('وحدة الكمية', unitSel),
          line.unit === 'lump'
            ? field('إجمالي المقطوعية (ج.م)', totalIn)
            : h('div', { class: 'grid3' }, field(qtyLabel(line.unit), qtyIn), field(`${priceLabel(line.unit)} (ج.م)`, priceIn), field('الإجمالي (ج.م)', totalIn))));
      });
      const addBtn = h('button', { class: 'btn', type: 'button' }, '+ إضافة تفصيلة (بيان جديد)');
      addBtn.addEventListener('click', () => { st.details = st.details || []; st.details.push({ desc: '', unit: normalizeUnit(st.details.at(-1)?.unit), qty: '', price: '', total: '', _edited: false }); draw(); });
      box.append(addBtn);
      totalEl = h('div', { class: 'row' }, h('span', { class: 'k' }, 'إجمالي البند'), h('span', { class: 'num big' }, ''));
      box.append(totalEl);
      body.append(box);
    }
    const hasDetailLines = (st.details || []).some((l) => [l.desc, l.qty, l.price, l.total].some((x) => String(x || '').trim() !== ''));
    if (f.includes('amount') && !(f.includes('details') && hasDetailLines)) {
      const amountIn = bind(h('input', { ...NUM_ATTRS, value: st.amount || '' }), 'amount');
      amountIn.addEventListener('input', () => refreshTotal());
      body.append(field(f.includes('details') ? 'السعر فقط دون تفاصيل (ج.م)' : 'المبلغ (ج.م)', amountIn));
    }
    // خانة الخصم: لو نزّلت فلوس من المورد/الصنايعي/المقاول في سعر البند.
    // مثال: بند 91,025 وخصم 25 يبقى الصافي 91,000. سطر الخصم في الملخص
    // يظهر فقط لو الخصم أكبر من صفر، ولو صفر أو فاضي يختفي تمامًا.
    let discountSummary;
    if (f.includes('discount')) {
      const discountIn = bind(h('input', { ...NUM_ATTRS, value: st.discount || '', placeholder: 'مثال: 25' }), 'discount');
      discountIn.addEventListener('input', () => refreshTotal());
      discountSummary = h('div', { class: 'detail-box discount-box' });
      body.append(
        field('خصم من المورد / الصنايعي / المقاول (ج.م) — اختياري', discountIn),
        discountSummary);
    }
    if (f.includes('party')) {
      // الطرف من قائمة منسدلة مجمّعة بالنوع، ويقدر يضيف طرفًا جديدًا
      // أو يعدّل اسم الطرف المختار ونوعه من نفس الشاشة.
      const liveParties = parties.filter((x) => !x.archived);
      const sel = h('select', {});
      sel.append(h('option', { value: '' }, 'اختر الطرف'));
      for (const kind of PARTY_KINDS) {
        const group = liveParties.filter((x) => (x.kind || 'other') === kind);
        if (!group.length) continue;
        const og = h('optgroup', { label: KIND_PLURAL[kind] });
        for (const x of group) og.append(h('option', { value: x.id, selected: x.id === st.partyId }, x.name));
        sel.append(og);
      }
      const panel = h('div', { class: 'party-panel' });
      const editBtn = h('button', { class: 'mini', type: 'button' }, '✏️ تعديل الطرف');
      const addBtn = h('button', { class: 'mini', type: 'button' }, '+ طرف جديد');
      const syncEditBtn = () => { editBtn.disabled = !st.partyId; editBtn.style.opacity = st.partyId ? '' : '.45'; };
      sel.addEventListener('change', () => { st.partyId = sel.value; panel.replaceChildren(); syncEditBtn(); });
      const openPartyPanel = (party) => {
        const nameIn = h('input', { value: party?.name || '', placeholder: 'اسم الطرف' });
        const kindSel = select(PARTY_KINDS.map((k) => [k, KIND_AR[k]]), party?.kind || 'supplier');
        const phoneIn = h('input', { ...TEL_ATTRS, value: party?.phone || '', placeholder: 'رقم الهاتف (اختياري)' });
        const saveParty = h('button', { class: 'btn pri', type: 'button' }, party ? 'حفظ تعديل الطرف' : 'إضافة الطرف واختياره');
        saveParty.addEventListener('click', () => guard(saveParty, async () => {
          const name = nameIn.value.trim();
          if (!name) throw new Error('أدخل اسم الطرف');
          const rec = await repo.put('parties', { ...(party || {}), name, kind: kindSel.value, phone: phoneIn.value.trim() });
          const ix = parties.findIndex((x) => x.id === rec.id);
          if (ix >= 0) parties[ix] = rec; else parties.push(rec);
          st.partyId = rec.id;
          toast(party ? 'تم تعديل الطرف' : 'تمت إضافة الطرف');
          draw();
        }));
        const cancelParty = h('button', { class: 'btn', type: 'button' }, 'إلغاء');
        cancelParty.addEventListener('click', () => panel.replaceChildren());
        panel.replaceChildren(h('div', { class: 'detail-box' },
          h('div', { class: 'detail-title' }, party ? 'تعديل الطرف' : 'طرف جديد'),
          field('اسم الطرف', nameIn),
          field('نوع الطرف', kindSel),
          field('رقم الهاتف', phoneIn),
          h('div', { class: 'actions2' }, saveParty, cancelParty)));
        nameIn.focus();
      };
      addBtn.addEventListener('click', () => openPartyPanel(null));
      editBtn.addEventListener('click', () => {
        const party = parties.find((x) => x.id === st.partyId);
        if (party) openPartyPanel(party);
      });
      syncEditBtn();
      body.append(field('الطرف (مورد / صنايعي / مقاول)', sel),
        h('div', { class: 'actions2' }, addBtn, editBtn), panel);
    }
    if (f.includes('pay')) body.append(field('حالة الدفع', bind(select([['paid', 'مدفوع'], ['credit', 'آجل (يُسجَّل على الطرف)']], st.pay), 'pay')));
    if (f.includes('method') || (f.includes('pay'))) {
      body.append(field('طريقة الدفع', bind(select([['cash', 'نقداً'], ['transfer', 'تحويل'], ['cheque', 'شيك'], ['wallet', 'محفظة']], st.method || 'cash'), 'method')));
    }
    // تصوير بالكاميرا، أو رفع صورة/PDF من الملفات أو الصور — أكثر من ملف إن لزم.
    const attBox = h('div', { class: 'detail-box' },
      h('div', { class: 'detail-title' }, 'فاتورة الحركة (اختياري)'));
    const fileList = h('div', { class: 'att-list' });
    const fmtSize = (n) => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
    const openBlob = (blob) => { const url = URL.createObjectURL(blob); window.open(url, '_blank'); };
    function drawAttList() {
      fileList.replaceChildren();
      for (const attId of keepAttIds) {
        const att = allAtts.find((a) => a.id === attId);
        const isPdf = (att?.mime || '').includes('pdf') || /\.pdf$/i.test(att?.name || '');
        const viewBtn = h('button', { class: 'mini', type: 'button' },
          ...(isPdf ? [pdfMiniIcon(), 'عرض PDF'] : ['🖼️ عرض الصورة']));
        viewBtn.addEventListener('click', () => guard(viewBtn, async () => {
          const rec = att?.blob ? att : await repo.get('attachments', attId);
          if (!rec?.blob) throw new Error('المرفق غير موجود');
          openBlob(rec.blob);
        }));
        const rmBtn = h('button', { class: 'mini bad', type: 'button' }, 'إزالة');
        rmBtn.addEventListener('click', () => { keepAttIds = keepAttIds.filter((x) => x !== attId); drawAttList(); });
        fileList.append(h('div', { class: 'att-row' },
          h('span', { class: 'att-name' }, att?.name || 'فاتورة مرفقة'), viewBtn, rmBtn));
      }
      newFiles.forEach((file, i) => {
        const isPdf = file.type.includes('pdf') || /\.pdf$/i.test(file.name);
        const viewBtn = h('button', { class: 'mini', type: 'button' },
          ...(isPdf ? [pdfMiniIcon(), 'معاينة PDF'] : ['🖼️ معاينة']));
        viewBtn.addEventListener('click', () => openBlob(file));
        const rmBtn = h('button', { class: 'mini bad', type: 'button' }, 'إزالة');
        rmBtn.addEventListener('click', () => { newFiles.splice(i, 1); drawAttList(); });
        fileList.append(h('div', { class: 'att-row' },
          h('span', { class: 'att-name' }, `${file.name} (${fmtSize(file.size)})`), viewBtn, rmBtn));
      });
      if (!keepAttIds.length && !newFiles.length)
        fileList.append(h('div', { class: 'hint' }, 'لا توجد فاتورة مرفقة بعد.'));
    }
    const pickFiles = (input) => {
      for (const file of input.files) {
        const ok = file.type.startsWith('image/') || file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
        if (!ok) { toast(`«${file.name}» ليس صورة ولا PDF`); continue; }
        if (file.size > 25 * 1048576) { toast(`«${file.name}» أكبر من 25 MB`); continue; }
        newFiles.push(file);
      }
      input.value = '';
      drawAttList();
      if (newFiles.length) toast('تم اختيار الملف، سيُحفظ مع الحركة');
    };
    const camIn = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'hidden-file' });
    camIn.addEventListener('change', () => pickFiles(camIn));
    const upIn = h('input', { type: 'file', accept: 'image/*,application/pdf,.pdf', multiple: true, class: 'hidden-file' });
    upIn.addEventListener('change', () => pickFiles(upIn));
    const camBtn = h('button', { class: 'btn', type: 'button' }, '📷 تصوير الفاتورة');
    camBtn.addEventListener('click', () => camIn.click());
    const upBtn = h('button', { class: 'btn', type: 'button' }, '📁 رفع صورة أو PDF من الفون');
    upBtn.addEventListener('click', () => upIn.click());
    // كاميرا الشال الذكية: معاينة وزوايا وقص ومنظور وبوابة وضوح، وتحفظ
    // الأصل والمصححة معًا. تصوير النظام والرفع يفضلان بديلين دائمين.
    const smartBtn = h('button', { class: 'btn pri', type: 'button' }, '✨ كاميرا الشال الذكية');
    smartBtn.addEventListener('click', () => guard(smartBtn, async () => {
      await openDocumentCamera({
        onSystemCamera: () => camIn.click(),
        onSave: async ({ originalFile, correctedFile }) => {
          newFiles.push(originalFile, correctedFile);
          drawAttList();
          toast('تم حفظ أصل الفاتورة والمصححة — سيُحفظان مع الحركة');
        },
      });
    }));
    attBox.append(smartBtn, h('div', { class: 'actions2' }, camBtn, upBtn), camIn, upIn, fileList);
    body.append(attBox);
    drawAttList();
    body.append(field('ملاحظات (اختياري)', bind(h('textarea', {}, st.notes || ''), 'notes')));

    // زرارين حفظ: «حفظ وجديد» يفضل في نفس البوابة جاهزًا لحركة جديدة،
    // و«حفظ وخروج» يخرج لبوابة نفس البند — لا لكل حركات المشروع.
    // قفل مشترك يمنع تكرار الحفظ عند الضغط المتكرر على أي زرار.
    const saveNew = h('button', { class: 'btn pri', type: 'button' }, '💾 حفظ وجديد');
    const saveExit = h('button', { class: 'btn', type: 'button' }, 'حفظ وخروج');
    let saving = false;
    const doSave = async (btn, stayNew) => {
      if (saving) return;
      saving = true;
      saveNew.disabled = true; saveExit.disabled = true;
      try {
        const tx = buildTransaction(st);
        const attIds = [...keepAttIds];
        for (const file of newFiles) {
          const att = await repo.put('attachments', { id: newId(), transactionId: tx.id, projectId: tx.projectId, name: file.name, mime: file.type, blob: file });
          attIds.push(att.id);
        }
        tx.attachmentIds = attIds;
        tx.attachmentId = attIds[0] || undefined;
        await repo.put('transactions', tx);
        ls.set('lastProject', tx.projectId);
        ls.set('lastType', tx.type);
        toast(stayNew ? 'تم الحفظ — حركة جديدة في نفس البوابة' : 'تم الحفظ');
        const target = stayNew ? saveNewHash(tx) : saveExitHash(tx);
        if (location.hash === target) render(); else location.hash = target;
      } catch (e) {
        toast(e.message || 'حدث خطأ');
        saving = false;
        saveNew.disabled = false; saveExit.disabled = false;
      }
    };
    saveNew.addEventListener('click', () => doSave(saveNew, true));
    saveExit.addEventListener('click', () => doSave(saveExit, false));
    body.append(h('div', { class: 'actions2 save-actions' }, saveNew, saveExit));

    if (existing) {
      if (TX_TYPES[existing.type].kind === 'cost') {
        const rs = select(items.filter((i) => !i.archived).map((i) => [i.id, i.name]), existing.itemId, { 'aria-label': 'البند المراد ترحيل الحركة إليه' });
        const rb = h('button', { class: 'btn' }, 'ترحيل إلى هذا البند');
        rb.addEventListener('click', () => guard(rb, async () => {
          if (!confirm('ترحيل الحركة إلى البند المختار؟ سيتم أخذ نسخة احتياطية أولاً.')) return;
          await repo.reclassifyTransaction(existing.id, rs.value, true);
          toast('تم الترحيل'); render();
        }));
        body.append(h('h2', {}, 'ترحيل الحركة إلى بند آخر'), rs, rb);
      }
      const ab = h('button', { class: 'btn bad', type: 'button' }, '🗑 حذف الحركة');
      ab.addEventListener('click', () => guard(ab, async () => {
        await archiveTransactionWithUndo(existing, () => { location.hash = `#/project/${existing.projectId}`; });
      }));
      body.append(ab);
    }
    view.replaceChildren(body);
    refreshTotal();
    function refreshTotal() {
      const detailLines = (st.details || []).filter((l) =>
        [l.desc, l.qty, l.price, l.total].some((x) => String(x || '').trim() !== ''));
      let gross = 0;
      if (detailLines.length) {
        for (const l of detailLines) { try { gross += toPiasters(l.total || ''); } catch {} }
      } else {
        try { gross = toPiasters(st.amount || ''); } catch {}
      }
      if (totalEl) totalEl.lastChild.textContent = money(gross);
      if (!discountSummary) return;
      let discount = 0;
      try { discount = String(st.discount || '').trim() === '' ? 0 : toPiasters(st.discount); } catch {}
      const row = (k, v, cls = '') => h('div', { class: 'row' }, h('span', { class: 'k' }, k), h('span', { class: 'num ' + cls }, v));
      discountSummary.replaceChildren(
        row('إجمالي البند قبل الخصم', money(gross)),
        // إن كان هناك خصم يظهر، ولو مفيش يختفي.
        ...(discount > 0 ? [row('خصم', money(discount))] : []),
        row('الصافي بعد الخصم', money(Math.max(0, gross - discount)), 'big'));
    }
  }
  draw();
  return { title: existing ? 'تعديل حركة' : 'حركة جديدة', view };
});


// تنزيل/مشاركة PDF كشف العميل أو بروفته بنفس التنسيق واللوجو.
// واتساب: مشاركة ملف PDF فقط مع سطر تعريفي قصير (المكتب والمشروع)،
// وإلا تنزيل الملف وفتح واتساب بنفس السطر ليُرفق الملف يدويًا.
async function downloadStatementPdf(st, fileName, documents = []) {
  const blob = await statementPdfBlob(st, documents);
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: fileName });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return blob;
}
async function shareStatementPdf(st, fileName, viaWhatsApp = false, documents = []) {
  const blob = await statementPdfBlob(st, documents);
  const file = new File([blob], fileName, { type: 'application/pdf' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    await navigator.share({ files: [file], title: st.title, text: statementShareText(st) });
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: fileName });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  if (viaWhatsApp) {
    window.open('https://wa.me/?text=' + encodeURIComponent(statementShareText(st)), '_blank');
    toast('نزّل ملف PDF البروفة، أرفقه في واتساب');
  } else {
    toast('نزّل ملف PDF البروفة');
  }
}

// ---------- بروفة الكشف في أي وقت ----------
// الاطلاع على شكل الكشف قبل القفل أو الطباعة، مع تنزيل/مشاركة PDF البروفة
// وواتساب في أي وقت. نسبة إشراف المكتب للبروفة اختيارية هنا (لا تُحفظ ولا
// تقفل الكشف) وتظهر للعميل بمبلغها لو حُدّدت، وتختفي لو صفر أو فارغة.
route(/^\/statement-preview\/(.+)$/, async (m) => {
  const id = m[1];
  const p = await repo.get('projects', id);
  if (!p) return { title: 'غير موجود', view: h('div', { class: 'empty' }, 'المشروع غير موجود.') };
  const [allTx, statements, items, attachments] = await Promise.all([repo.list('transactions'), repo.list('statements'), repo.list('items'), repo.list('attachments')]);
  const txs = allTx.filter((t) => t.projectId === id && !t.archived);
  const closed = statements.filter((x) => x.projectId === id && x.kind === 'final')
    .sort((a, b) => b.revision - a.revision)[0];
  const allStatementDocuments = () => collectStatementDocuments(closed ? (closed.lines || txs) : txs, attachments, items);
  const picker = docPicker(allStatementDocuments);
  const statementDocuments = () => picker.selected();
  const pctIn = h('input', { ...NUM_ATTRS, placeholder: '10', value: '', 'aria-label': 'نسبة إشراف المكتب للبروفة' });
  const settleIn = h('input', { ...NUM_ATTRS, placeholder: '0', value: '', 'aria-label': 'خصم تسوية الحساب للبروفة بالجنيه' });
  const pctBp = () => {
    const raw = String(pctIn.value || '').trim();
    if (raw === '') return 0;
    const n = Number(raw.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace('٫', '.'));
    return Number.isFinite(n) ? Math.round(n * 100) : null;
  };
  const settlePiasters = () => {
    const raw = String(settleIn.value || '').trim();
    if (raw === '') return 0;
    try {
      const v = toPiasters(raw);
      return v >= 0 ? v : null;
    } catch { return null; }
  };
  const previewStatement = () => {
    if (closed) return lockedStatement(closed, p, items, txs);
    const bp = pctBp();
    if (bp == null || bp < 0 || bp > 10000) throw new Error('أدخل نسبة إشراف المكتب بين 0 و 100، أو اتركها فارغة');
    const settle = settlePiasters();
    if (settle == null) throw new Error('أدخل خصم تسوية الحساب مبلغًا صحيحًا أو اتركه فارغًا');
    return buildClientStatement(p, finalStatementSummary(txs, bp, settle), { draft: true, transactions: txs, items });
  };
  const paperBox = h('div');
  const settleMsg = h('div', { class: 'preview-settle-msg', role: 'alert' });
  const drawPaper = () => {
    let st;
    try { st = previewStatement(); settleMsg.textContent = ''; }
    catch (e) {
      settleMsg.textContent = e.message || '';
      st = buildClientStatement(p, finalStatementSummary(txs, 0), { draft: true, transactions: txs, items });
    }
    paperBox.replaceChildren(statementPaper(st));
  };
  pctIn.addEventListener('input', drawPaper);
  settleIn.addEventListener('input', drawPaper);
  const fileName = () => `${closed ? 'الكشف-النهائي' : 'بروفـة-الكشف'}-${p.name}.pdf`;
  // مفاتيح ذكية صغيرة أنيقة بأيقوناتنا الثلاثية الأصلية، بلا أزرار ضخمة ملونة.
  const downloadBtn = shareKey('pdf', 'تنزيل', 'PDF', 'تنزيل PDF البروفة');
  downloadBtn.addEventListener('click', () => guard(downloadBtn, async () => {
    const docs = statementDocuments();
    await downloadStatementPdf(previewStatement(), fileName(), docs);
    toast(docs.length ? `نزّل PDF الكشف بالمستندات (${docs.length})` : 'نزّل ملف PDF البروفة');
  }));
  const shareBtn = shareKey('share', 'مشاركة', 'PDF', 'مشاركة PDF البروفة', 'main');
  shareBtn.addEventListener('click', () => guard(shareBtn, () => shareStatementPdf(previewStatement(), fileName(), false, statementDocuments())));
  const waBtn = shareKey('whatsapp', 'واتساب', 'PDF', 'مشاركة PDF البروفة واتساب', 'wa-key');
  waBtn.addEventListener('click', () => guard(waBtn, () => shareStatementPdf(previewStatement(), fileName(), true, statementDocuments())));
  const tools = h('section', { class: 'preview-tools', 'aria-label': 'أدوات بروفة الكشف' },
    h('div', { class: 'preview-tools-head' },
      h('span', { class: 'preview-tools-title' }, 'أدوات الكشف'),
      h('span', { class: 'preview-chip' }, closed ? `نسخة مقفولة ${closed.revision}` : 'بروفـة قبل القفل')),
    ...(closed ? [] : [
      h('div', { class: 'preview-pct' },
        h('label', { class: 'preview-pct-label' }, 'نسبة إشراف المكتب %'),
        h('div', { class: 'preview-pct-box' }, pctIn, h('span', { class: 'preview-pct-sign' }, '%'))),
      h('div', { class: 'preview-pct' },
        h('label', { class: 'preview-pct-label' }, 'خصم تسوية الحساب',
          h('small', {}, 'فكة أو مبلغ صغير لتسوية المستحق')),
        h('div', { class: 'preview-pct-box' }, settleIn, h('span', { class: 'preview-pct-sign preview-settle-sign' }, 'ج.م'))),
      settleMsg,
    ]),
    h('div', { class: 'share-keys preview-keys' }, downloadBtn, shareBtn, waBtn), picker.el);
  const v = h('div', { class: 'preview-screen' },
    tools,
    closed ? collectionWarning(closed, txs) : null,
    paperBox,
    h('div', { class: 'preview-foot' },
      h('a', { class: 'preview-final', href: `#/final/${id}` }, closed ? 'قفل كشف جديد' : 'قفل الكشف النهائي'),
      h('a', { class: 'preview-back', href: `#/project/${id}` }, 'رجوع للمشروع')));
  drawPaper();
  return { title: 'بروفـة الكشف — ' + p.name, view: v };
});

// ---------- قفل الكشف النهائي ----------
// نسبة إشراف المكتب تُدخل هنا عند القفل وتُضاف على الإجمالي وتظهر للعميل بمبلغها.
route(/^\/final\/(.+)$/, async (m) => {
  const id = m[1];
  const p = await repo.get('projects', id);
  if (!p) return { title: 'غير موجود', view: h('div', { class: 'empty' }, 'المشروع غير موجود.') };
  const [allTx, statements, items, attachments] = await Promise.all([repo.list('transactions'), repo.list('statements'), repo.list('items'), repo.list('attachments')]);
  const txs = allTx.filter((t) => t.projectId === id && !t.archived);
  const closed = statements.filter((x) => x.projectId === id && x.kind === 'final')
    .sort((a, b) => b.revision - a.revision)[0];
  const v = h('div');
  const pctIn = h('input', { ...NUM_ATTRS, placeholder: '10', value: '' });
  const settleIn = h('input', { ...NUM_ATTRS, placeholder: '0', value: '', 'aria-label': 'خصم تسوية الحساب بالجنيه' });
  const rows = h('div', { class: 'card' });
  const pctBp = () => {
    const n = Number(String(pctIn.value || '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace('٫', '.'));
    return pctIn.value.trim() !== '' && Number.isFinite(n) ? Math.round(n * 100) : null;
  };
  const settlePiasters = () => {
    const raw = String(settleIn.value || '').trim();
    if (raw === '') return 0;
    try {
      const v = toPiasters(raw);
      return v >= 0 ? v : null;
    } catch { return null; }
  };
  function drawRows() {
    const bp = pctBp();
    const settle = settlePiasters();
    let sum;
    let settleError = '';
    try { sum = finalStatementSummary(txs, bp ?? 0, settle ?? 0); }
    catch (e) { settleError = e.message || ''; sum = finalStatementSummary(txs, bp ?? 0); }
    const showSettle = bp != null && sum.settlementDiscount > 0;
    rows.replaceChildren(
      h('div', { class: 'row' }, h('span', { class: 'k' }, 'إجمالي التكلفة'), h('span', { class: 'num' }, money(sum.cost))),
      // صفر يعني لا إضافة ولا سطر لنسبة إشراف المكتب.
      ...(bp === 0 || bp == null ? [] : [h('div', { class: 'row' }, h('span', { class: 'k' }, 'الإجمالي بعد نسبة إشراف المكتب'), h('span', { class: 'num big' }, money(sum.totalBeforeSettlement)))]),
      ...(showSettle ? [
        h('div', { class: 'row' }, h('span', { class: 'k' }, 'خصم تسوية الحساب'), h('span', { class: 'num pos' }, money(-sum.settlementDiscount))),
        h('div', { class: 'row' }, h('span', { class: 'k' }, 'الإجمالي النهائي'), h('span', { class: 'num big' }, money(sum.totalAfterProfit))),
      ] : []),
      ...(settleError && settleIn.value.trim() !== ''
        ? [h('div', { class: 'preview-settle-msg', role: 'alert' }, settleError)] : []),
      h('div', { class: 'row' }, h('span', { class: 'k' }, 'المحصَّل من العميل'), h('span', { class: 'num pos' }, money(sum.collected))),
      h('div', { class: 'row' }, h('span', { class: 'k' }, 'صافي المستحق'), h('span', { class: 'num big' }, money(bp == null ? sum.cost - sum.collected : sum.netDue))),
    );
  }
  pctIn.addEventListener('input', () => { drawRows(); drawPreview(); });
  settleIn.addEventListener('input', () => { drawRows(); drawPreview(); });
  const closeBtn = h('button', { class: 'btn pri' }, 'قفل الكشف النهائي واعتماده');
  closeBtn.addEventListener('click', () => guard(closeBtn, async () => {
    const bp = pctBp();
    if (bp == null || bp < 0 || bp > 10000) throw new Error('أدخل نسبة إشراف المكتب بين 0 و 100');
    const settle = settlePiasters();
    if (settle == null) throw new Error('أدخل خصم تسوية الحساب مبلغًا صحيحًا أو اتركه فارغًا');
    finalStatementSummary(txs, bp, settle); // يرفض خصمًا أكبر من صافي المستحق قبل القفل
    if (!confirm(settle > 0
      ? `قفل الكشف النهائي واعتماده بنسبة إشراف المكتب وخصم تسوية حساب ${money(settle)}؟ سيُحفظ كنسخة ثابتة.`
      : 'قفل الكشف النهائي واعتماده بنسبة إشراف المكتب المدخلة؟ سيُحفظ كنسخة ثابتة.')) return;
    await repo.approveStatement(id, 'final', true, bp, settle);
    toast('تم قفل الكشف النهائي');
    render();
  }));
  v.append(field('نسبة إشراف المكتب %', pctIn), field('خصم تسوية الحساب (ج.م)', settleIn), rows, closeBtn);
  drawRows();
  // طباعة ومشاركة كشف العميل المفصّل بالبنود والخصومات، بلا أرباح ولا أسماء موردين.
  const clientStatement = () => {
    const bp = pctBp();
    const settle = settlePiasters();
    if (closed && bp == null && settleIn.value.trim() === '') return lockedStatement(closed, p, items, txs);
    if (bp == null || bp < 0 || bp > 10000) throw new Error('اكتب نسبة إشراف المكتب أولًا (أو صفر)، أو اقفل الكشف ثم اطبعه');
    if (settle == null) throw new Error('أدخل خصم تسوية الحساب مبلغًا صحيحًا أو اتركه فارغًا');
    return buildClientStatement(p, finalStatementSummary(txs, bp, settle), { draft: true, transactions: txs, items });
  };
  // المستندات المرفقة بحركات الكشف تخرج بعد صفحاته في نفس ملف PDF
  // للطباعة والمشاركة وواتساب — كانت لا تُمرَّر أصلًا فلا تظهر.
  const allStatementDocuments = () => collectStatementDocuments(
    (closed && pctBp() == null && settleIn.value.trim() === '') ? (closed.lines || txs) : txs,
    attachments, items);
  const picker = docPicker(allStatementDocuments);
  const statementDocuments = () => picker.selected();
  // بروفة الكشف لحظيًا أثناء كتابة نسبة إشراف المكتب، قبل القفل أو الطباعة.
  const previewBox = h('div');
  function drawPreview() {
    const bp = pctBp();
    const settle = settlePiasters();
    let st;
    try {
      if (closed && bp == null && settleIn.value.trim() === '') st = lockedStatement(closed, p, items, txs);
      else if (bp != null && bp >= 0 && bp <= 10000 && settle != null) st = buildClientStatement(p, finalStatementSummary(txs, bp, settle), { draft: true, transactions: txs, items });
      else st = buildClientStatement(p, finalStatementSummary(txs, 0), { draft: true, transactions: txs, items });
    } catch {
      st = buildClientStatement(p, finalStatementSummary(txs, bp ?? 0), { draft: true, transactions: txs, items });
    }
    previewBox.replaceChildren(h('h2', {}, '👁️ بروفة الكشف كما سيظهر للعميل'), statementPaper(st));
  }
  const sharePdf = async (viaWhatsApp) => {
    const st = clientStatement();
    const blob = await statementPdfBlob(st, statementDocuments());
    const file = new File([blob], `الكشف-النهائي-${p.name}.pdf`, { type: 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: st.title, text: statementShareText(st) });
    } else {
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: file.name }); document.body.append(a); a.click(); a.remove();
      if (viaWhatsApp) {
        window.open('https://wa.me/?text=' + encodeURIComponent(statementShareText(st)), '_blank');
        toast('نزّل ملف PDF، أرفقه في واتساب يدويًا');
      } else {
        toast('نزّل ملف PDF');
      }
    }
  };
  const printBtn = shareKey('print', 'طباعة', 'PDF', 'طباعة الكشف النهائي');
  printBtn.addEventListener('click', () => guard(printBtn, async () => {
    const st = clientStatement();
    const blob = await statementPdfBlob(st, statementDocuments());
    const url = URL.createObjectURL(blob);
    const w = window.open(url, '_blank');
    if (!w) { const a = h('a', { href: url, download: `الكشف-النهائي-${p.name}.pdf` }); document.body.append(a); a.click(); a.remove(); }
  }));
  const shareBtn = shareKey('share', 'مشاركة', 'PDF', 'مشاركة PDF الكشف النهائي', 'main');
  shareBtn.addEventListener('click', () => guard(shareBtn, () => sharePdf(false)));
  const waBtn = shareKey('whatsapp', 'واتساب', 'PDF', 'مشاركة PDF الكشف النهائي واتساب', 'wa-key');
  waBtn.addEventListener('click', () => guard(waBtn, () => sharePdf(true)));
  v.append(h('div', { class: 'share-keys' }, printBtn, shareBtn, waBtn), picker.el, previewBox);
  drawPreview();
  if (closed) {
    const sm = closed.summary;
    const warn = collectionWarning(closed, txs);
    if (warn) v.append(warn);
    const versions = statements.filter((x) => x.projectId === id && x.kind === 'final')
      .sort((a, b) => b.revision - a.revision);
    if (versions.length > 1) {
      const vc = h('div', { class: 'card' });
      for (const ver of versions) {
        vc.append(h('a', { class: 'item', href: `#/statement/${id}/${ver.revision}` },
          h('div', {}, h('div', {}, `نسخة ${ver.revision}`),
            h('div', { class: 'sub' }, new Date(ver.approvedAt).toLocaleDateString('ar-EG-u-nu-latn'))),
          h('div', { class: 'num' }, money(ver.summary.totalAfterProfit ?? ver.summary.clientTotal))));
      }
      v.append(h('h2', {}, 'النسخ المقفولة'), vc);
    }
    v.append(h('h2', {}, `آخر كشف نهائي مقفول (نسخة ${closed.revision})`),
      h('div', { class: 'card' },
        h('div', { class: 'row' }, h('span', { class: 'k' }, 'تاريخ القفل'), h('span', {}, new Date(closed.approvedAt).toLocaleString('ar-EG-u-nu-latn'))),
        ...((sm.profit?.percentBp ?? 0) > 0
          ? [h('div', { class: 'row' }, h('span', { class: 'k' }, 'نسبة إشراف المكتب'), h('span', { class: 'num' }, `${sm.profit.percentBp / 100}%`))]
          : []),
        ...((sm.settlementDiscount ?? 0) > 0
          ? [h('div', { class: 'row' }, h('span', { class: 'k' }, 'خصم تسوية الحساب'), h('span', { class: 'num pos' }, money(-sm.settlementDiscount)))]
          : []),
        h('div', { class: 'row' }, h('span', { class: 'k' }, 'الإجمالي النهائي'), h('span', { class: 'num big' }, money(sm.totalAfterProfit ?? sm.clientTotal))),
        h('div', { class: 'row' }, h('span', { class: 'k' }, 'المحصَّل من العميل'), h('span', { class: 'num pos' }, money(sm.collected))),
        h('div', { class: 'row' }, h('span', { class: 'k' }, 'صافي المستحق'), h('span', { class: 'num big' }, money(sm.netDue)))));
  }
  return { title: 'الكشف النهائي — ' + p.name, view: v };
});

// ---------- بوابات البنود ----------
// كل بند له بوابة خاصة: حركاته مصنفة بمشروعها ومبلغه داخل كل مشروع منفصلًا بلا إجمالي مجمّع، وكل حركة قابلة للتعديل والأرشفة من بوابتها.
route(/^\/items$/, async () => {
  const [items, txs, projects] = await Promise.all([repo.list('items'), repo.list('transactions'), repo.list('projects')]);
  const pn = Object.fromEntries(projects.map((x) => [x.id, x.name]));
  const v = h('div');
  const live = items.filter((i) => !i.archived).sort((a, b) => a.order - b.order);
  const grid = h('div', { class: 'grid' });
  for (const i of live) {
    const mine = txs.filter((t) => t.itemId === i.id && !t.archived && TX_TYPES[t.type]?.kind === 'cost');
    // لا إجمالي بند مجمّع بين المشاريع: البوابة تقول حركاتها ومشاريعها فقط،
    // ومبلغ كل مشروع داخل بوابته منفصلًا عن غيره.
    const projIds = [...new Set(mine.map((t) => t.projectId))];
    const tileSub = !mine.length ? 'لا حركات بعد'
      : projIds.length === 1 ? (pn[projIds[0]] || 'مشروع واحد')
      : `${projIds.length} مشاريع منفصلة`;
    const ICONS = [['ألوميتال','🪟'],['رخام','🪨'],['سيراميك','⬜'],['بورسلين','⬜'],['دهان','🎨'],['كهرب','💡'],['سباك','🚿'],['نجار','🚪'],['أبواب','🚪'],['جبس','🏛️'],['أسقف','🏛️'],['عزل','🛡️'],['حداد','🔩'],['تكييف','❄️'],['زجاج','🪞'],['أرضي','🟫'],['بناء','🧱'],['محارة','🧱'],['تكسير','⛏️'],['نظافة','🧹'],['تسليم','🔑']];
    const icon = (ICONS.find(([k]) => i.name.includes(k)) || [null, '🧱'])[1];
    const del = h('button', { class: 'gate-del', type: 'button' }, '🗑 حذف البوابة');
    del.addEventListener('click', () => guard(del, async () => {
      const linked = txs.filter((t) => t.itemId === i.id);
      if (linked.length) {
        alert(`لا يمكن حذف بوابة «${i.name}» لأن فيها ${linked.length} حركة. عدّل اسمها من داخل البوابة أو انقل حركاتها لبوابة تانية الأول.`);
        return;
      }
      if (!confirm(`حذف بوابة «${i.name}» الفاضية نهائيًا؟`)) return;
      await repo.deleteEmptyItem(i.id, true);
      toast('تم حذف البوابة'); render();
    }));
    grid.append(h('div', { class: 'gate-wrap' },
      h('a', { class: 'tile gate' + (mine.length ? ' live' : ''), href: `#/item/${i.id}` },
        mine.length ? h('span', { class: 'badge' }, String(mine.length)) : null,
        h('span', { class: 'tic' }, icon), h('span', { class: 'gname' }, i.name),
        h('small', {}, tileSub)),
      del));
  }
  const search = h('input', { type: 'search', placeholder: 'ابحث عن بند… ألوميتال، دهانات…', class: 'search' });
  search.addEventListener('input', () => { const q = search.value.trim();
    for (const el of grid.children) el.style.display = !q || el.textContent.includes(q) ? '' : 'none'; });
  v.append(search, grid);
  const add = h('button', { class: 'btn pri' }, '+ بند جديد');
  add.addEventListener('click', () => guard(add, async () => {
    const name = (prompt('اسم البند الجديد') || '').trim();
    if (!name) return;
    const rec = await repo.put('items', { name, order: items.length, archived: false });
    location.hash = `#/item/${rec.id}`;
  }));
  v.append(add);
  return { title: 'بوابة البنود', view: v };
});
route(/^\/item\/(.+)$/, async (m) => {
  const id = m[1];
  const item = await repo.get('items', id);
  if (!item) return { title: 'غير موجود', view: h('div', { class: 'empty' }, 'البند غير موجود.') };
  const [txs, projects, parties, attachments, items] = await Promise.all([repo.list('transactions'), repo.list('projects'), repo.list('parties'), repo.list('attachments'), repo.list('items')]);
  const pn = Object.fromEntries(projects.map((x) => [x.id, x.name]));
  const partyName = Object.fromEntries(parties.map((x) => [x.id, x.name]));
  const mine = txs.filter((t) => t.itemId === id && !t.archived)
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
  const v = h('div');
  // مبلغ البند داخل كل مشروع منفصلًا، بلا إجمالي يجمع المشاريع.
  const byProject = new Map();
  for (const t of mine.filter((t) => TX_TYPES[t.type]?.kind === 'cost')) {
    byProject.set(t.projectId, (byProject.get(t.projectId) || 0) + txNet(t));
  }
  v.append(h('div', { class: 'stats stats2' },
    h('div', { class: 'stat' }, h('b', {}, String(mine.length)), h('small', {}, 'حركة')),
    h('div', { class: 'stat' }, h('b', {}, String(byProject.size)), h('small', {}, 'مشروع'))));
  if (byProject.size) {
    const pc = h('div', { class: 'card' });
    for (const [pid, amt] of byProject) pc.append(h('a', { class: 'item', href: `#/project/${pid}` },
      h('div', {}, pn[pid] || 'مشروع'), h('div', { class: 'num' }, money(amt))));
    v.append(pc);
  }
  v.append(h('a', { class: 'btn pri', href: `#/tx/new?item=${id}` }, `+ حركة جديدة في ${item.name}`));
  v.append(h('h2', {}, 'كل حركات البند'));
  const list = h('div', { class: 'card' });
  if (!mine.length) list.append(h('div', { class: 'empty' }, 'لا توجد حركات في هذا البند بعد.'));
  for (const t of mine) {
    const details = (t.details || []).map((d) =>
      [d.desc, qtyUnitText(d.qty, d.unit) !== '—' ? qtyUnitText(d.qty, d.unit) : '', d.unitPrice != null ? `× ${money(d.unitPrice)}` : '', `= ${money(d.amount)}`].filter(Boolean).join(' '));
    const archiveBtn = h('button', { class: 'mini bad', type: 'button' }, 'حذف');
    archiveBtn.addEventListener('click', (e) => { e.preventDefault(); guard(archiveBtn, async () => {
      await archiveTransactionWithUndo(t, () => render());
    }); });
    list.append(h('div', { class: 'gate-row' },
      h('a', { class: 'item grow', href: `#/tx/${t.id}` },
        h('div', {}, h('div', {}, t.description || typeLabel(t.type)),
          h('div', { class: 'sub' }, [t.date, pn[t.projectId], typeLabel(t.type), partyName[t.partyId]].filter(Boolean).join(' • ')),
          details.length && h('div', { class: 'sub details-list' }, details.map((d) => h('div', {}, '• ' + d))),
          txDiscount(t) > 0 && h('div', { class: 'sub' }, `قبل الخصم ${money(txGross(t))} • خصم ${money(txDiscount(t))}`)),
        h('div', { class: 'num' }, money(txNet(t)))),
      h('div', { class: 'gate-actions' },
        h('a', { class: 'mini', href: `#/tx/${t.id}` }, 'تعديل'), archiveBtn)));
  }
  v.append(list);
  const rename = h('button', { class: 'btn' }, '✏️ تعديل اسم البوابة');
  rename.addEventListener('click', () => guard(rename, async () => {
    const name = (prompt('اسم البوابة', item.name) || '').trim();
    if (!name || name === item.name) return;
    await repo.put('items', { ...item, name }); toast('تم الحفظ'); render();
  }));
  const delItem = h('button', { class: 'btn bad' }, '🗑 حذف البوابة');
  delItem.addEventListener('click', () => guard(delItem, async () => {
    const linked = txs.filter((t) => t.itemId === id);
    if (linked.length) {
      alert(`لا يمكن حذف بوابة «${item.name}» لأن فيها ${linked.length} حركة. عدّل اسمها أو انقل حركاتها لبوابة تانية الأول.`);
      return;
    }
    if (!confirm(`حذف بوابة «${item.name}» الفاضية نهائيًا؟`)) return;
    await repo.deleteEmptyItem(id, true);
    toast('تم حذف البوابة'); location.hash = '#/items';
  }));
  const picker = docPicker(() => collectStatementDocuments(mine, attachments, items)
    .map((d) => ({ ...d, caption: [pn[d.projectId], d.caption].filter(Boolean).join(' — ') })));
  const printDocs = shareKey('print', 'طباعة المستندات', 'PDF', 'طباعة مستندات البند المختارة');
  printDocs.addEventListener('click', () => guard(printDocs, async () => {
    const docs = picker.selected();
    if (!docs.length) throw new Error('اختر مستندًا واحدًا على الأقل');
    const blob = await partyInvoicesPdfBlob('بوابة ' + item.name, docs);
    const url = URL.createObjectURL(blob);
    if (!window.open(url, '_blank')) downloadBlob(blob, `مستندات-${item.name}.pdf`);
  }));
  v.append(h('div', { class: 'share-keys' }, printDocs), picker.el, rename, delItem);
  return { title: 'بوابة ' + item.name, view: v };
});

// ---------- الموردون والمقاولون ----------
route(/^\/parties$/, async () => {
  const [parties, txs, projects] = await Promise.all([
    repo.list('parties'), repo.list('transactions'), repo.list('projects')]);
  const liveProjects = projects.filter((x) => !x.archived);
  const v = h('div');
  const live = parties.filter((p) => !p.archived);
  const c = h('div', { class: 'card' });
  const drawList = (kind) => {
    c.replaceChildren();
    const rows = live.filter((p) => !kind || (p.kind || 'other') === kind);
    if (!rows.length) c.append(h('div', { class: 'empty' }, 'لا يوجد أطراف في هذا النوع بعد.'));
    for (const p of rows) {
      // لا رصيد طرف مجمّع بين المشاريع: كل مشروع مستقل، والجاري المشترك
      // الوحيد Elshall Office اليدوي. هنا عدد المشاريع فقط بلا مبلغ جامع.
      const projectIds = [...new Set(txs.filter((t) => t.partyId === p.id && !t.archived)
        .map((t) => t.projectId))].filter((id) => liveProjects.some((x) => x.id === id));
      c.append(h('a', { class: 'item', href: `#/party/${p.id}` },
        h('div', {}, h('div', {}, p.name),
          h('div', { class: 'sub' }, [KIND_AR[p.kind] || 'أخرى', p.phone,
            projectIds.length ? `${projectIds.length} مشروع منفصل` : 'لا حركات'].filter(Boolean).join(' • '))),
        h('div', { class: 'num' }, '›')));
    }
  };
  const filter = select([['', 'كل الأطراف'], ...PARTY_KINDS.map((k) => [k, KIND_PLURAL[k]])], '');
  filter.addEventListener('change', () => drawList(filter.value));
  drawList('');
  v.append(field('تصفية حسب نوع الطرف', filter), c,
    h('a', { class: 'btn pri', href: '#/party-form' }, '+ طرف جديد (مورد / صنايعي / مقاول)'));
  return { title: 'الأطراف', view: v };
});
route(/^\/party-form(?:\/(.+))?$/, async (m, query) => {
  const p = (m[1] && (await repo.get('parties', m[1]))) || { id: newId(), kind: 'supplier' };
  const name = h('input', { value: p.name || '' }), phone = h('input', { ...TEL_ATTRS, value: p.phone || '' });
  const kind = select(PARTY_KINDS.map((k) => [k, KIND_AR[k]]), p.kind || 'supplier');
  const trade = select(TRADES.map((t) => [t, t]), partyTrade(p));
  const notes = h('input', { value: p.notes || '', placeholder: 'ملاحظة داخلية اختيارية' });
  const save = h('button', { class: 'btn pri' }, 'حفظ');
  save.addEventListener('click', () => guard(save, async () => {
    if (!name.value.trim()) throw new Error('أدخل الاسم');
    await repo.put('parties', { ...p, name: name.value.trim(), phone: phone.value.trim(), kind: kind.value, trade: trade.value, notes: notes.value.trim() });
    toast('تم الحفظ'); location.hash = query?.get('office') ? `#/office-party/${p.id}` : `#/party/${p.id}`;
  }));
  return { title: m[1] ? 'تعديل الطرف' : 'طرف جديد', view: h('div', {}, field('الاسم', name), field('رقم الفون / واتساب', phone), field('نوع التعامل', kind), field('المهنة / التخصص', trade), field('ملاحظات داخلية', notes), save) };
});
route(/^\/party\/(.+)$/, async (m) => {
  const p = await repo.get('parties', m[1]);
  if (!p) return { title: 'غير موجود', view: h('div', { class: 'empty' }, 'الطرف غير موجود.') };
  const [txs, projects, attachments, items] = await Promise.all([
    repo.list('transactions'), repo.list('projects'), repo.list('attachments'), repo.list('items')]);
  const mine = txs.filter((t) => t.partyId === p.id && !t.archived)
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const v = h('div', {}, h('div', { class: 'card' },
    h('div', { class: 'sub' }, [KIND_AR[p.kind] || 'أخرى', p.phone].filter(Boolean).join(' • ')),
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'حساب الطرف'), h('span', {}, 'منفصل داخل كل مشروع'))));
  v.append(h('a', { class: 'btn pri', href: '#/tx/new' }, '+ حركة جديدة'));
  // قسم مستقل لكل مشروع: مستحق ومدفوع ورصيد وحركات ومستندات المشروع
  // وحده، بلا أي إجمالي يجمع مشروعين. Elshall Office وحده الجاري المشترك.
  const projectIds = [...new Set(mine.map((t) => t.projectId))];
  if (!projectIds.length) v.append(h('div', { class: 'empty' }, 'لا توجد حركات.'));
  for (const projectId of projectIds) {
    const project = projects.find((x) => x.id === projectId);
    const rows = mine.filter((t) => t.projectId === projectId);
    const l = partyLedger(rows, p.id);
    v.append(h('h2', {}, project?.name || 'مشروع'));
    const c = h('div', { class: 'card' },
      h('div', { class: 'row' }, h('span', { class: 'k' }, 'مستحقات المشروع'), h('span', { class: 'num' }, money(l.due))),
      h('div', { class: 'row' }, h('span', { class: 'k' }, 'مدفوعات المشروع'), h('span', { class: 'num' }, money(l.paid))),
      h('div', { class: 'row' }, h('span', { class: 'k' }, 'رصيد المشروع'), h('span', { class: 'num big' }, money(l.balance))));
    for (const t of rows) c.append(h('a', { class: 'item', href: `#/tx/${t.id}` },
      h('div', {}, h('div', {}, t.description || typeLabel(t.type)),
        h('div', { class: 'sub' }, [t.date, typeLabel(t.type),
          txDiscount(t) > 0 ? `خصم ${money(txDiscount(t))}` : ''].filter(Boolean).join(' • '))),
      h('div', { class: 'num' }, money(txNet(t)))));
    const picker = docPicker(() => collectStatementDocuments(rows, attachments, items));
    const printDocs = shareKey('print', 'طباعة مستندات المشروع', 'PDF', `طباعة مستندات ${project?.name || 'المشروع'}`);
    printDocs.addEventListener('click', () => guard(printDocs, async () => {
      const docs = picker.selected();
      if (!docs.length) throw new Error('اختر مستندًا واحدًا على الأقل');
      const blob = await partyInvoicesPdfBlob(`${p.name} — ${project?.name || ''}`, docs);
      const url = URL.createObjectURL(blob);
      if (!window.open(url, '_blank')) downloadBlob(blob, `مستندات-${p.name}-${project?.name || ''}.pdf`);
    }));
    v.append(c, h('div', { class: 'share-keys' }, printDocs), picker.el);
  }
  v.append(h('a', { class: 'btn', href: `#/party-form/${p.id}` }, '✏️ تعديل اسم الطرف وبياناته'));
  return { title: p.name, view: v };
});


// ---------- Elshall Office: دفتر مستقل تمامًا ----------
// حسابات جارية خاصة بالمكتب لناس قد يعملون في مشاريع أخرى أيضًا.
// لا يقرأ ولا يحوّل حركات المشروع أو كشف العميل أو بوابة الأطراف:
// محمد يضيف الطرف بنفسه، ويحط المستحق له (due) والدفعات
// (payment) يدويًا، والمستحق/المدفوع/الباقي من قيوده هو فقط.
// الباقي من جهة المكتب بموجب وسالب: موجب أخضر «للمكتب» (مدفوع
// له أكثر من المستحق، كعربون، فهو مديون للمكتب)، وسالب أحمر
// «علينا» (باقي له عندنا)، وصفر «مسدد» بلا لون صارخ.
// b هنا باقي الدفتر الخام (مستحق − مدفوع) فإشارة العرض عكسه.
const balanceClass = (b) => (b < 0 ? 'bal-pos' : b > 0 ? 'bal-neg' : 'bal-zero');
const signedMoney = (b) => (b < 0 ? '+' : b > 0 ? '-' : '') + money(Math.abs(b));
const balanceEl = (b, cls = '') => h('span', { class: `num office-bal ${balanceClass(b)} ${cls}`.trim() }, signedMoney(b));
const balanceLabel = (b) => (b < 0 ? 'للمكتب' : b > 0 ? 'علينا' : 'مسدد');
route(/^\/office-parties$/, async () => {
  // القائمة نظيفة: التصنيف والاسم وبجانب كل اسم باقيه، بلا رخامة
  // إجمالي كبيرة. الضغط يفتح صفحة الطرف بكل التفاصيل.
  const [parties, entries] = await Promise.all([repo.list('officeParties'), repo.list('officeEntries')]);
  const live = parties.filter((p) => !p.archived);
  const v = h('div');
  const search = h('input', { type: 'search', placeholder: 'بحث', 'aria-label': 'بحث بالاسم أو الفون أو التصنيف' });
  const categories = await officeCategories(live);
  const tradeFilter = select([['', 'تصنيف'], ...categories.map((t) => [t, t])], '', { 'aria-label': 'تصنيف' });
  const addCategoryBtn = officeKey('plus', 'إضافة تصنيف');
  let sortDir = 'asc';
  const sortDirBtn = h('button', { class: 'office-sort-dir', type: 'button', 'aria-label': 'ترتيب تصاعدي' }, '↑');
  const c = h('div', { class: 'card' });
  const draw = () => {
    c.replaceChildren();
    const q = search.value.trim();
    const shown = live.filter((p) => (!tradeFilter.value || partyTrade(p) === tradeFilter.value)
      && (!q || [p.name, p.phone || '', partyTrade(p)].some((x) => x.includes(q))));
    shown.sort((a, b) => (sortDir === 'desc' ? -1 : 1) * a.name.localeCompare(b.name, 'ar'));
    if (!shown.length) c.append(h('div', { class: 'empty' }, live.length ? 'لا يوجد طرف مطابق.' : 'لا يوجد طرف بعد.'));
    for (const p of shown) {
      const balance = officeLedger(entries, p.id).balance;
      c.append(h('div', { class: 'item office-party' },
        h('a', { class: 'office-main', href: `#/office-party/${p.id}` },
          h('div', { class: 'office-name' }, p.name, h('span', { class: 'office-chip' }, partyTrade(p))),
          h('div', { class: 'office-balance' }, balanceEl(balance),
            h('small', { class: balanceClass(balance) }, balanceLabel(balance))))));
    }
  };
  search.addEventListener('input', draw);
  tradeFilter.addEventListener('change', draw);
  sortDirBtn.addEventListener('click', () => {
    sortDir = sortDir === 'desc' ? 'asc' : 'desc';
    sortDirBtn.textContent = sortDir === 'desc' ? '↓' : '↑';
    sortDirBtn.setAttribute('aria-label', sortDir === 'desc' ? 'ترتيب تنازلي' : 'ترتيب تصاعدي');
    draw();
  });
  addCategoryBtn.addEventListener('click', () => guard(addCategoryBtn, async () => {
    const name = await addOfficeCategory(prompt('تصنيف جديد'));
    if (!name) return;
    if (![...tradeFilter.options].some((o) => o.value === name)) tradeFilter.append(h('option', { value: name }, name));
    tradeFilter.value = name;
    draw();
  }));
  draw();
  v.append(h('div', { class: 'office-search' }, search,
      officeKey('chart', 'تقارير Elshall Office', { href: '#/office-reports', label: 'تقارير' }),
      officeKey('plus', 'طرف / صنايعي جديد', { href: '#/office-party-form', cls: 'pri' })),
    h('div', { class: 'office-list-tools' }, h('div', { class: 'office-category' }, tradeFilter, addCategoryBtn), sortDirBtn), c);
  return { title: 'Elshall Office', view: v };
});
route(/^\/office-party-form(?:\/(.+))?$/, async (m) => {
  const p = (m[1] && (await repo.get('officeParties', m[1]))) || { id: newId(), kind: 'supplier' };
  if (m[1] && !p.name) return { title: 'غير موجود', view: h('div', { class: 'empty' }, 'الطرف غير موجود.') };
  const name = h('input', { value: p.name || '' }), phone = h('input', { ...TEL_ATTRS, value: p.phone || '' });
  const kinds = await officeKinds([p]);
  const kind = select(kinds.map((k) => [k, officeKindLabel(k)]), p.kind || 'supplier', { 'aria-label': 'نوع التعامل' });
  const addKindBtn = officeKey('plus', 'إضافة نوع تعامل');
  addKindBtn.addEventListener('click', () => guard(addKindBtn, async () => {
    const added = await addOfficeKind(prompt('نوع تعامل جديد'));
    if (!added) return;
    if (![...kind.options].some((o) => o.value === added)) kind.append(h('option', { value: added }, officeKindLabel(added)));
    kind.value = added;
  }));
  const categories = await officeCategories([p]);
  const trade = select(categories.map((t) => [t, t]), partyTrade(p), { 'aria-label': 'تصنيف' });
  const addCategoryBtn = officeKey('plus', 'إضافة تصنيف');
  addCategoryBtn.addEventListener('click', () => guard(addCategoryBtn, async () => {
    const added = await addOfficeCategory(prompt('تصنيف جديد'));
    if (!added) return;
    if (![...trade.options].some((o) => o.value === added)) trade.append(h('option', { value: added }, added));
    trade.value = added;
  }));
  const notes = h('input', { value: p.notes || '', placeholder: 'ملاحظة داخلية اختيارية' });
  const save = officeKey('check', 'حفظ الطرف', { cls: 'pri office-save' });
  save.addEventListener('click', () => guard(save, async () => {
    if (!name.value.trim()) throw new Error('أدخل الاسم');
    await repo.put('officeParties', { ...p, name: name.value.trim(), phone: phone.value.trim(), kind: kind.value, trade: trade.value, notes: notes.value.trim() });
    toast('تم الحفظ'); location.hash = `#/office-party/${p.id}`;
  }));
  return { title: m[1] ? 'تعديل الطرف' : 'طرف جديد', view: h('div', {}, field('الاسم', name), field('رقم الفون / واتساب', phone), field('نوع التعامل', h('div', { class: 'office-category' }, kind, addKindBtn)), field('تصنيف', h('div', { class: 'office-category' }, trade, addCategoryBtn)), field('ملاحظات داخلية', notes), save) };
});
// تقارير Elshall Office المنفصلة: من قيود الدفتر اليدوية فقط،
// بالتصنيف وباقي قديم بلا دفعة ودفعات الفترة، وتصدير من البوابة فقط.
route(/^\/office-reports$/, async () => {
  const [parties, entries] = await Promise.all([repo.list('officeParties'), repo.list('officeEntries')]);
  const live = parties.filter((p) => !p.archived);
  const rows = live.map((p) => {
    const pays = entries.filter((e) => e.officePartyId === p.id && !e.archived && e.kind === 'payment')
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    return { p, l: officeLedger(entries, p.id), lastPay: pays[0]?.date || '', age: officeBalanceAge(entries, p.id, today()) };
  });
  const totalDue = rows.reduce((s, x) => s + x.l.due, 0);
  const totalPaid = rows.reduce((s, x) => s + x.l.paid, 0);
  const v = h('div');
  v.append(h('div', { class: 'stats office-stats' },
    h('div', { class: 'stat' }, h('b', {}, money(totalDue)), h('small', {}, 'إجمالي المستحق')),
    h('div', { class: 'stat' }, h('b', {}, money(totalPaid)), h('small', {}, 'إجمالي المدفوع')),
    h('div', { class: 'stat' }, balanceEl(totalDue - totalPaid), h('small', {}, 'إجمالي الباقي'))));
  const period = select([['0', 'الكل'], ['30', 'آخر 30 يوم'], ['90', 'آخر 90 يوم']], '30');
  period.classList.add('office-period');
  const body = h('div');
  const groupRows = () => {
    const map = new Map();
    for (const x of rows) {
      const k = partyTrade(x.p);
      if (!map.has(k)) map.set(k, { name: k, count: 0, due: 0, paid: 0 });
      const g = map.get(k); g.count++; g.due += x.l.due; g.paid += x.l.paid;
    }
    return [...map.values()].sort((a, b) => (b.due - b.paid) - (a.due - a.paid));
  };
  // عمر الباقي من أقدم مستحق غير مسدد (officeBalanceAge):
  // مستحق اليوم بلا دفعة «من اليوم» في الحديث، لا في 30 يومًا.
  const ageText = (x) => {
    const age = x.age.days === 0 ? 'الباقي من اليوم' : x.age.days === 1 ? 'الباقي منذ يوم' : `الباقي منذ ${x.age.days} يوم`;
    return `${age} • ${x.lastPay ? 'آخر دفعة مسجلة' : 'بلا دفعة بعد'}`;
  };
  const agedRows = (min, max) => rows
    .filter((x) => x.l.balance > 0 && x.age.days !== null && x.age.days >= min && x.age.days < max)
    .sort((a, b) => b.age.days - a.age.days);
  const recentRows = () => agedRows(0, 30);
  const staleRows = () => agedRows(30, Infinity);
  const periodPays = () => {
    const days = Number(period.value);
    const from = days ? localDateStr(new Date(Date.now() - days * 86400000)) : '';
    const liveIds = new Set(live.map((p) => p.id));
    return entries.filter((e) => liveIds.has(e.officePartyId) && !e.archived && e.kind === 'payment' && (!from || (e.date || '') >= from))
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  };
  // صفوف الباقي موقّعة ومُلوّنة، ودفعات الفترة مبالغ عادية بلا إشارة.
  const repRow = (main, sub, amount, extra = null, signed = false) => h('div', { class: 'office-rep-row' },
    h('div', { class: 'office-rep-main' }, h('div', { class: 'office-name' }, main),
      sub ? h('div', { class: 'sub' }, sub) : null),
    extra, h('div', { class: 'office-balance' }, signed ? balanceEl(amount) : h('span', { class: 'num' }, money(amount)),
      signed ? h('small', { class: balanceClass(amount) }, balanceLabel(amount)) : null));
  const section = (title, card) => { body.append(h('h2', {}, title), card); };
  // PDF بنفس إشارة الشاشة وتسميتها (officeReportRow): موجب «للمكتب»
  // أخضر، سالب «علينا» أحمر، صفر «مسدد» — لا إشارة خام معكوسة.
  const buildRep = () => {
    const totalDisp = officeBalanceDisplay(totalDue - totalPaid);
    return {
      title: 'Elshall Office — تقرير داخلي', date: today(),
      total: totalDisp.value, totalLabel: totalDisp.label, totalTone: totalDisp.tone,
      sections: [
        { heading: 'الباقي حسب التصنيف', rows: groupRows().map((g) => officeReportRow(`${g.name} (${g.count})`, g.due - g.paid)) },
        { heading: 'باقي حديث (أقل من 30 يوم)', rows: recentRows().map((x) => officeReportRow(`${x.p.name} — ${ageText(x)}`, x.l.balance)) },
        { heading: 'باقي من 30 يوم فأكثر', rows: staleRows().map((x) => officeReportRow(`${x.p.name} — ${ageText(x)}`, x.l.balance)) },
        { heading: 'دفعات الفترة', rows: periodPays().map((e) => [`${live.find((p) => p.id === e.officePartyId)?.name || ''} — ${e.date || ''}`, e.amount]) },
      ],
    };
  };
  const saveBlob = (blob, name) => {
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  };
  const draw = () => {
    body.replaceChildren();
    const byTrade = h('div', { class: 'card' });
    for (const g of groupRows()) {
      byTrade.append(repRow(g.name, `${g.count} • مستحق ${money(g.due)} • مدفوع ${money(g.paid)}`, g.due - g.paid, null, true));
    }
    if (!byTrade.children.length) byTrade.append(h('div', { class: 'empty' }, 'لا توجد بيانات بعد.'));
    section('حسب التصنيف', byTrade);
    const agedCard = (list, emptyText) => {
      const card = h('div', { class: 'card' });
      for (const x of list) {
        const acts = h('div', { class: 'office-mini' });
        if (x.p.phone) acts.append(officeKey('phone', `اتصال ${x.p.name}`, { href: `tel:${phoneDigits(x.p)}` }),
          officeKey('whatsapp', `واتساب ${x.p.name}`, { href: waHref(x.p), target: '_blank' }));
        const row = repRow(x.p.name, `${partyTrade(x.p)} • ${ageText(x)}`, x.l.balance, acts, true);
        row.querySelector('.office-rep-main').addEventListener('click', () => { location.hash = `#/office-party/${x.p.id}`; });
        card.append(row);
      }
      if (!card.children.length) card.append(h('div', { class: 'empty' }, emptyText));
      return card;
    };
    section('باقي حديث (أقل من 30 يوم)', agedCard(recentRows(), 'لا يوجد باقي حديث.'));
    section('باقي من 30 يوم فأكثر', agedCard(staleRows(), 'لا يوجد باقي قديم.'));
    const pays = periodPays();
    const paysCard = h('div', { class: 'card' });
    for (const e of pays.slice(0, 30)) {
      paysCard.append(repRow(live.find((p) => p.id === e.officePartyId)?.name || 'طرف',
        [e.date, METHOD_AR[e.method], e.description].filter(Boolean).join(' • '), e.amount));
    }
    if (!pays.length) paysCard.append(h('div', { class: 'empty' }, 'لا توجد دفعات في الفترة.'));
    section(`دفعات الفترة (${money(pays.reduce((s, e) => s + e.amount, 0))})`, paysCard);
  };
  period.addEventListener('change', draw);
  const printBtn = shareKey('print', 'طباعة', 'التقرير', 'طباعة تقرير Elshall Office');
  printBtn.addEventListener('click', () => guard(printBtn, async () => {
    const blob = await reportPdfBlob(buildRep());
    const url = URL.createObjectURL(blob);
    if (!window.open(url, '_blank')) { saveBlob(blob, 'Elshall-Office.pdf'); toast('نزّل PDF التقرير للطباعة'); }
  }));
  const pdfBtn = shareKey('pdf', 'تنزيل', 'PDF', 'تنزيل PDF تقرير Elshall Office');
  pdfBtn.addEventListener('click', () => guard(pdfBtn, async () => { saveBlob(await reportPdfBlob(buildRep()), 'Elshall-Office.pdf'); toast('نزّل PDF التقرير'); }));
  const waBtn = shareKey('whatsapp', 'واتساب', 'PDF', 'مشاركة تقرير Elshall Office واتساب', 'wa-key');
  waBtn.addEventListener('click', () => guard(waBtn, async () => {
    const blob = await reportPdfBlob(buildRep());
    const file = new File([blob], 'Elshall-Office.pdf', { type: 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Elshall Office — تقرير داخلي' });
    } else { saveBlob(blob, 'Elshall-Office.pdf'); toast('نزّل PDF التقرير، أرفقه في واتساب'); }
  }));
  const csvBtn = officeKey('download', 'تنزيل CSV حسابات الأطراف');
  csvBtn.addEventListener('click', () => {
    // CSV بنفس إشارة الشاشة وعمود حالة «للمكتب/علينا/مسدد».
    const csv = officeCsv(rows.map((x) => ({
      name: x.p.name, trade: partyTrade(x.p), phone: x.p.phone || '',
      due: x.l.due, paid: x.l.paid, balance: x.l.balance, lastPay: x.lastPay,
    })));
    saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'Elshall-Office.csv');
    toast('نزّل CSV حسابات الأطراف');
  });
  v.append(period, body, h('div', { class: 'office-keys' },
    h('div', { class: 'share-keys office-share' }, printBtn, pdfBtn, waBtn), csvBtn));
  draw();
  return { title: 'Elshall Office', view: v };
});
route(/^\/office-party\/(.+)$/, async (m) => {
  const p = await repo.get('officeParties', m[1]);
  if (!p || p.archived) return { title: 'غير موجود', view: h('div', { class: 'empty' }, 'الطرف غير موجود.') };
  const [entries, allAtts] = await Promise.all([repo.list('officeEntries'), repo.list('attachments')]);
  const l = officeLedger(entries, p.id);
  const mine = entries.filter((e) => e.officePartyId === p.id && !e.archived)
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const pays = mine.filter((e) => e.kind === 'payment');
  const dues = mine.filter((e) => e.kind === 'due');
  const v = h('div');
  v.append(h('div', { class: 'card office-card' },
    h('div', { class: 'office-name big' }, p.name, h('span', { class: 'office-chip' }, partyTrade(p))),
    h('div', { class: 'sub' }, [officeKindLabel(p.kind), p.phone].filter(Boolean).join(' • ')),
    p.notes ? h('div', { class: 'sub' }, p.notes) : null,
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'المستحق له'), h('span', { class: 'num' }, money(l.due))),
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'المدفوع له'), h('span', { class: 'num' }, money(l.paid))),
    h('div', { class: 'row' }, h('span', { class: 'k' }, balanceLabel(l.balance)), balanceEl(l.balance, 'big')),
    pays[0] ? h('div', { class: 'row' }, h('span', { class: 'k' }, 'آخر دفعة'), h('span', { class: 'num' }, `${pays[0].date || ''} • ${money(pays[0].amount)}`)) : null));
  const acts = h('div', { class: 'office-keys' },
    officeKey('plus', 'مستحق جديد له', { href: `#/office-entry/${p.id}?kind=due`, cls: 'pri', label: 'مستحق' }),
    officeKey('wallet', 'دفعة جديدة', { href: `#/office-entry/${p.id}?kind=payment`, label: 'دفعة' }),
    officeKey('list', 'تفاصيل الشغل', { href: `#/office-work/${p.id}`, label: 'بيان الأعمال' }));
  if (p.phone) acts.append(officeKey('phone', `اتصال ${p.name}`, { href: `tel:${phoneDigits(p)}` }),
    officeKey('whatsapp', `واتساب ${p.name}`, { href: waHref(p), target: '_blank' }));
  acts.append(officeKey('edit', 'تعديل بيانات الطرف', { href: `#/office-party-form/${p.id}`, label: 'تعديل' }));
  v.append(acts);
  // صور فواتير الطرف في كارت دفتر المكتب فقط: كاميرا أو تحميل،
  // معرض، وطباعة/واتساب/PDF من الكارت — لا تظهر ولا تُطبع مع كشف العميل أبدًا.
  let partyAtts = allAtts.filter((a) => a.officePartyId === p.id && a.partyInvoice && a.internalOffice && !a.archived)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const gallery = h('div', { class: 'party-gallery' });
  const attDocs = () => partyAtts.map((a) => ({ id: a.id, name: a.name || 'صورة فاتورة', mime: a.mime || a.blob?.type || '',
    blob: a.blob || null, caption: `${p.name} — ${String(a.createdAt || '').slice(0, 10)}`,
    kind: (a.mime || '').includes('pdf') || /\.pdf$/i.test(a.name || '') ? 'pdf' : 'image' }));
  const pdfName = `صور-فواتير-${p.name}.pdf`;
  const makePdf = async () => {
    if (!partyAtts.length) throw new Error('لا توجد صور فواتير بعد');
    return partyInvoicesPdfBlob(p.name, attDocs());
  };
  const saveBlob = (blob, name) => {
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  };
  const sharePdf = async (viaWhatsApp) => {
    const blob = await makePdf();
    const file = new File([blob], pdfName, { type: 'application/pdf' });
    const text = `صور فواتير ${p.name} — مكتب الشال`;
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: text, text });
      return;
    }
    saveBlob(blob, pdfName);
    if (viaWhatsApp) {
      window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
      toast('نزّل PDF صور الفواتير، أرفقه في واتساب');
    } else toast('نزّل PDF صور الفواتير');
  };
  function drawGallery() {
    gallery.replaceChildren();
    if (!partyAtts.length) gallery.append(h('div', { class: 'empty' }, 'لا توجد صور فواتير بعد.'));
    for (const att of partyAtts) {
      const isPdf = (att.mime || '').includes('pdf') || /\.pdf$/i.test(att.name || '');
      const url = att.blob ? URL.createObjectURL(att.blob) : '';
      const thumb = isPdf ? h('div', { class: 'party-thumb pdf' }, pdfMiniIcon(), h('span', {}, 'PDF'))
        : h('img', { class: 'party-thumb', src: url, alt: att.name || 'صورة فاتورة', loading: 'lazy' });
      const open = h('button', { class: 'party-photo', type: 'button', 'aria-label': `عرض ${att.name || 'صورة فاتورة'}` }, thumb,
        h('span', { class: 'party-photo-name' }, att.name || 'صورة فاتورة'),
        h('small', {}, String(att.createdAt || '').slice(0, 10)));
      open.addEventListener('click', () => { if (url) window.open(url, '_blank'); });
      const rm = officeKey('x', 'إزالة صورة الفاتورة', { cls: 'bad party-photo-rm' });
      rm.addEventListener('click', () => guard(rm, async () => {
        if (!confirm('إزالة صورة الفاتورة دي من كارت الطرف؟')) return;
        await repo.archive('attachments', att.id);
        partyAtts = partyAtts.filter((x) => x.id !== att.id);
        drawGallery(); toast('تمت إزالة الصورة');
      }));
      gallery.append(h('div', { class: 'party-photo-wrap' }, open, rm));
    }
  }
  const addFiles = async (files) => {
   try {
    let added = 0;
    for (const file of files) {
      const ok = file.type.startsWith('image/') || file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
      if (!ok) { toast(`«${file.name}» ليس صورة ولا PDF`); continue; }
      if (file.size > 25 * 1048576) { toast(`«${file.name}» أكبر من 25 MB`); continue; }
      const att = await repo.put('attachments', { id: newId(), officePartyId: p.id, partyInvoice: true,
        internalOffice: true, name: file.name, mime: file.type, blob: file, createdAt: new Date().toISOString() });
      partyAtts.unshift(att); added++;
    }
    if (added) { drawGallery(); toast('تم حفظ صورة الفاتورة في كارت الطرف'); }
   } catch (e) { toast(e.message || 'تعذّر حفظ صورة الفاتورة'); }
  };
  const camIn = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'hidden-file' });
  camIn.addEventListener('change', () => { const f = [...camIn.files]; camIn.value = ''; addFiles(f); });
  const upIn = h('input', { type: 'file', accept: 'image/*,application/pdf,.pdf', multiple: true, class: 'hidden-file' });
  upIn.addEventListener('change', () => { const f = [...upIn.files]; upIn.value = ''; addFiles(f); });
  const smartBtn = officeKey('smartCamera', 'كاميرا الشال', { cls: 'pri' });
  smartBtn.addEventListener('click', () => guard(smartBtn, async () => {
    await openDocumentCamera({ onSystemCamera: () => camIn.click(),
      onSave: async ({ correctedFile }) => addFiles([correctedFile]) });
  }));
  const camBtn = officeKey('camera', 'كاميرا');
  camBtn.addEventListener('click', () => camIn.click());
  const upBtn = officeKey('upload', 'تحميل صورة أو PDF');
  upBtn.addEventListener('click', () => upIn.click());
  const printBtn = shareKey('print', 'طباعة', 'صور الفواتير', 'طباعة صور فواتير الطرف');
  printBtn.addEventListener('click', () => guard(printBtn, async () => {
    const blob = await makePdf();
    const url = URL.createObjectURL(blob);
    const w = window.open(url, '_blank');
    if (!w) { saveBlob(blob, pdfName); toast('نزّل PDF صور الفواتير للطباعة'); }
  }));
  const pdfBtn = shareKey('pdf', 'تنزيل', 'PDF', 'تنزيل PDF صور فواتير الطرف');
  pdfBtn.addEventListener('click', () => guard(pdfBtn, async () => { saveBlob(await makePdf(), pdfName); toast('نزّل PDF صور الفواتير'); }));
  const waBtn = shareKey('whatsapp', 'واتساب', 'PDF', 'مشاركة صور فواتير الطرف واتساب', 'wa-key');
  waBtn.addEventListener('click', () => guard(waBtn, () => sharePdf(true)));
  v.append(h('h2', {}, 'صور الفواتير'),
    h('div', { class: 'card office-invoices' },
      h('div', { class: 'party-invoice-actions' }, smartBtn, camBtn, upBtn),
      camIn, upIn, gallery,
      h('div', { class: 'share-keys office-share' }, printBtn, pdfBtn, waBtn)));
  drawGallery();
  const line = (e) => h('a', { class: 'item', href: `#/office-entry/${p.id}/${e.id}` },
    h('div', {}, h('div', {}, e.description || (e.kind === 'payment' ? 'دفعة' : 'مستحق له')),
      h('div', { class: 'sub' }, [e.date, e.kind === 'payment' ? METHOD_AR[e.method] : ''].filter(Boolean).join(' • '))),
    h('div', { class: 'num' }, money(e.amount)));
  // قسم الشاشة «بيان الأعمال»: تفصيلة أعمال الطرف ومبالغها،
  // أما نوع القيد نفسه فهو «مستحق له» لأنه مبلغ.
  v.append(h('h2', {}, 'بيان الأعمال'));
  const dc = h('div', { class: 'card' });
  if (!dues.length) dc.append(h('div', { class: 'empty' }, 'لا توجد أعمال مسجلة بعد.'));
  for (const e of dues) dc.append(line(e));
  v.append(dc, h('h2', {}, 'الدفعات'));
  const pc = h('div', { class: 'card' });
  if (!pays.length) pc.append(h('div', { class: 'empty' }, 'لا توجد دفعات بعد.'));
  for (const e of pays) pc.append(line(e));
  v.append(pc);
  return { title: p.name, view: v };
});
// تفاصيل شغل الطرف في شاشة منفصلة بزر من كارته: أشياء عملها
// (شباك مطبخ مثلًا) بعددها وسعرها وإجماليها، بعيدة عن كارت الطرف
// ودفعاته، ولا تغيّر المستحق ولا المدفوع ولا الباقي.
const qtyText = (q) => String(Math.round(q * 1000) / 1000);
route(/^\/office-work\/([^/]+)$/, async (m) => {
  const p = await repo.get('officeParties', m[1]);
  if (!p || p.archived) return { title: 'غير موجود', view: h('div', { class: 'empty' }, 'الطرف غير موجود.') };
  const items = (await repo.list('officeWorkItems'))
    .filter((x) => x.officePartyId === p.id && !x.archived)
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const v = h('div');
  v.append(h('div', { class: 'office-work-head' },
    h('div', { class: 'office-name big' }, p.name, h('span', { class: 'office-chip' }, partyTrade(p))),
    officeKey('plus', 'تفصيلة شغل جديدة', { href: `#/office-work-item/${p.id}`, cls: 'pri' })));
  const c = h('div', { class: 'card' });
  if (!items.length) c.append(h('div', { class: 'empty' }, 'لا توجد تفاصيل شغل بعد.'));
  for (const x of items) {
    c.append(h('a', { class: 'item', href: `#/office-work-item/${p.id}/${x.id}` },
      h('div', {}, h('div', {}, x.name),
        h('div', { class: 'sub' }, [x.date, `${qtyText(x.qty)} × ${money(x.unitPrice)}`].filter(Boolean).join(' • '),
          x.note ? ' • ' : '', x.note ? h('bdi', { dir: 'ltr' }, x.note) : '')),
      h('div', { class: 'num' }, money(x.total))));
  }
  v.append(c);
  if (items.length) {
    v.append(h('div', { class: 'card' },
      h('div', { class: 'row' }, h('span', { class: 'k' }, 'إجمالي التفاصيل'),
        h('span', { class: 'num big' }, money(officeWorkTotal(items, p.id))))));
  }
  return { title: 'تفاصيل الشغل', view: v };
});
route(/^\/office-work-item\/([^/]+)(?:\/(.+))?$/, async (m) => {
  const p = await repo.get('officeParties', m[1]);
  if (!p || p.archived) return { title: 'غير موجود', view: h('div', { class: 'empty' }, 'الطرف غير موجود.') };
  const existing = m[2] ? await repo.get('officeWorkItems', m[2]) : null;
  if (m[2] && (!existing || existing.officePartyId !== p.id || existing.archived)) {
    return { title: 'غير موجود', view: h('div', { class: 'empty' }, 'التفصيلة غير موجودة.') };
  }
  const name = h('input', { value: existing?.name || '', placeholder: 'شباك مطبخ' });
  const qty = h('input', { ...NUM_ATTRS, placeholder: '1',
    value: existing ? qtyText(existing.qty) : '' });
  const price = h('input', { ...NUM_ATTRS, placeholder: '0',
    value: existing ? String(existing.unitPrice / 100) : '' });
  const date = h('input', { type: 'date', lang: 'en', dir: 'ltr', value: existing?.date || today() });
  const note = h('input', { value: existing?.note || '', placeholder: 'مقاسات / ملاحظة اختيارية' });
  const totalEl = h('span', { class: 'num big' }, money(existing?.total || 0));
  const parseQty = () => Number(normalizeDigits(qty.value));
  const syncTotal = () => {
    try {
      const q = parseQty();
      totalEl.textContent = money(q > 0 ? Math.round(q * toPiasters(price.value || '0')) : 0);
    } catch { totalEl.textContent = money(0); }
  };
  qty.addEventListener('input', syncTotal);
  price.addEventListener('input', syncTotal);
  const save = officeKey('check', 'حفظ التفصيلة', { cls: 'pri office-save' });
  save.addEventListener('click', () => guard(save, async () => {
    if (!name.value.trim()) throw new Error('أدخل اسم الشيء');
    const q = parseQty();
    if (!(q > 0)) throw new Error('أدخل العدد');
    const unitPrice = toPiasters(price.value || '0');
    if (unitPrice < 0) throw new Error('السعر لا يكون سالبًا');
    await repo.put('officeWorkItems', { ...(existing || {}), id: existing?.id || newId(),
      officePartyId: p.id, name: name.value.trim(), qty: q, unitPrice,
      total: Math.round(q * unitPrice), date: date.value || today(), note: note.value.trim() });
    toast('تم حفظ التفصيلة'); location.hash = `#/office-work/${p.id}`;
  }));
  const v = h('div', {},
    field('الشيء', name), field('العدد', qty), field('السعر', price),
    field('التاريخ', date), field('مقاسات / ملاحظة', note),
    h('div', { class: 'card office-work-total' },
      h('div', { class: 'row' }, h('span', { class: 'k' }, 'الإجمالي'), totalEl)),
    save);
  if (existing) {
    const archive = officeKey('x', 'أرشفة التفصيلة', { cls: 'bad office-save' });
    archive.addEventListener('click', () => guard(archive, async () => {
      if (!confirm('أرشفة التفصيلة دي؟ تخرج من تفاصيل الشغل ولا تُحذف نهائيًا.')) return;
      await repo.archive('officeWorkItems', existing.id);
      toast('تمت أرشفة التفصيلة'); location.hash = `#/office-work/${p.id}`;
    }));
    v.append(archive);
  }
  return { title: existing ? 'تعديل تفصيلة' : 'تفصيلة شغل جديدة', view: v };
});
route(/^\/office-entry\/([^/]+)(?:\/(.+))?$/, async (m, query) => {
  const p = await repo.get('officeParties', m[1]);
  if (!p || p.archived) return { title: 'غير موجود', view: h('div', { class: 'empty' }, 'الطرف غير موجود.') };
  const existing = m[2] ? await repo.get('officeEntries', m[2]) : null;
  if (m[2] && (!existing || existing.officePartyId !== p.id || existing.archived)) {
    return { title: 'غير موجود', view: h('div', { class: 'empty' }, 'القيد غير موجود.') };
  }
  const kind = select([['due', 'مستحق له'], ['payment', 'دفعة له']],
    existing?.kind || (query?.get('kind') === 'payment' ? 'payment' : 'due'));
  const amount = h('input', { ...NUM_ATTRS, placeholder: '0',
    value: existing ? String(existing.amount / 100) : '' });
  const date = h('input', { type: 'date', lang: 'en', dir: 'ltr', value: existing?.date || today() });
  const method = select(Object.entries(METHOD_AR), existing?.method || 'cash');
  const methodField = field('طريقة الدفع', method);
  const desc = h('input', { value: existing?.description || '', placeholder: 'بيان اختياري' });
  const syncMethod = () => { methodField.style.display = kind.value === 'payment' ? '' : 'none'; };
  kind.addEventListener('change', syncMethod); syncMethod();
  const save = officeKey('check', 'حفظ القيد', { cls: 'pri office-save' });
  save.addEventListener('click', () => guard(save, async () => {
    const piasters = toPiasters(amount.value);
    if (!(piasters > 0)) throw new Error('أدخل المبلغ');
    await repo.put('officeEntries', { ...(existing || {}), id: existing?.id || newId(), officePartyId: p.id,
      kind: kind.value, amount: piasters, date: date.value || today(),
      method: kind.value === 'payment' ? method.value : '',
      description: desc.value.trim() });
    toast('تم حفظ القيد'); location.hash = `#/office-party/${p.id}`;
  }));
  const v = h('div', {},
    field('النوع', kind), field('المبلغ', amount), field('التاريخ', date), methodField,
    field('بيان / ملاحظة', desc), save);
  if (existing) {
    const archive = officeKey('x', 'أرشفة القيد', { cls: 'bad office-save' });
    archive.addEventListener('click', () => guard(archive, async () => {
      if (!confirm('أرشفة القيد ده؟ يخرج من حساب الدفتر ولا يُحذف نهائيًا.')) return;
      await repo.archive('officeEntries', existing.id);
      toast('تمت أرشفة القيد'); location.hash = `#/office-party/${p.id}`;
    }));
    v.append(archive);
  }
  return { title: existing ? 'تعديل قيد' : kind.value === 'payment' ? 'دفعة جديدة' : 'مستحق جديد', view: v };
});

// ---------- الإعدادات والنسخ الاحتياطي ----------
const blobToDataUrl = (b) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(b); });

// ---------- النسخ التلقائي على Google Drive ----------
// مجلد «مشروعات التشطيب - نسخ احتياطية» ومساره مكتوب في الإعدادات،
// صلاحية drive.file فقط، التوكن في الذاكرة فقط، وJSON اليدوي باقٍ بديلًا.
let driveBusy = false, driveError = '', driveFiles = [], driveCandidate = null;
let driveToken = null, driveTokenExp = 0, gisLoading = null;
function driveCfg() {
  const base = { clientId: Drive.DEFAULT_CLIENT_ID, enabled: false, folderId: '',
    lastBackupAt: '', lastFile: '', lastHash: '', lastDaily: '', pending: false };
  try { return Object.assign(base, JSON.parse(ls.get(Drive.CFG_KEY) || '{}')); }
  catch { return base; }
}
function driveSaveCfg(cfg) { ls.set(Drive.CFG_KEY, JSON.stringify(cfg)); }
const onSettings = () => (location.hash.replace(/^#/, '') || '/') === '/settings';
function refreshSettings() { if (onSettings()) render().catch(() => {}); }

// نسخة كاملة قابلة للحفظ: صور الفواتير تتحول dataUrl حتى تعيش في JSON.
async function snapshotForBackup() {
  const snap = await repo.exportAll();
  snap.data.attachments = await Promise.all((snap.data.attachments || []).map(
    async ({ blob, ...r }) => ({ ...r, dataUrl: blob ? await blobToDataUrl(blob) : null })));
  return snap;
}
function downloadJson(snap, name) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(snap)], { type: 'application/json' }));
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
// استعادة آمنة موحدة لملف JSON وDrive: تحقق كامل أولًا، فك الصور،
// نسخة أمان فعلية من الحالي تُنزَّل ملفًا وتُحفظ داخل القاعدة،
// ثم استبدال ذرّي. فشل أي خطوة قبل الاستبدال يوقف الكل بلا مساس.
async function restoreSnapshot(snap) {
  validateSnapshot(snap);
  const prepared = structuredClone(snap);
  prepared.data.attachments = await Promise.all((prepared.data.attachments || []).map(
    async ({ dataUrl, ...r }) => {
      if (!dataUrl) return { ...r, blob: null };
      let blob;
      try { blob = await (await fetch(dataUrl)).blob(); }
      catch { throw new Error('صورة مرفقة في ملف النسخة تالفة؛ لم تتغير البيانات'); }
      return { ...r, blob };
    }));
  const safety = await snapshotForBackup();
  validateSnapshot(safety);
  const safetyName = `نسخة-أمان-قبل-الاستعادة-${today()}.json`;
  await repo.restore(prepared, true, {
    // تُنزَّل نسخة الأمان ويُنتظر إتمام التنزيل قبل أي استبدال.
    onSafety: async () => { downloadJson(safety, safetyName); },
    // وتُحفظ داخل القاعدة في نفس معاملة الاستبدال إن كان حجمها معقولًا،
    // فيقدر يرجع لها من الإعدادات لو ضاع الملف المنزَّل.
    safetySnapshot: JSON.stringify(safety).length < 25 * 1048576 ? safety : null,
  });
  toast('تمت الاستعادة — نسخة أمان من بياناتك السابقة نزلت ملفًا ومحفوظة في الإعدادات');
}

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gisLoading) return gisLoading;
  gisLoading = new Promise((ok, no) => {
    const sc = document.createElement('script');
    sc.src = 'https://accounts.google.com/gsi/client'; sc.async = true; sc.defer = true;
    // مهلة حتى لا يعلّق الزر صامتًا لو التحميل وقف في النص.
    const timer = setTimeout(() => { gisLoading = null; sc.remove();
      no(Error('تعذّر تحميل تسجيل دخول Google؛ تحقق من الإنترنت وحاول تاني')); }, 15000);
    sc.onload = () => { clearTimeout(timer); ok(); };
    sc.onerror = () => { clearTimeout(timer); gisLoading = null;
      no(Error('تعذّر تحميل تسجيل دخول Google؛ تحقق من الإنترنت')); };
    document.head.appendChild(sc);
  });
  return gisLoading;
}
function driveRequestToken(interactive) {
  const cfg = driveCfg();
  if (driveToken && Date.now() < driveTokenExp - 30000) return Promise.resolve(driveToken);
  if (!Drive.validClientId(cfg.clientId)) return Promise.reject(Error('إعداد Google غير جاهز'));
  return loadGis().then(() => new Promise((ok, no) => {
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
    // مهلة حتى لا يعلّق النسخ التلقائي صامتًا لو نافذة Google ما ردّتش.
    const timer = setTimeout(() => done(no, Error(interactive
      ? 'لم يكتمل تسجيل دخول Google؛ حاول تاني'
      : 'جلسة Google غير متاحة تلقائيًا؛ افتح الإعدادات وسجّل الدخول')), interactive ? 120000 : 20000);
    const client = google.accounts.oauth2.initTokenClient({ client_id: cfg.clientId, scope: Drive.SCOPE,
      callback: (r) => {
        if (r?.access_token) { driveToken = r.access_token; driveTokenExp = Date.now() + ((r.expires_in || 3600) * 1000); done(ok, driveToken); }
        else done(no, Error('لم يكتمل تسجيل دخول Google'));
      },
      error_callback: () => done(no, Error(interactive ? 'لم يكتمل تسجيل دخول Google أو أُلغي'
        : 'جلسة Google غير متاحة تلقائيًا؛ افتح الإعدادات وسجّل الدخول')) });
    client.requestAccessToken({ prompt: interactive ? '' : 'none' });
  }));
}
const driveClient = Drive.createClient({ fetch: (...a) => fetch(...a),
  getToken: (interactive) => driveRequestToken(interactive),
  onAuthError: () => { driveToken = null; driveTokenExp = 0; } });

async function driveEnsureFolder(interactive) {
  const cfg = driveCfg();
  if (cfg.folderId) {
    try {
      const f = await driveClient.apiJson('https://www.googleapis.com/drive/v3/files/' +
        encodeURIComponent(cfg.folderId) + '?fields=id,name,trashed', { interactive });
      if (f?.id && !f.trashed && f.name === Drive.FOLDER_NAME) {
        await driveClient.ensureIndex(cfg.folderId, interactive);
        return cfg.folderId;
      }
    } catch (e) { if (e.code === 'DRIVE_AUTH' || e.code === 'DRIVE_OFFLINE') throw e; }
  }
  let folder = await driveClient.findFolder(interactive);
  if (!folder) folder = await driveClient.createFolder(interactive);
  const next = driveCfg(); next.folderId = folder.id; driveSaveCfg(next);
  await driveClient.ensureIndex(folder.id, interactive);
  return folder.id;
}

async function driveBackupNow(opts = {}) {
  const cfg = driveCfg();
  if (!cfg.enabled && opts.kind !== 'safety') {
    if (opts.manual) throw Error('فعّل النسخ التلقائي أولًا');
    return { skipped: 'disabled' };
  }
  if (navigator.onLine === false) {
    cfg.pending = true; driveSaveCfg(cfg);
    driveError = 'في انتظار الإنترنت — بياناتك على الفون محفوظة';
    refreshSettings();
    if (opts.manual) throw Error(driveError);
    return { skipped: 'offline' };
  }
  if (driveBusy) return { skipped: 'busy' };
  driveBusy = true; driveError = '';
  refreshSettings();
  try {
    const snap = await snapshotForBackup();
    Drive.previewSnapshot(snap);
    // البصمة على البيانات فقط بلا وقت التصدير، حتى لا تُرفع نسخة بلا تغيير.
    const hash = await Drive.hashText(JSON.stringify(snap.data));
    if (!opts.force && hash === cfg.lastHash) {
      cfg.pending = false; cfg.lastDaily = Drive.dayKey(); driveSaveCfg(cfg);
      return { skipped: 'unchanged' };
    }
    const folderId = await driveEnsureFolder(!!opts.interactive);
    const name = Drive.fileName(opts.kind);
    const up = await driveClient.uploadText(folderId, name, JSON.stringify(snap), 'application/json',
      'نسخة احتياطية من تطبيق مشروعات التشطيب — ' + new Date().toLocaleString('ar-EG-u-nu-latn'),
      !!opts.interactive);
    const next = driveCfg();
    next.lastBackupAt = new Date().toISOString(); next.lastFile = up.name || name;
    next.lastHash = hash; next.pending = false; next.lastDaily = Drive.dayKey();
    driveSaveCfg(next);
    toast('اتنسخت على Google Drive');
    return { ok: true, file: next.lastFile };
  } catch (e) {
    const next = driveCfg(); next.pending = true; driveSaveCfg(next);
    driveError = e.message || String(e);
    if (opts.manual) throw e;
    return { error: driveError };
  } finally {
    driveBusy = false;
    refreshSettings();
  }
}
const driveScheduler = Drive.createScheduler(() => driveBackupNow({ reason: 'change' }), 15000);
function driveSchedule() {
  const cfg = driveCfg();
  if (!cfg.enabled) return;
  cfg.pending = true; driveSaveCfg(cfg);
  driveScheduler.schedule();
}
window.addEventListener('online', () => {
  const cfg = driveCfg();
  if (cfg.enabled && cfg.pending) driveScheduler.now();
});
async function driveDailyCheck() {
  const cfg = driveCfg();
  if (!cfg.enabled) return;
  if (cfg.pending || cfg.lastDaily !== Drive.dayKey()) await driveBackupNow({ reason: 'open' });
}

// لوحة Drive في الإعدادات: المسار المعروف مكتوب، وآخر نسخة ناجحة ظاهرة،
// ومفاتيح صغيرة أنيقة بهدف لمس كامل، واستعادة بمعاينة قبل الاستبدال.
function drivePanel() {
  const cfg = driveCfg();
  const fmtAt = (v) => v ? new Date(v).toLocaleString('ar-EG-u-nu-latn') : 'لا توجد بعد';
  const status = driveBusy ? 'جارٍ النسخ إلى Google Drive…'
    : driveError ? driveError
    : !cfg.enabled ? 'النسخ التلقائي متوقف. فعّله وسجّل دخول Google مرة واحدة، وبعدها النسخ يشتغل والتطبيق مفتوح.'
    : cfg.pending ? 'فيه تغييرات لسه ما اتنسختش؛ هتتنسخ تلقائيًا أو اضغط «انسخ الآن».'
    : 'النسخ التلقائي شغال والتطبيق مفتوح.';
  const sw = h('input', { type: 'checkbox', id: 'drive-enabled', 'aria-label': 'تفعيل النسخ التلقائي على Google Drive' });
  sw.checked = cfg.enabled;
  sw.addEventListener('change', () => {
    const c = driveCfg(); c.enabled = sw.checked; driveSaveCfg(c); driveError = '';
    refreshSettings();
    if (sw.checked) driveSchedule();
  });
  const key = (label, fn, cls = '') => {
    const b = h('button', { class: 'drive-mini ' + cls, type: 'button' }, label);
    b.addEventListener('click', () => guard(b, fn));
    return b;
  };
  const kids = [
    h('div', { class: 'drive-head' },
      h('b', {}, 'النسخ التلقائي على Google Drive'),
      h('label', { class: 'drive-switch' }, sw, h('span', { 'aria-hidden': 'true' }))),
    h('div', { class: 'drive-path' },
      h('span', {}, 'المسار المعروف'),
      h('b', { dir: 'ltr' }, Drive.PATH_TEXT)),
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'آخر نسخة ناجحة على Drive'),
      h('span', {}, fmtAt(cfg.lastBackupAt))),
    cfg.lastFile && h('div', { class: 'drive-file-name', dir: 'ltr' }, cfg.lastFile),
    h('div', { class: 'drive-status' + (driveError ? ' bad' : '') }, status),
    h('div', { class: 'drive-actions' },
      key('تسجيل دخول Google', async () => {
        try {
          const c = driveCfg(); c.enabled = true; driveSaveCfg(c);
          await driveRequestToken(true);
          await driveEnsureFolder(true);
          await driveBackupNow({ manual: true, interactive: true });
        } catch (e) { driveError = e.message || String(e); refreshSettings(); }
      }, 'gold'),
      key('انسخ الآن', async () => {
        try { await driveBackupNow({ manual: true, interactive: true, force: true }); }
        catch (e) { driveError = e.message; refreshSettings(); }
      }),
      key('نسخ Drive والاستعادة', async () => {
        try {
          const folderId = await driveEnsureFolder(true);
          driveFiles = await driveClient.listBackups(folderId, true);
          driveError = driveFiles.length ? '' : 'لسه مفيش نسخ على Drive — اضغط «انسخ الآن»';
        } catch (e) { driveError = e.message; }
        refreshSettings();
      }),
      key('قطع الاتصال', async () => {
        if (driveToken && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(driveToken, () => {});
        driveToken = null; driveTokenExp = 0;
        const c = driveCfg(); c.enabled = false; driveSaveCfg(c);
        driveFiles = []; driveCandidate = null; driveError = '';
        toast('اتقطع اتصال Google Drive');
        refreshSettings();
      })),
  ];
  if (driveFiles.length) {
    kids.push(h('div', { class: 'drive-files' }, ...driveFiles.map((f) => {
      const b = h('button', { class: 'drive-mini', type: 'button' }, 'معاينة واستعادة');
      b.addEventListener('click', () => guard(b, async () => {
        try {
          const data = JSON.parse(await driveClient.downloadText(f.id, true));
          driveCandidate = { id: f.id, name: f.name, data, preview: Drive.previewSnapshot(data) };
          driveError = '';
        } catch (e) { driveCandidate = null; driveError = e.message || 'الملف مش نسخة صالحة لمشروعات التشطيب'; }
        refreshSettings();
      }));
      return h('div', { class: 'drive-file' },
        h('span', { dir: 'ltr' }, f.name),
        h('small', {}, f.createdTime ? new Date(f.createdTime).toLocaleString('ar-EG-u-nu-latn') : ''),
        b);
    })));
  }
  if (driveCandidate) {
    const p = driveCandidate.preview;
    const confirmBtn = h('button', { class: 'drive-mini gold', type: 'button' }, 'تأكيد الاستعادة');
    confirmBtn.addEventListener('click', () => guard(confirmBtn, async () => {
      try {
        // نسخة أمان من الحالي على Drive أولًا؛ لو فشلت تتوقف الاستعادة.
        await driveBackupNow({ manual: true, interactive: true, force: true, kind: 'safety' });
        await restoreSnapshot(driveCandidate.data);
        driveCandidate = null; driveFiles = [];
        toast('اتستعادت النسخة من Google Drive');
        driveSchedule();
        location.hash = '#/';
      } catch (e) {
        driveError = 'ما تمتش الاستعادة: ' + (e.message || e);
        refreshSettings();
      }
    }));
    const cancelBtn = h('button', { class: 'drive-mini', type: 'button' }, 'إلغاء');
    cancelBtn.addEventListener('click', () => { driveCandidate = null; refreshSettings(); });
    kids.push(h('div', { class: 'drive-candidate' },
      h('b', {}, 'معاينة الاستعادة'),
      h('small', { dir: 'ltr' }, driveCandidate.name),
      h('span', {}, `${p.projects} مشروع · ${p.transactions} حركة · ${p.parties} طرف · ${p.officeParties || 0} طرف مكتب · ${p.officeEntries || 0} قيد مكتب · ${p.officeWorkItems || 0} تفصيلة شغل · ${p.attachments} صورة/مرفق · ${p.statements} كشف مقفول`),
      p.exportedAt && h('span', {}, 'تاريخ النسخة: ' + fmtAt(p.exportedAt)),
      h('span', {}, 'قبل الاستبدال هتترفع نسخة أمان من بياناتك الحالية على Drive؛ لو فشلت تتوقف الاستعادة.'),
      h('div', { class: 'drive-actions' }, confirmBtn, cancelBtn)));
  }
  return h('div', { class: 'card drive-panel' }, ...kids.filter(Boolean));
}

route(/^\/settings$/, async () => {
  const last = (await repo.get('meta', 'lastBackupAt'))?.value;
  const safetyRec = (await repo.get('meta', 'preRestoreSafety'))?.value;
  const exp = h('button', { class: 'btn pri' }, 'حفظ نسخة احتياطية (ملف)');
  exp.addEventListener('click', () => guard(exp, async () => {
    const snap = await snapshotForBackup();
    const url = URL.createObjectURL(new Blob([JSON.stringify(snap)], { type: 'application/json' }));
    const a = h('a', { href: url, download: `نسخة-التشطيب-${today()}.json` }); document.body.append(a); a.click(); a.remove();
    await repo.a.put('meta', { id: 'lastBackupAt', value: new Date().toISOString() });
    toast('تم إنشاء ملف النسخة. احفظه في «الملفات» أو أرسله لنفسك.');
  }));
  // اختيار ملف الاستعادة بمفتاح عربي أنيق بدل زر المتصفح الإنجليزي،
  // واسم الملف المختار يظهر على المفتاح نفسه قبل الاستعادة.
  const fin = h('input', { type: 'file', accept: 'application/json', id: 'restore-file', class: 'hidden-file' });
  const finLabel = h('label', { class: 'btn file-pick', for: 'restore-file' }, '📁 اختيار ملف النسخة الاحتياطية');
  fin.addEventListener('change', () => {
    finLabel.textContent = fin.files[0] ? `📁 ${fin.files[0].name}` : '📁 اختيار ملف النسخة الاحتياطية';
  });
  const imp = h('button', { class: 'btn bad' }, 'استعادة من ملف نسخة احتياطية');
  imp.addEventListener('click', () => guard(imp, async () => {
    if (!fin.files[0]) throw new Error('اختر ملف النسخة أولاً');
    let snap;
    try { snap = JSON.parse(await fin.files[0].text()); }
    catch { throw new Error('الملف تالف أو ليس JSON صالحًا؛ لم تتغير البيانات'); }
    // تحقق كامل ومعاينة قبل التأكيد وقبل مسح أي شيء.
    const p = Drive.previewSnapshot(snap);
    if (!confirm(`ستُستبدل البيانات الحالية بمحتوى الملف: ${p.projects} مشروع و${p.transactions} حركة و${p.attachments} صورة/مرفق و${p.statements} كشف مقفول. قبل الاستبدال هتنزل نسخة أمان من بياناتك الحالية ملفًا وتتحفظ في الإعدادات. متابعة؟`)) return;
    await restoreSnapshot(snap);
    location.hash = '#/';
  }));
  // بند المساعدة والدعم في الإعدادات يفتح نفس شيت زر «؟» في الترويسة.
  const helpBtn = h('button', { class: 'btn help-entry', type: 'button' },
    h('span', { class: 'help-entry-icon', 'aria-hidden': 'true' }, '؟'),
    h('span', { class: 'help-entry-text' }, 'المساعدة والدعم',
      h('small', {}, 'شرح كل شاشة في مكان واحد')),
    h('span', { class: 'help-entry-arrow', 'aria-hidden': 'true' }, '‹'));
  helpBtn.addEventListener('click', openHelp);
  // الإعدادات تخصصات كلٌّ يفتح وحده (قاعدة محمد 23 ديسمبر): النسخ
  // الاحتياطي لا يعرض الصوت، والصوت لا يعرض غيره.
  const sections = [
    ['النسخ الاحتياطي', h('div', {},
      h('div', { class: 'card' }, h('div', { class: 'row' }, h('span', { class: 'k' }, 'آخر نسخة احتياطية'), h('span', {}, last ? new Date(last).toLocaleString('ar-EG-u-nu-latn') : 'لا توجد'))),
      h('h2', {}, 'النسخ الاحتياطي على Google Drive'),
      drivePanel(),
      h('h2', {}, 'نسخة JSON يدوية (خطة بديلة)'),
      exp,
      h('h2', {}, 'الاستعادة'), finLabel, fin, imp,
      ...(safetyRec?.snapshot ? [
        h('h2', {}, 'نسخة أمان قبل آخر استعادة'),
        h('div', { class: 'card' }, h('div', { class: 'row' },
          h('span', { class: 'k' }, 'اتحفظت'),
          h('span', {}, new Date(safetyRec.at).toLocaleString('ar-EG-u-nu-latn')))),
        (() => {
          const b = h('button', { class: 'btn' }, 'تنزيل نسخة الأمان قبل آخر استعادة');
          b.addEventListener('click', () => {
            downloadJson(safetyRec.snapshot, `نسخة-أمان-قبل-الاستعادة-${localDateStr(safetyRec.at)}.json`);
            toast('نزّل ملف نسخة الأمان');
          });
          return b;
        })(),
      ] : []))],
    ['الصوت والاهتزاز', h('div', {},
      h('div', { class: 'card' },
        h('label', { class: 'check' }, (() => { const c = h('input', { type: 'checkbox' }); c.checked = prefs.sound(); c.addEventListener('change', () => { ls.set('sound', c.checked ? '1' : '0'); drawSound(); }); return c; })(), ' أصوات الخطوات'),
        h('label', { class: 'check' }, (() => { const c = h('input', { type: 'checkbox' }); c.checked = prefs.vib(); c.addEventListener('change', () => { ls.set('vib', c.checked ? '1' : '0'); feedback('tap'); }); return c; })(), ' اهتزاز عند الضغط')))],
  ];
  const nav = h('div', { class: 'spec-nav' });
  const body = h('div', {});
  const open = (i) => {
    body.replaceChildren(sections[i][1]);
    [...nav.children].forEach((b, j) => b.classList.toggle('on', i === j));
  };
  sections.forEach(([name], i) => {
    const b = h('button', { class: 'spec-key', type: 'button' }, name);
    b.addEventListener('click', () => open(i));
    nav.append(b);
  });
  open(0);
  return { title: 'الإعدادات', view: h('div', {}, nav, body, helpBtn) };
});

// ---------- شارة الإصدار والتحديث ----------
// قاعدة محمد (22 ديسمبر 2026): رقم النسخة بخط صغير تحت العنوان، ولو وصل
// تحديث منتظر كلمة «تحديث» تاخد مكانه في نفس الموضع لحد ما يضغطها، وبعد
// التحديث يرجع رقم آخر إصدار لوحده. لا تفعيل صامت ولا إعادة تحميل إلا
// بضغطته هو، فلا يضيع نموذج مفتوح. البيانات في IndexedDB لا تُمس.
// حد الآيفون: ظهور «تحديث» يعتمد على فحص المتصفح لعامل الخدمة، وقد يتأخر
// لفتحة تالية في وضع الشاشة الرئيسية؛ الفحص هنا عند الفتح وعند الرجوع
// للتطبيق يقرّبه ولا يلغيه.
let waitingWorker = null;
function paintVersionBadge(updateReady) {
  const b = $('versionBadge'); if (!b) return;
  b.textContent = updateReady ? 'تحديث' : 'نسخة ' + APP_VERSION;
  b.classList.toggle('has-update', !!updateReady);
  b.setAttribute('aria-label', updateReady ? 'فيه تحديث — اضغط للتحديث' : 'نسخة ' + APP_VERSION);
  b.title = updateReady ? 'يوجد تحديث — اضغط للتحديث' : 'إصدار البرنامج ' + APP_VERSION;
}
function setupVersionBadge() {
  const b = $('versionBadge'); if (!b) return;
  paintVersionBadge(false);
  let updateRequested = false;
  b.addEventListener('click', () => {
    if (!waitingWorker) return;
    feedback('tap');
    updateRequested = true;
    b.textContent = 'جارٍ التحديث…';
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
  });
  if (!('serviceWorker' in navigator) || !location.protocol.startsWith('http')) return;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (updateRequested) {
      if (reloading) return;
      reloading = true; location.reload();
      return;
    }
    // التحديث اتفعّل من غير ضغطة هنا (وصول v34 الانتقالي من v33، أو
    // ضغطة في نافذة تانية): الشارة ترجع لرقم النسخة الشغالة فعلًا
    // بدل ما تفضل «تحديث» عالقة، ومن غير إعادة تحميل مفاجئة.
    waitingWorker = null; paintVersionBadge(false);
  });
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const watch = (w) => {
      if (!w) return;
      w.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) {
          waitingWorker = w; paintVersionBadge(true);
        }
      });
    };
    if (reg.waiting && navigator.serviceWorker.controller) { waitingWorker = reg.waiting; paintVersionBadge(true); }
    reg.addEventListener('updatefound', () => watch(reg.installing));
    const check = () => reg.update().catch(() => {});
    check();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  }).catch(() => {});
}
setupVersionBadge();

// ---------- التشغيل ----------
(async function start() {
  try {
    const adapter = await new IdbAdapter().open();
    repo = new Repo(adapter);
    await repo.init();
    // أي تغيير حقيقي في البيانات يجدول نسخة Drive (بعد 15 ثانية، وبصمة تمنع التكرار).
    for (const m of ['put', 'deleteEmptyItem', 'deleteProject', 'restoreDeletedProject', 'archiveProject', 'restoreProject', 'unarchive', 'approveStatement', 'restore']) {
      const orig = repo[m].bind(repo);
      repo[m] = async (...a) => { const r = await orig(...a); driveSchedule(); return r; };
    }
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
    await render();
    driveDailyCheck().catch(() => {});
  } catch (e) {
    main.replaceChildren(h('div', { class: 'banner' }, 'تعذر فتح قاعدة البيانات: ' + (e.message || e)));
  }
})();
