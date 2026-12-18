import { IdbAdapter } from '../db/idb-adapter.js';
import { Repo, newId } from '../db/repo.js';
import { TX_TYPES, PROJECT_STATUS } from '../core/schema.js';
import { projectSummary, partyLedger } from '../core/calc.js';
import { toPiasters, formatEGP } from '../core/money.js';
import { buildTransaction, visibleFields } from './txform.js';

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
const toast = (msg) => { const t = $('toast'); t.textContent = msg; t.classList.add('on'); setTimeout(() => t.classList.remove('on'), 2200); };
const money = (p) => formatEGP(p);
const today = () => new Date().toISOString().slice(0, 10);
const typeLabel = (t) => TX_TYPES[t]?.label ?? t;
const STATUS_AR = { active: 'جارٍ', paused: 'متوقف', done: 'منتهٍ', archived: 'مؤرشف' };
const KIND_AR = { supplier: 'مورد', contractor: 'مقاول', craftsman: 'صنايعي' };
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
      $('back').classList.toggle('hide', path === '/');
      const out = await fn(m, query);
      $('title').textContent = out.title;
      main.replaceChildren(out.view);
      window.scrollTo(0, 0);
      return;
    }
  }
  location.hash = '#/';
}
$('back').addEventListener('click', () => history.length > 1 ? history.back() : (location.hash = '#/'));
window.addEventListener('hashchange', render);

