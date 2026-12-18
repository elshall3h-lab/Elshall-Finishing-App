import { IdbAdapter } from '../db/idb-adapter.js';
import { Repo, newId } from '../db/repo.js';
import { TX_TYPES, PROJECT_STATUS } from '../core/schema.js';
import { projectSummary, partyLedger, finalStatementSummary } from '../core/calc.js';
import { toPiasters, formatEGP } from '../core/money.js';
import { buildTransaction, visibleFields } from './txform.js';
import { buildClientStatement, statementText, statementPdfBlob } from './statement.js';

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
const money = (p) => formatEGP(p);
const today = () => new Date().toISOString().slice(0, 10);
const typeLabel = (t) => TX_TYPES[t]?.label ?? t;
const STATUS_AR = { active: 'جارٍ', paused: 'متوقف', done: 'منتهٍ', archived: 'مؤرشف' };
const KIND_AR = { supplier: 'مورد', contractor: 'مقاول', craftsman: 'صنايعي' };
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
const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

function field(label, input) { return h('div', {}, h('label', {}, label), input); }
function select(options, value, attrs = {}) {
  const s = h('select', attrs);
  for (const [v, t] of options) s.append(h('option', { value: v, selected: v === value }, t));
  return s;
}
async function guard(btn, fn) {
  btn.disabled = true;
  try { await fn(); } catch (e) { toast(e.message || 'حدث خطأ'); } finally { btn.disabled = false; }
}

// ---------- التوجيه ----------
const routes = [];
const route = (re, fn) => routes.push([re, fn]);
async function render() {
  const hash = location.hash.replace(/^#/, '') || '/';
  const path = hash.split('?')[0];
  const query = new URLSearchParams(hash.split('?')[1] || '');
  for (const [re, fn] of routes) {
    const m = re.exec(path);
    if (m) {
      $('back').textContent = path === '/' ? '⌂ الرئيسية' : '› رجوع';
      const out = await fn(m, query);
      $('title').textContent = out.title;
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
const soundBtn = $('sound');
const drawSound = () => { soundBtn.textContent = prefs.sound() ? '🔊' : '🔇'; soundBtn.setAttribute('aria-label', prefs.sound() ? 'كتم الصوت' : 'تشغيل الصوت'); };
soundBtn.addEventListener('click', () => { ls.set('sound', prefs.sound() ? '0' : '1'); drawSound(); feedback('tap'); });
drawSound();
window.addEventListener('hashchange', render);
document.addEventListener('click', (e) => { if (e.target.closest('button,.btn,.tile,.item')) feedback('tap'); });

// ---------- الرئيسية ----------
route(/^\/$/, async () => {
  const v = h('div');
  const last = (await repo.get('meta', 'lastBackupAt'))?.value;
  const days = last ? (Date.now() - new Date(last)) / 864e5 : Infinity;
  if (days > 7) {
    v.append(h('div', { class: 'banner' }, last ? 'مضى أكثر من أسبوع على آخر نسخة احتياطية.' : 'لم تأخذ نسخة احتياطية بعد.', ' ',
      h('a', { href: '#/settings' }, 'خذ نسخة الآن')));
  }
  const [projects, txs] = await Promise.all([repo.list('projects'), repo.list('transactions')]);
  const liveP = projects.filter((p) => !p.archived);
  const all = projectSummary(txs.filter((t) => liveP.some((p) => p.id === t.projectId)), null);
  v.append(h('div', { class: 'stats' },
    h('div', { class: 'stat' }, h('b', {}, String(liveP.length)), h('small', {}, 'مشروع')),
    h('div', { class: 'stat' }, h('b', {}, money(all.cost)), h('small', {}, 'إجمالي التكلفة')),
    h('div', { class: 'stat' }, h('b', {}, money(all.netDue)), h('small', {}, 'صافي المستحق'))));
  const tile = (href, icon, label, pri) => h('a', { class: 'tile' + (pri ? ' pri' : ''), href }, h('span', { class: 'tic' }, icon), label);
  v.append(h('div', { class: 'grid' },
    tile('#/projects', '🏗️', 'مشروعاتي'),
    tile('#/tx/new', '➕', 'إضافة مصروف', true),
    tile('#/tx/new?scan=1', '📷', 'تصوير فاتورة'),
    tile('#/items', '🚪', 'بوابة البنود'),
    tile('#/statements', '🧾', 'الكشوف النهائية'),
    tile('#/parties', '👷', 'الموردون والمقاولون'),
    tile('#/reports', '📊', 'التقارير'),
  ));
  v.append(h('a', { class: 'btn', href: '#/settings' }, 'الإعدادات والنسخ الاحتياطي'));
  return { title: 'الرئيسية', view: v };
});
route(/^\/reports$/, async () => {
  const [projects, txs, items] = await Promise.all([repo.list('projects'), repo.list('transactions'), repo.list('items')]);
  const v = h('div');
  const byItem = new Map();
  for (const t of txs.filter((t) => !t.archived && TX_TYPES[t.type]?.kind === 'cost'))
    byItem.set(t.itemId || '', (byItem.get(t.itemId || '') || 0) + t.amount);
  const itemName = Object.fromEntries(items.map((i) => [i.id, i.name]));
  v.append(h('h2', {}, 'التكلفة حسب البند'));
  const c1 = h('div', { class: 'card' });
  const rows = [...byItem.entries()].sort((a, b) => b[1] - a[1]);
  if (!rows.length) c1.append(h('div', { class: 'empty' }, 'لا توجد تكاليف بعد.'));
  for (const [id, amt] of rows) c1.append(h('div', { class: 'row' }, h('span', { class: 'k' }, itemName[id] || 'بدون بند'), h('span', { class: 'num' }, money(amt))));
  v.append(c1, h('h2', {}, 'حسب المشروع'));
  const c2 = h('div', { class: 'card' });
  for (const p of projects.filter((p) => !p.archived)) {
    const s = projectSummary(txs.filter((t) => t.projectId === p.id), null);
    c2.append(h('a', { class: 'item', href: `#/project/${p.id}` },
      h('div', {}, h('div', {}, p.name), h('div', { class: 'sub' }, `المحصَّل ${money(s.collected)}`)),
      h('div', { class: 'num' }, money(s.cost))));
  }
  if (!c2.children.length) c2.append(h('div', { class: 'empty' }, 'لا توجد مشروعات.'));
  v.append(c2);
  return { title: 'التقارير', view: v };
});
route(/^\/statements$/, async () => {
  const [projects, statements] = await Promise.all([repo.list('projects'), repo.list('statements')]);
  const v = h('div');
  const finals = statements.filter((x) => x.kind === 'final').sort((a, b) => (b.approvedAt || '').localeCompare(a.approvedAt || ''));
  const c = h('div', { class: 'card' });
  if (!finals.length) c.append(h('div', { class: 'empty' }, 'لا توجد كشوف نهائية مقفولة بعد. اقفل كشفًا من داخل المشروع.'));
  for (const st of finals) {
    const p = projects.find((x) => x.id === st.projectId);
    c.append(h('a', { class: 'item', href: `#/final/${st.projectId}` },
      h('div', {}, h('div', {}, p?.name || 'مشروع'), h('div', { class: 'sub' }, `نسخة ${st.revision} • ${new Date(st.approvedAt).toLocaleDateString('ar-EG-u-nu-latn')}`)),
      h('div', { class: 'num' }, money(st.summary.totalAfterProfit ?? st.summary.clientTotal))));
  }
  v.append(c);
  return { title: 'الكشوف النهائية', view: v };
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
  v.append(h('a', { class: 'btn pri', href: '#/project-form' }, '+ مشروع جديد'));
  return { title: 'مشروعاتي', view: v };
});

route(/^\/project-form(?:\/(.+))?$/, async (m) => {
  const p = (m[1] && (await repo.get('projects', m[1]))) || { id: newId(), status: 'active' };
  const f = {
    name: h('input', { value: p.name || '' }), client: h('input', { value: p.client || '' }),
    address: h('input', { value: p.address || '' }),
    start: h('input', { type: 'date', value: p.startDate || '' }), end: h('input', { type: 'date', value: p.endDate || '' }),
    budget: h('input', { inputmode: 'decimal', value: p.budget != null ? String(p.budget / 100) : '' }),
    status: select(PROJECT_STATUS.map((s) => [s, STATUS_AR[s]]), p.status),
    notes: h('textarea', {}, p.notes || ''),
  };
  const save = h('button', { class: 'btn pri' }, 'حفظ');
  save.addEventListener('click', () => guard(save, async () => {
    if (!f.name.value.trim()) throw new Error('أدخل اسم المشروع');
    await repo.put('projects', {
      ...p, name: f.name.value.trim(), client: f.client.value.trim(), address: f.address.value.trim(),
      startDate: f.start.value, endDate: f.end.value, budget: f.budget.value ? toPiasters(f.budget.value) : undefined,
      status: f.status.value, notes: f.notes.value.trim(),
    });
    ls.set('lastProject', p.id);
    toast('تم الحفظ');
    location.hash = `#/project/${p.id}`;
  }));
  return {
    title: m[1] ? 'تعديل المشروع' : 'مشروع جديد',
    view: h('div', {}, field('اسم المشروع', f.name), field('اسم العميل', f.client), field('العنوان', f.address),
      field('تاريخ البداية', f.start), field('تاريخ النهاية', f.end), field('الميزانية التقديرية (ج.م)', f.budget),
      field('الحالة', f.status), field('ملاحظات', f.notes), save),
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

  v.append(h('div', { class: 'card' },
    h('div', { class: 'sub' }, [p.client, p.address].filter(Boolean).join(' • ')),
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'إجمالي التكلفة'), h('span', { class: 'num big' }, money(s.cost))),
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'المحصَّل من العميل'), h('span', { class: 'num pos' }, money(s.collected))),
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'صافي المستحق'), h('span', { class: 'num big' }, money(s.netDue))),
    p.budget != null && h('div', { class: 'row' }, h('span', { class: 'k' }, 'الميزانية التقديرية'), h('span', { class: 'num' }, money(p.budget))),
  ));
  v.append(h('a', { class: 'btn pri', href: `#/tx/new?project=${id}` }, '+ حركة جديدة'));
  v.append(h('a', { class: 'btn', href: `#/final/${id}` }, 'قفل الكشف النهائي'));

  v.append(h('h2', {}, 'الحركات'));
  const list = h('div', { class: 'card' });
  if (!txs.length) list.append(h('div', { class: 'empty' }, 'لا توجد حركات.'));
  for (const t of txs) {
    list.append(h('a', { class: 'item', href: `#/tx/${t.id}` },
      h('div', {}, h('div', {}, t.description || itemName[t.itemId] || typeLabel(t.type)),
        h('div', { class: 'sub' }, [t.date, typeLabel(t.type), itemName[t.itemId], partyName[t.partyId],
          (t.details || []).map((d) => [d.desc, d.qty != null ? `${d.qty} م` : ''].filter(Boolean).join(' ')).filter(Boolean).join('، ')].filter(Boolean).join(' • '))),
      h('div', { class: 'num' }, money(t.amount))));
  }
  v.append(list);

  v.append(h('a', { class: 'btn', href: `#/project-form/${id}` }, 'تعديل بيانات المشروع'));
  return { title: p.name, view: v };
});