// ---------- الرئيسية ----------
route(/^\/$/, async () => {
  const v = h('div');
  const last = (await repo.get('meta', 'lastBackupAt'))?.value;
  const days = last ? (Date.now() - new Date(last)) / 864e5 : Infinity;
  if (days > 7) {
    v.append(h('div', { class: 'banner' }, last ? 'مضى أكثر من أسبوع على آخر نسخة احتياطية.' : 'لم تأخذ نسخة احتياطية بعد.', ' ',
      h('a', { href: '#/settings' }, 'خذ نسخة الآن')));
  }
  v.append(h('div', { class: 'grid' },
    h('a', { class: 'tile', href: '#/projects' }, 'مشروعاتي'),
    h('a', { class: 'tile pri', href: '#/tx/new' }, 'إضافة مصروف'),
    h('a', { class: 'tile', href: '#/tx/new?scan=1' }, 'تصوير فاتورة'),
    h('a', { class: 'tile', href: '#/soon' }, 'المقايسات', h('small', {}, 'المرحلة الخامسة')),
    h('a', { class: 'tile', href: '#/parties' }, 'الموردون والمقاولون'),
    h('a', { class: 'tile', href: '#/soon' }, 'التقارير', h('small', {}, 'المرحلة الخامسة')),
  ));
  v.append(h('a', { class: 'btn', href: '#/settings' }, 'الإعدادات والنسخ الاحتياطي'));
  return { title: 'الرئيسية', view: v };
});
route(/^\/soon$/, async () => ({ title: 'قريباً', view: h('div', { class: 'empty' }, 'هذا القسم يُبنى في المرحلة الخامسة.') }));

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
  const [allTx, items, parties, fees] = await Promise.all([repo.list('transactions'), repo.list('items'), repo.list('parties'), repo.list('feeSettings')]);
  const txs = allTx.filter((t) => t.projectId === id && !t.archived).sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
  const fee = fees.find((x) => x.projectId === id);
  const s = projectSummary(txs, fee);
  const itemName = Object.fromEntries(items.map((i) => [i.id, i.name]));
  const partyName = Object.fromEntries(parties.map((x) => [x.id, x.name]));
  const v = h('div');

  v.append(h('div', { class: 'card' },
    h('div', { class: 'sub' }, [p.client, p.address].filter(Boolean).join(' • ')),
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'إجمالي التكلفة'), h('span', { class: 'num big' }, money(s.cost))),
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'أتعاب الإشراف'), h('span', { class: 'num' }, money(s.fee.amount))),
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'إجمالي حساب العميل'), h('span', { class: 'num' }, money(s.clientTotal))),
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'المحصَّل من العميل'), h('span', { class: 'num pos' }, money(s.collected))),
    h('div', { class: 'row' }, h('span', { class: 'k' }, 'صافي المستحق'), h('span', { class: 'num big' }, money(s.netDue))),
    p.budget != null && h('div', { class: 'row' }, h('span', { class: 'k' }, 'الميزانية التقديرية'), h('span', { class: 'num' }, money(p.budget))),
  ));
  v.append(h('a', { class: 'btn pri', href: `#/tx/new?project=${id}` }, '+ حركة جديدة'));

  v.append(h('h2', {}, 'الحركات'));
  const list = h('div', { class: 'card' });
  if (!txs.length) list.append(h('div', { class: 'empty' }, 'لا توجد حركات.'));
  for (const t of txs) {
    list.append(h('a', { class: 'item', href: `#/tx/${t.id}` },
      h('div', {}, h('div', {}, t.description || itemName[t.itemId] || typeLabel(t.type)),
        h('div', { class: 'sub' }, [t.date, typeLabel(t.type), itemName[t.itemId], partyName[t.partyId]].filter(Boolean).join(' • '))),
      h('div', { class: 'num' }, money(t.amount))));
  }
  v.append(list);

  // أتعاب الإشراف
  const fm = select([['none', 'بدون أتعاب'], ['percent', 'نسبة مئوية'], ['fixed', 'مبلغ ثابت']], fee?.mode || 'none');
  const pc = h('input', { inputmode: 'decimal', placeholder: 'النسبة %', value: fee?.percentBp != null ? String(fee.percentBp / 100) : '' });
  const fx = h('input', { inputmode: 'decimal', placeholder: 'المبلغ (ج.م)', value: fee?.fixedAmount != null ? String(fee.fixedAmount / 100) : '' });
  const fsave = h('button', { class: 'btn' }, 'حفظ إعداد الأتعاب');
  fsave.addEventListener('click', () => guard(fsave, async () => {
    const rec = { id: `fee:${id}`, projectId: id, mode: fm.value, excludedItemIds: fee?.excludedItemIds || [] };
    if (fm.value === 'percent') {
      const pcv = Number(String(pc.value).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace('٫', '.'));
      if (!(pcv >= 0 && pcv <= 100) || !pc.value) throw new Error('أدخل نسبة صحيحة بين 0 و 100');
      rec.percentBp = Math.round(pcv * 100);
    }
    if (fm.value === 'fixed') { rec.fixedAmount = toPiasters(fx.value || ''); }
    await repo.put('feeSettings', rec);
    toast('تم حفظ إعداد الأتعاب');
    render();
  }));
  v.append(h('h2', {}, 'أتعاب الإشراف والإدارة الفنية للمكتب'),
    h('div', { class: 'card' }, fm, pc, fx, fsave));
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
    ? { ...existing, desc: existing.description, unitPrice: existing.unitPrice != null ? String(existing.unitPrice / 100) : '', amount: String(existing.amount / 100), pay: existing.paymentStatus, method: existing.paymentMethod, qty: existing.qty != null ? String(existing.qty) : '' }
    : { id: newId(), projectId: q.get('project') || ls.get('lastProject') || live[0].id, date: today(), type: ls.get('lastType') || 'petty', pay: 'paid', method: 'cash' };
  let file = null;
  const view = h('div');

  function draw() {
    const f = visibleFields(st.type);
    const body = h('div');
    const bind = (el, key) => { el.addEventListener('input', () => { st[key] = el.value; if (key === 'qty' || key === 'unitPrice') refreshTotal(); }); return el; };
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
    if (f.includes('desc')) body.append(field('البيان', bind(h('input', { value: st.desc || '' }), 'desc')));
    let totalEl;
    if (f.includes('qty')) {
      body.append(h('div', { class: 'grid' }, field('الكمية', bind(h('input', { inputmode: 'decimal', value: st.qty || '' }), 'qty')),
        field('سعر الوحدة', bind(h('input', { inputmode: 'decimal', value: st.unitPrice || '' }), 'unitPrice'))));
      totalEl = h('div', { class: 'row' }, h('span', { class: 'k' }, 'الإجمالي'), h('span', { class: 'num big' }, ''));
      body.append(totalEl);
    }
    if (f.includes('amount')) body.append(field('المبلغ (ج.م)', bind(h('input', { inputmode: 'decimal', value: st.amount || '' }), 'amount')));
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
    const fin = h('input', { type: 'file', accept: 'image/*,application/pdf', capture: 'environment' });
    fin.addEventListener('change', () => { file = fin.files[0] || null; });
    body.append(field(existing?.attachmentId ? 'استبدال صورة الفاتورة أو PDF' : 'صورة الفاتورة أو PDF (اختياري)', fin));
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
      const qty = Number(String(st.qty || '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
      let u = 0; try { u = toPiasters(st.unitPrice || ''); } catch {}
      totalEl.lastChild.textContent = money(qty > 0 && u > 0 ? Math.round(qty * u) : 0);
    }
  }
  draw();
  return { title: existing ? 'تعديل حركة' : 'حركة جديدة', view };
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
      h('div', { class: 'card' }, h('div', { class: 'row' }, h('span', { class: 'k' }, 'آخر نسخة احتياطية'), h('span', {}, last ? new Date(last).toLocaleString('ar-EG') : 'لا توجد'))),
      exp, h('h2', {}, 'الاستعادة'), fin, imp,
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
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
    await render();
  } catch (e) {
    main.replaceChildren(h('div', { class: 'banner' }, 'تعذر فتح قاعدة البيانات: ' + (e.message || e)));
  }
})();