// ---------- نموذج الحركة ----------
route(/^\/tx\/(.+)$/, async (m, q) => {
  const [projects, items, parties] = await Promise.all([repo.list('projects'), repo.list('items'), repo.list('parties')]);
  const existing = m[1] === 'new' ? null : await repo.get('transactions', m[1]);
  const live = projects.filter((p) => !p.archived);
  if (!live.length) return { title: 'حركة جديدة', view: h('div', { class: 'empty' }, 'أضف مشروعاً أولاً.', h('a', { class: 'btn pri', href: '#/project-form' }, '+ مشروع جديد')) };

  const st = existing
    ? { ...existing, desc: existing.description, amount: String(existing.amount / 100), pay: existing.paymentStatus, method: existing.paymentMethod,
        details: (existing.details?.length ? existing.details : (existing.qty != null && existing.unitPrice != null
          ? [{ desc: existing.description || '', qty: existing.qty, unitPrice: existing.unitPrice, amount: existing.amount }] : []))
          .map((d) => ({ desc: d.desc || '', qty: d.qty != null ? String(d.qty) : '', price: d.unitPrice != null ? String(d.unitPrice / 100) : '',
            total: String(d.amount / 100), _edited: !(d.qty != null && d.unitPrice != null && Math.round(d.qty * d.unitPrice) === d.amount) })) }
    : { id: newId(), projectId: q.get('project') || ls.get('lastProject') || live[0].id, date: today(), type: ls.get('lastType') || 'petty', pay: 'paid', method: 'cash', details: [], itemId: q.get('item') || undefined };
  let file = null;
  const view = h('div');

  function draw() {
    const f = visibleFields(st.type);
    const body = h('div');
    const bind = (el, key) => { el.addEventListener('input', () => { st[key] = el.value; }); return el; };
    body.append(field('المشروع', bind(select(live.map((p) => [p.id, p.name]), st.projectId), 'projectId')));
    body.append(field('التاريخ', bind(h('input', { type: 'date', value: st.date }), 'date')));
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
      // تفاصيل اختيارية داخل نفس البند: بيان + كام متر + سعر + إجمالي،
      // ويمكن أكثر من تفصيلة، أو بلا تفاصيل ويُدخل السعر فقط.
      const box = h('div', { class: 'detail-box' },
        h('div', { class: 'detail-title' }, 'تفاصيل البند (اختياري)'),
        h('div', { class: 'hint' }, 'بيان ومتر وسعر، والإجمالي يتحسب تلقائيًا ويمكن تعديله. أو اتركها فاضية واكتب السعر فقط تحت.'));
      const numAr = (x) => Number(String(x || '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace('٫', '.'));
      (st.details || []).forEach((line, i) => {
        const descIn = h('input', { value: line.desc || '', placeholder: 'البيان: المطبخ، الحمام…' });
        const qtyIn = h('input', { inputmode: 'decimal', value: line.qty || '', placeholder: 'كام متر' });
        const priceIn = h('input', { inputmode: 'decimal', value: line.price || '', placeholder: 'سعر المتر' });
        const totalIn = h('input', { inputmode: 'decimal', value: line.total || '', placeholder: 'الإجمالي' });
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
        descIn.addEventListener('input', sync);
        qtyIn.addEventListener('input', autoTotal);
        priceIn.addEventListener('input', autoTotal);
        totalIn.addEventListener('input', () => { line._edited = totalIn.value.trim() !== ''; sync(); });
        const del = h('button', { class: 'del-btn', type: 'button', 'aria-label': 'حذف التفصيلة' }, '✕');
        del.addEventListener('click', () => { st.details.splice(i, 1); draw(); });
        box.append(h('div', { class: 'detail-row' },
          h('div', { class: 'detail-head' }, field('البيان', descIn), del),
          h('div', { class: 'grid3' }, field('كام متر', qtyIn), field('سعر المتر (ج.م)', priceIn), field('الإجمالي (ج.م)', totalIn))));
      });
      const addBtn = h('button', { class: 'btn', type: 'button' }, '+ إضافة تفصيلة (بيان جديد)');
      addBtn.addEventListener('click', () => { st.details = st.details || []; st.details.push({ desc: '', qty: '', price: '', total: '', _edited: false }); draw(); });
      box.append(addBtn);
      totalEl = h('div', { class: 'row' }, h('span', { class: 'k' }, 'إجمالي البند'), h('span', { class: 'num big' }, ''));
      box.append(totalEl);
      body.append(box);
    }
    const hasDetailLines = (st.details || []).some((l) => [l.desc, l.qty, l.price, l.total].some((x) => String(x || '').trim() !== ''));
    if (f.includes('amount') && !(f.includes('details') && hasDetailLines)) {
      body.append(field(f.includes('details') ? 'السعر فقط دون تفاصيل (ج.م)' : 'المبلغ (ج.م)',
        bind(h('input', { inputmode: 'decimal', value: st.amount || '' }), 'amount')));
    }
    if (f.includes('party')) {
      const pOpts = parties.filter((x) => !x.archived).map((x) => [x.id, `${x.name} (${KIND_AR[x.kind]})`]);
      const sel = select([['', 'اختر الطرف'], ...pOpts, ['__new', '+ طرف جديد…']], st.partyId || '');
      sel.addEventListener('change', async () => {
        if (sel.value !== '__new') { st.partyId = sel.value; return; }
        const name = (prompt('اسم المورد أو المقاول') || '').trim();
        if (!name) { sel.value = st.partyId || ''; return; }
        const kind = confirm('هل هو مقاول أو صنايعي؟ (موافق = مقاول، إلغاء = مورد)') ? 'contractor' : 'supplier';
        const rec = await repo.put('parties', { name, kind });
        parties.push(rec); st.partyId = rec.id; draw();
      });
      body.append(field('المورد / المقاول / الصنايعي', sel));
    }
    if (f.includes('pay')) body.append(field('حالة الدفع', bind(select([['paid', 'مدفوع'], ['credit', 'آجل (يُسجَّل على الطرف)']], st.pay), 'pay')));
    if (f.includes('method') || (f.includes('pay'))) {
      body.append(field('طريقة الدفع', bind(select([['cash', 'نقداً'], ['transfer', 'تحويل'], ['cheque', 'شيك'], ['wallet', 'محفظة']], st.method || 'cash'), 'method')));
    }
    if (q.get('scan')) body.append(h('div', { class: 'banner' }, 'صوّر الفاتورة من خانة «صورة الفاتورة» تحت، ثم أكمل البيانات واحفظ.'));
    const fin = h('input', { type: 'file', accept: 'image/*,application/pdf', capture: 'environment' });
    fin.addEventListener('change', () => { file = fin.files[0] || null; });
    body.append(field(existing?.attachmentId ? 'استبدال صورة الفاتورة أو PDF' : 'صورة الفاتورة أو PDF (اختياري)', fin));
    if (existing?.attachmentId) {
      const attBtn = h('button', { class: 'btn', type: 'button' }, 'عرض صورة الفاتورة المرفقة');
      attBtn.addEventListener('click', () => guard(attBtn, async () => {
        const att = await repo.get('attachments', existing.attachmentId);
        if (!att?.blob) throw new Error('المرفق غير موجود');
        const url = URL.createObjectURL(att.blob);
        window.open(url, '_blank');
      }));
      body.append(attBtn);
    }
    body.append(field('ملاحظات (اختياري)', bind(h('textarea', {}, st.notes || ''), 'notes')));

    const save = h('button', { class: 'btn pri' }, 'حفظ');
    save.addEventListener('click', () => guard(save, async () => {
      const tx = buildTransaction(st);
      if (file) {
        const att = await repo.put('attachments', { id: newId(), transactionId: tx.id, projectId: tx.projectId, name: file.name, mime: file.type, blob: file });
        tx.attachmentId = att.id;
      } else if (existing?.attachmentId) tx.attachmentId = existing.attachmentId;
      await repo.put('transactions', tx);
      ls.set('lastProject', tx.projectId);
      toast('تم الحفظ');
      location.hash = `#/project/${tx.projectId}`;
    }));
    body.append(save);

    if (existing) {
      if (TX_TYPES[existing.type].kind === 'cost') {
        const rs = select(items.filter((i) => !i.archived).map((i) => [i.id, i.name]), existing.itemId);
        const rb = h('button', { class: 'btn' }, 'ترحيل إلى هذا البند');
        rb.addEventListener('click', () => guard(rb, async () => {
          if (!confirm('ترحيل الحركة إلى البند المختار؟ سيتم أخذ نسخة احتياطية أولاً.')) return;
          await repo.reclassifyTransaction(existing.id, rs.value, true);
          toast('تم الترحيل'); render();
        }));
        body.append(h('h2', {}, 'ترحيل الحركة إلى بند آخر'), rs, rb);
      }
      const ab = h('button', { class: 'btn bad' }, 'أرشفة الحركة');
      ab.addEventListener('click', () => guard(ab, async () => {
        if (!confirm('أرشفة هذه الحركة؟ لن تُحذف نهائياً، لكنها تخرج من الحسابات.')) return;
        await repo.archive('transactions', existing.id);
        toast('تمت الأرشفة'); location.hash = `#/project/${existing.projectId}`;
      }));
      body.append(ab);
    }
    view.replaceChildren(body);
    refreshTotal();
    function refreshTotal() {
      if (!totalEl) return;
      let sum = 0;
      for (const l of st.details || []) { try { sum += toPiasters(l.total || ''); } catch {} }
      totalEl.lastChild.textContent = money(sum);
    }
  }
  draw();
  return { title: existing ? 'تعديل حركة' : 'حركة جديدة', view };
});


// ---------- قفل الكشف النهائي ----------
// النسبة المئوية تظهر هنا فقط عند القفل وتُضاف على الإجمالي، دون عرض أي مبلغ إضافي منفصل.
route(/^\/final\/(.+)$/, async (m) => {
  const id = m[1];
  const p = await repo.get('projects', id);
  if (!p) return { title: 'غير موجود', view: h('div', { class: 'empty' }, 'المشروع غير موجود.') };
  const [allTx, statements] = await Promise.all([repo.list('transactions'), repo.list('statements')]);
  const txs = allTx.filter((t) => t.projectId === id && !t.archived);
  const closed = statements.filter((x) => x.projectId === id && x.kind === 'final')
    .sort((a, b) => b.revision - a.revision)[0];
  const v = h('div');
  const pctIn = h('input', { inputmode: 'decimal', placeholder: 'مثال: 10', value: '' });
  const rows = h('div', { class: 'card' });
  const pctBp = () => {
    const n = Number(String(pctIn.value || '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace('٫', '.'));
    return pctIn.value.trim() !== '' && Number.isFinite(n) ? Math.round(n * 100) : null;
  };
  function drawRows() {
    const bp = pctBp();
    let sum;
    try { sum = finalStatementSummary(txs, bp ?? 0); } catch { sum = finalStatementSummary(txs, 0); }
    rows.replaceChildren(
      h('div', { class: 'row' }, h('span', { class: 'k' }, 'إجمالي التكلفة'), h('span', { class: 'num' }, money(sum.cost))),
      h('div', { class: 'row' }, h('span', { class: 'k' }, 'الإجمالي بعد إضافة النسبة'), h('span', { class: 'num big' }, money(bp == null ? sum.cost : sum.totalAfterProfit))),
      h('div', { class: 'row' }, h('span', { class: 'k' }, 'المحصَّل من العميل'), h('span', { class: 'num pos' }, money(sum.collected))),
      h('div', { class: 'row' }, h('span', { class: 'k' }, 'صافي المستحق'), h('span', { class: 'num big' }, money(bp == null ? sum.cost - sum.collected : sum.netDue))),
    );
  }
  pctIn.addEventListener('input', drawRows);
  const closeBtn = h('button', { class: 'btn pri' }, 'قفل الكشف النهائي واعتماده');
  closeBtn.addEventListener('click', () => guard(closeBtn, async () => {
    const bp = pctBp();
    if (bp == null || bp < 0 || bp > 10000) throw new Error('أدخل النسبة المئوية بين 0 و 100');
    if (!confirm('قفل الكشف النهائي واعتماده بالنسبة المدخلة؟ سيُحفظ كنسخة ثابتة.')) return;
    await repo.approveStatement(id, 'final', true, bp);
    toast('تم قفل الكشف النهائي');
    render();
  }));
  v.append(h('div', { class: 'banner' }, 'اكتب النسبة المئوية وستُضاف على الإجمالي عند قفل الكشف النهائي.'),
    field('النسبة المئوية المضافة على الإجمالي %', pctIn), rows, closeBtn);
  drawRows();
  // طباعة ومشاركة كشف العميل: الإجمالي النهائي فقط، بلا نسبة ولا أسعار مورد.
  const clientStatement = () => {
    const bp = pctBp();
    if (closed && bp == null) return buildClientStatement(p, closed.summary, { revision: closed.revision, date: closed.approvedAt.slice(0, 10) });
    if (bp == null || bp < 0 || bp > 10000) throw new Error('اكتب النسبة أولًا، أو اقفل الكشف ثم اطبعه');
    return buildClientStatement(p, finalStatementSummary(txs, bp));
  };
  const sharePdf = async (viaWhatsApp) => {
    const st = clientStatement();
    const blob = await statementPdfBlob(st);
    const file = new File([blob], `الكشف-النهائي-${p.name}.pdf`, { type: 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: st.title, text: statementText(st) });
    } else {
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: file.name }); document.body.append(a); a.click(); a.remove();
      if (viaWhatsApp) window.open('https://wa.me/?text=' + encodeURIComponent(statementText(st)), '_blank');
      toast('نزّل ملف PDF، أرفقه في واتساب يدويًا');
    }
  };
  const printBtn = h('button', { class: 'btn' }, '🖨️ طباعة الكشف النهائي');
  printBtn.addEventListener('click', () => guard(printBtn, async () => {
    const st = clientStatement();
    const blob = await statementPdfBlob(st);
    const url = URL.createObjectURL(blob);
    const w = window.open(url, '_blank');
    if (!w) { const a = h('a', { href: url, download: `الكشف-النهائي-${p.name}.pdf` }); document.body.append(a); a.click(); a.remove(); }
  }));
  const shareBtn = h('button', { class: 'btn pri' }, 'مشاركة PDF');
  shareBtn.addEventListener('click', () => guard(shareBtn, () => sharePdf(false)));
  const waBtn = h('button', { class: 'btn wa' }, 'واتساب');
  waBtn.addEventListener('click', () => guard(waBtn, () => sharePdf(true)));
  v.append(h('div', { class: 'actions' }, printBtn, shareBtn, waBtn));
  if (closed) {
    const sm = closed.summary;
    v.append(h('h2', {}, `آخر كشف نهائي مقفول (نسخة ${closed.revision})`),
      h('div', { class: 'card' },
        h('div', { class: 'row' }, h('span', { class: 'k' }, 'تاريخ القفل'), h('span', {}, new Date(closed.approvedAt).toLocaleString('ar-EG-u-nu-latn'))),
        h('div', { class: 'row' }, h('span', { class: 'k' }, 'النسبة المضافة'), h('span', { class: 'num' }, `${(sm.profit?.percentBp ?? 0) / 100}%`)),
        h('div', { class: 'row' }, h('span', { class: 'k' }, 'الإجمالي النهائي'), h('span', { class: 'num big' }, money(sm.totalAfterProfit ?? sm.clientTotal))),
        h('div', { class: 'row' }, h('span', { class: 'k' }, 'المحصَّل من العميل'), h('span', { class: 'num pos' }, money(sm.collected))),
        h('div', { class: 'row' }, h('span', { class: 'k' }, 'صافي المستحق'), h('span', { class: 'num big' }, money(sm.netDue)))));
  }
  return { title: 'الكشف النهائي — ' + p.name, view: v };
});

// ---------- بوابات البنود ----------
// كل بند له بوابة خاصة: كل حركاته وتفاصيله وإجماليه، وكل حركة قابلة للتعديل والأرشفة من بوابتها.
route(/^\/items$/, async () => {
  const [items, txs] = await Promise.all([repo.list('items'), repo.list('transactions')]);
  const v = h('div');
  const live = items.filter((i) => !i.archived).sort((a, b) => a.order - b.order);
  const grid = h('div', { class: 'grid' });
  for (const i of live) {
    const mine = txs.filter((t) => t.itemId === i.id && !t.archived && TX_TYPES[t.type]?.kind === 'cost');
    const total = mine.reduce((sum, t) => sum + t.amount, 0);
    const ICONS = [['ألوميتال','🪟'],['رخام','🪨'],['سيراميك','⬜'],['بورسلين','⬜'],['دهان','🎨'],['كهرب','💡'],['سباك','🚿'],['نجار','🚪'],['أبواب','🚪'],['جبس','🏛️'],['أسقف','🏛️'],['عزل','🛡️'],['حداد','🔩'],['تكييف','❄️'],['زجاج','🪞'],['أرضي','🟫'],['بناء','🧱'],['محارة','🧱'],['تكسير','⛏️'],['نظافة','🧹'],['تسليم','🔑']];
    const icon = (ICONS.find(([k]) => i.name.includes(k)) || [null, '🧱'])[1];
    grid.append(h('a', { class: 'tile gate' + (mine.length ? ' live' : ''), href: `#/item/${i.id}` },
      mine.length ? h('span', { class: 'badge' }, String(mine.length)) : null,
      h('span', { class: 'tic' }, icon), h('span', { class: 'gname' }, i.name),
      h('small', {}, mine.length ? money(total) : 'لا حركات بعد')));
  }
  const search = h('input', { type: 'search', placeholder: 'ابحث عن بند… ألوميتال، دهانات…', class: 'search' });
  search.addEventListener('input', () => { const q = search.value.trim();
    for (const el of grid.children) el.style.display = !q || el.textContent.includes(q) ? '' : 'none'; });
  v.append(h('div', { class: 'hint gate-hint' }, 'كل بند معمول له بوابة خاصة: دوس عليه تشوف كل حركاته وتفاصيله وتعدّلها.'), search, grid);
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
  const [txs, projects, parties] = await Promise.all([repo.list('transactions'), repo.list('projects'), repo.list('parties')]);
  const pn = Object.fromEntries(projects.map((x) => [x.id, x.name]));
  const partyName = Object.fromEntries(parties.map((x) => [x.id, x.name]));
  const mine = txs.filter((t) => t.itemId === id && !t.archived)
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
  const total = mine.filter((t) => TX_TYPES[t.type]?.kind === 'cost').reduce((sum, t) => sum + t.amount, 0);
  const v = h('div');
  v.append(h('div', { class: 'stats' },
    h('div', { class: 'stat' }, h('b', {}, String(mine.length)), h('small', {}, 'حركة')),
    h('div', { class: 'stat' }, h('b', {}, money(total)), h('small', {}, 'إجمالي البند')),
    h('div', { class: 'stat' }, h('b', {}, String(new Set(mine.map((t) => t.projectId)).size)), h('small', {}, 'مشروع'))));
  v.append(h('a', { class: 'btn pri', href: `#/tx/new?item=${id}` }, `+ حركة جديدة في ${item.name}`));
  v.append(h('h2', {}, 'كل حركات البند'));
  const list = h('div', { class: 'card' });
  if (!mine.length) list.append(h('div', { class: 'empty' }, 'لا توجد حركات في هذا البند بعد.'));
  for (const t of mine) {
    const details = (t.details || []).map((d) =>
      [d.desc, d.qty != null ? `${d.qty} م` : '', d.unitPrice != null ? `× ${money(d.unitPrice)}` : '', `= ${money(d.amount)}`].filter(Boolean).join(' '));
    const archiveBtn = h('button', { class: 'mini bad', type: 'button' }, 'أرشفة');
    archiveBtn.addEventListener('click', (e) => { e.preventDefault(); guard(archiveBtn, async () => {
      if (!confirm('أرشفة هذه الحركة؟ تخرج من الحسابات ولا تُحذف نهائيًا.')) return;
      await repo.archive('transactions', t.id); toast('تمت الأرشفة'); render();
    }); });
    list.append(h('div', { class: 'gate-row' },
      h('a', { class: 'item grow', href: `#/tx/${t.id}` },
        h('div', {}, h('div', {}, t.description || typeLabel(t.type)),
          h('div', { class: 'sub' }, [t.date, pn[t.projectId], typeLabel(t.type), partyName[t.partyId]].filter(Boolean).join(' • ')),
          details.length && h('div', { class: 'sub details-list' }, details.map((d) => h('div', {}, '• ' + d)))),
        h('div', { class: 'num' }, money(t.amount))),
      h('div', { class: 'gate-actions' },
        h('a', { class: 'mini', href: `#/tx/${t.id}` }, 'تعديل'), archiveBtn)));
  }
  v.append(list);
  const rename = h('button', { class: 'btn' }, 'تعديل اسم البند');
  rename.addEventListener('click', () => guard(rename, async () => {
    const name = (prompt('اسم البند', item.name) || '').trim();
    if (!name || name === item.name) return;
    await repo.put('items', { ...item, name }); toast('تم الحفظ'); render();
  }));
  v.append(rename);
  return { title: 'بوابة ' + item.name, view: v };
});

// ---------- الموردون والمقاولون ----------
route(/^\/parties$/, async () => {
  const [parties, txs] = await Promise.all([repo.list('parties'), repo.list('transactions')]);
  const v = h('div');
  const live = parties.filter((p) => !p.archived);
  const c = h('div', { class: 'card' });
  if (!live.length) c.append(h('div', { class: 'empty' }, 'لا يوجد موردون أو مقاولون بعد.'));
  for (const p of live) {
    const l = partyLedger(txs, p.id);
    c.append(h('a', { class: 'item', href: `#/party/${p.id}` },
      h('div', {}, h('div', {}, p.name), h('div', { class: 'sub' }, [KIND_AR[p.kind], p.phone].filter(Boolean).join(' • '))),
      h('div', { class: 'num' }, money(l.balance))));
  }
  v.append(c, h('a', { class: 'btn pri', href: '#/party-form' }, '+ مورد أو مقاول جديد'));
  return { title: 'الموردون والمقاولون', view: v };
});
route(/^\/party-form(?:\/(.+))?$/, async (m) => {
  const p = (m[1] && (await repo.get('parties', m[1]))) || { id: newId(), kind: 'supplier' };
  const name = h('input', { value: p.name || '' }), phone = h('input', { type: 'tel', value: p.phone || '' });
  const kind = select(Object.entries(KIND_AR), p.kind);
  const save = h('button', { class: 'btn pri' }, 'حفظ');
  save.addEventListener('click', () => guard(save, async () => {
    if (!name.value.trim()) throw new Error('أدخل الاسم');
    await repo.put('parties', { ...p, name: name.value.trim(), phone: phone.value.trim(), kind: kind.value });
    toast('تم الحفظ'); location.hash = `#/party/${p.id}`;
  }));
  return { title: m[1] ? 'تعديل الطرف' : 'طرف جديد', view: h('div', {}, field('الاسم', name), field('رقم الهاتف', phone), field('نوع التعامل', kind), save) };
});
route(/^\/party\/(.+)$/, async (m) => {
  const p = await repo.get('parties', m[1]);
  if (!p) return { title: 'غير موجود', view: h('div', { class: 'empty' }, 'الطرف غير موجود.') };
  const [txs, projects] = await Promise.all([repo.list('transactions'), repo.list('projects')]);
  const l = partyLedger(txs, p.id);
  const pn = Object.fromEntries(projects.map((x) => [x.id, x.name]));
  const mine = txs.filter((t) => t.partyId === p.id && !t.archived).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const v = h('div', {}, h('div', { class: 'card' },
    h('div', { class: 'sub' }, [KIND_AR[p.kind], p.phone].filter(Boolean).join(' • ')),
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'إجمالي المستحقات'), h('span', { class: 'num' }, money(l.due))),
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'إجمالي المدفوعات'), h('span', { class: 'num' }, money(l.paid))),
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'الرصيد المتبقي'), h('span', { class: 'num big' }, money(l.balance)))));
  v.append(h('a', { class: 'btn pri', href: '#/tx/new' }, '+ حركة جديدة'), h('h2', {}, 'كشف الحساب'));
  const c = h('div', { class: 'card' });
  if (!mine.length) c.append(h('div', { class: 'empty' }, 'لا توجد حركات.'));
  for (const t of mine) c.append(h('a', { class: 'item', href: `#/tx/${t.id}` },
    h('div', {}, h('div', {}, t.description || typeLabel(t.type)), h('div', { class: 'sub' }, [t.date, typeLabel(t.type), pn[t.projectId]].filter(Boolean).join(' • '))),
    h('div', { class: 'num' }, money(t.amount))));
  v.append(c, h('a', { class: 'btn', href: `#/party-form/${p.id}` }, 'تعديل البيانات'));
  return { title: p.name, view: v };
});

// ---------- الإعدادات والنسخ الاحتياطي ----------
const blobToDataUrl = (b) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(b); });
route(/^\/settings$/, async () => {
  const last = (await repo.get('meta', 'lastBackupAt'))?.value;
  const exp = h('button', { class: 'btn pri' }, 'حفظ نسخة احتياطية (ملف)');
  exp.addEventListener('click', () => guard(exp, async () => {
    const snap = await repo.exportAll();
    snap.data.attachments = await Promise.all(snap.data.attachments.map(async ({ blob, ...r }) => ({ ...r, dataUrl: blob ? await blobToDataUrl(blob) : null })));
    const url = URL.createObjectURL(new Blob([JSON.stringify(snap)], { type: 'application/json' }));
    const a = h('a', { href: url, download: `نسخة-التشطيب-${today()}.json` }); document.body.append(a); a.click(); a.remove();
    await repo.a.put('meta', { id: 'lastBackupAt', value: new Date().toISOString() });
    toast('تم إنشاء ملف النسخة. احفظه في «الملفات» أو أرسله لنفسك.');
  }));
  const fin = h('input', { type: 'file', accept: 'application/json' });
  const imp = h('button', { class: 'btn bad' }, 'استعادة من ملف نسخة احتياطية');
  imp.addEventListener('click', () => guard(imp, async () => {
    if (!fin.files[0]) throw new Error('اختر ملف النسخة أولاً');
    const snap = JSON.parse(await fin.files[0].text());
    if (!confirm('ستُستبدل البيانات الحالية بمحتوى الملف. سيتم حفظ نسخة من الوضع الحالي قبل ذلك. متابعة؟')) return;
    snap.data.attachments = await Promise.all((snap.data.attachments || []).map(async ({ dataUrl, ...r }) => ({ ...r, blob: dataUrl ? await (await fetch(dataUrl)).blob() : null })));
    await repo.restore(snap, true);
    toast('تمت الاستعادة'); location.hash = '#/';
  }));
  return {
    title: 'الإعدادات',
    view: h('div', {},
      h('div', { class: 'card' }, h('div', { class: 'row' }, h('span', { class: 'k' }, 'آخر نسخة احتياطية'), h('span', {}, last ? new Date(last).toLocaleString('ar-EG-u-nu-latn') : 'لا توجد'))),
      exp,
      h('h2', {}, 'الصوت والاهتزاز'),
      h('div', { class: 'card' },
        h('label', { class: 'check' }, (() => { const c = h('input', { type: 'checkbox' }); c.checked = prefs.sound(); c.addEventListener('change', () => { ls.set('sound', c.checked ? '1' : '0'); drawSound(); }); return c; })(), ' أصوات الخطوات'),
        h('label', { class: 'check' }, (() => { const c = h('input', { type: 'checkbox' }); c.checked = prefs.vib(); c.addEventListener('change', () => { ls.set('vib', c.checked ? '1' : '0'); feedback('tap'); }); return c; })(), ' اهتزاز عند الضغط')),
      h('h2', {}, 'الاستعادة'), fin, imp,
      h('h2', {}, 'تثبيت التطبيق على الآيفون'),
      h('div', { class: 'card sub' }, 'افتح الرابط في Safari، ثم اضغط زر المشاركة، ثم «إضافة إلى الشاشة الرئيسية».')),
  };
});

// ---------- التشغيل ----------
(async function start() {
  try {
    const adapter = await new IdbAdapter().open();
    repo = new Repo(adapter);
    await repo.init();
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
    if ('serviceWorker' in navigator) {
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
      navigator.serviceWorker.register('sw.js').then((reg) => reg.update()).catch(() => {});
    }
    await render();
  } catch (e) {
    main.replaceChildren(h('div', { class: 'banner' }, 'تعذر فتح قاعدة البيانات: ' + (e.message || e)));
  }
})();
