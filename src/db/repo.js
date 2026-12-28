// طبقة التخزين فوق محوّل (IndexedDB على الهاتف، أو ذاكرة في الاختبارات).
// قواعد الحماية: لا حذف نهائي، سجل لكل تعديل، نسخة احتياطية قبل العمليات الحساسة،
// ومنع تكرار الحركات بالمعرّف، والكشوف المعتمدة غير قابلة للتعديل.

import { STORES, TX_TYPES, DEFAULT_ITEMS } from '../core/schema.js';
import { buildStatementSnapshot } from '../core/calc.js';
import { validateSnapshot } from '../core/snapshot.js';

export const newId = () =>
  globalThis.crypto?.randomUUID?.() ??
  'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);

export class Repo {
  constructor(adapter, { now = () => new Date().toISOString(), onBackup = () => {} } = {}) {
    this.a = adapter;
    this.now = now;
    this.onBackup = onBackup;
  }

  async init() {
    const seeded = await this.a.get('meta', 'itemsSeeded');
    if (!seeded) {
      for (const [i, name] of DEFAULT_ITEMS.entries()) {
        await this.put('items', { id: 'item-' + (i + 1), name, order: i, archived: false });
      }
      await this.a.put('meta', { id: 'itemsSeeded', value: true });
    }
  }

  async _audit(storeName, recordId, action, before, after) {
    await this.a.put('auditLog', {
      id: newId(), storeName, recordId, action, before, after, at: this.now(),
    });
  }

  validate(storeName, rec) {
    if (storeName === 'officeParties' && !String(rec.name || '').trim()) {
      throw new Error('أدخل اسم الطرف');
    }
    if (storeName === 'officeEntries') {
      if (!rec.officePartyId) throw new Error('كل قيد في Elshall Office يجب أن يرتبط بطرف المكتب');
      if (!['due', 'payment'].includes(rec.kind)) throw new Error('نوع قيد Elshall Office غير معروف');
      if (!Number.isInteger(rec.amount) || rec.amount <= 0) throw new Error('مبلغ القيد يجب أن يكون بالقروش وأكبر من صفر');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rec.date || '')) throw new Error('تاريخ القيد غير صحيح');
    }
    if (storeName === 'officeWorkItems') {
      if (!rec.officePartyId) throw new Error('كل تفصيلة شغل يجب أن ترتبط بطرف المكتب');
      if (!String(rec.name || '').trim()) throw new Error('أدخل اسم الشيء');
      if (!Number.isFinite(rec.qty) || rec.qty <= 0) throw new Error('العدد يجب أن يكون أكبر من صفر');
      if (!Number.isInteger(rec.unitPrice) || rec.unitPrice < 0) throw new Error('السعر يجب أن يكون بالقروش');
      if (!Number.isInteger(rec.total) || rec.total !== Math.round(rec.qty * rec.unitPrice)) {
        throw new Error('إجمالي التفصيلة لا يطابق العدد × السعر');
      }
      if (rec.date && !/^\d{4}-\d{2}-\d{2}$/.test(rec.date)) throw new Error('تاريخ التفصيلة غير صحيح');
    }
    if (storeName === 'transactions') {
      if (!TX_TYPES[rec.type]) throw new Error('نوع الحركة غير معروف');
      if (!rec.projectId) throw new Error('كل حركة يجب أن ترتبط بمشروع');
      if (!Number.isInteger(rec.amount)) throw new Error('المبلغ يجب أن يكون بالقروش (عدد صحيح)');
      if (rec.discount != null && (!Number.isInteger(rec.discount) || rec.discount < 0)) {
        throw new Error('الخصم يجب أن يكون مبلغًا صحيحًا بالقروش');
      }
      if (rec.grossAmount != null && (!Number.isInteger(rec.grossAmount) || rec.grossAmount < 0)) {
        throw new Error('إجمالي البند قبل الخصم غير صحيح');
      }
      if (rec.grossAmount != null && rec.grossAmount - (rec.discount || 0) !== rec.amount) {
        throw new Error('الصافي لا يطابق الإجمالي ناقص الخصم');
      }
      if (TX_TYPES[rec.type].kind === 'cost' && rec.paymentStatus && !['paid', 'credit'].includes(rec.paymentStatus)) {
        throw new Error('حالة الدفع غير صحيحة');
      }
    }
  }

  // إنشاء أو تحديث. إعادة إرسال نفس الحركة (نفس المعرّف) لا تُكرّرها.
  async put(storeName, rec) {
    if (!STORES[storeName] || storeName === 'auditLog') throw new Error('مخزن غير صالح');
    if (storeName === 'statements') throw new Error('الكشوف المعتمدة لا تُعدَّل. استخدم إصدار نسخة جديدة');
    this.validate(storeName, rec);
    const id = rec.id || newId();
    const before = await this.a.get(storeName, id);
    const t = this.now();
    const after = { archived: false, ...rec, id, createdAt: before?.createdAt ?? t, updatedAt: t };
    if (before && JSON.stringify({ ...before, updatedAt: 0 }) === JSON.stringify({ ...after, updatedAt: 0 })) {
      return before; // لا تغيير: لا سجل ولا تكرار
    }
    await this.a.put(storeName, after);
    await this._audit(storeName, id, before ? 'update' : 'create', before ?? null, after);
    return after;
  }

  // حذف الحركة من الواجهة أرشفة آمنة: تخرج من الحسابات وتبقى قابلة
  // للتراجع والاسترجاع، فلا تضيع بيانات ولا مرفقات بخطأ لمس.
  async archive(storeName, id) {
    const before = await this.a.get(storeName, id);
    if (!before) throw new Error('السجل غير موجود');
    return this.put(storeName, { ...before, archived: true, archivedAt: this.now() });
  }

  async unarchive(storeName, id) {
    const before = await this.a.get(storeName, id);
    if (!before) throw new Error('السجل غير موجود');
    const { archivedAt, ...rest } = before;
    return this.put(storeName, { ...rest, archived: false });
  }

  // أرقام الكشوف المقفولة التي دخلتها الحركة فعلًا في لقطاتها.
  async transactionLockedRevisions(id) {
    const tx = await this.a.get('transactions', id);
    if (!tx) return [];
    const statements = await this.a.list('statements');
    return statements
      .filter((s) => s.projectId === tx.projectId && s.kind === 'final'
        && (s.lines || []).some((line) => line.id === id))
      .map((s) => s.revision)
      .sort((a, b) => a - b);
  }

  async archiveProject(id, confirmed) {
    if (!confirmed) throw new Error('يلزم تأكيد المستخدم قبل أرشفة المشروع');
    const project = await this.a.get('projects', id);
    if (!project) throw new Error('المشروع غير موجود');
    return this.put('projects', {
      ...project,
      archived: true,
      archivedAt: this.now(),
      statusBeforeArchive: project.status === 'archived' ? 'active' : (project.status || 'active'),
      status: 'archived',
    });
  }

  async restoreProject(id) {
    const project = await this.a.get('projects', id);
    if (!project) throw new Error('المشروع غير موجود');
    const { archivedAt, statusBeforeArchive, ...rest } = project;
    return this.put('projects', {
      ...rest,
      archived: false,
      status: statusBeforeArchive && statusBeforeArchive !== 'archived' ? statusBeforeArchive : 'active',
    });
  }

  // حذف نهائي للمشروع الفارغ أو غير المكتمل فقط (قرار محمد 29 ديسمبر):
  // لا كشف مقفول وحالته ليست «منتهٍ». المكتمل أو المقفول أرشفة فقط.
  // نسخة الأمان تُنتظر قبل الحذف، وحزمة التراجع تحمل المشروع وروابطه.
  async projectDeleteState(id) {
    const project = await this.a.get('projects', id);
    if (!project) return null;
    const [txs, atts, statements, estimates, fees] = await Promise.all([
      this.a.list('transactions'), this.a.list('attachments'), this.a.list('statements'),
      this.a.list('estimates'), this.a.list('feeSettings'),
    ]);
    const linked = {
      transactions: txs.filter((t) => t.projectId === id),
      attachments: atts.filter((a) => a.projectId === id),
      statements: statements.filter((s) => s.projectId === id),
      estimates: estimates.filter((e) => e.projectId === id),
      feeSettings: fees.filter((f) => f.projectId === id),
    };
    const locked = linked.statements.some((s) => s.kind === 'final');
    const complete = project.status === 'done' || project.statusBeforeArchive === 'done';
    const empty = !linked.transactions.length && !linked.attachments.length
      && !linked.statements.length && !linked.estimates.length && !linked.feeSettings.length;
    return { project, linked, locked, complete, empty, canDelete: !locked && !complete };
  }

  async deleteProject(id, confirmed, { onSafety = null } = {}) {
    if (!confirmed) throw new Error('يلزم تأكيد المستخدم قبل حذف المشروع');
    const state = await this.projectDeleteState(id);
    if (!state) throw new Error('المشروع غير موجود');
    if (state.locked) throw new Error('لا يمكن حذف مشروع له كشف مقفول نهائيًا. أرشفه فقط وبياناته محفوظة.');
    if (state.complete) throw new Error('لا يمكن حذف مشروع مكتمل نهائيًا. أرشفه فقط وبياناته محفوظة.');
    const safety = await this.exportAll();
    if (onSafety) await onSafety(safety);
    else await this.backup('before-delete-project');
    const bundle = {
      project: state.project,
      transactions: state.linked.transactions,
      attachments: state.linked.attachments,
      estimates: state.linked.estimates,
      feeSettings: state.linked.feeSettings,
    };
    for (const [store, rows] of Object.entries(bundle)) {
      if (store === 'project') continue;
      for (const row of rows) await this.a.delete(store, row.id);
    }
    await this.a.delete('projects', id);
    await this._audit('projects', id, state.empty ? 'delete-empty' : 'delete-incomplete', state.project, null);
    return bundle;
  }

  // تراجع فوري عن حذف مشروع غير مكتمل: يعيد المشروع وحركاته ومرفقاته
  // وتقديراته وإعدادات أتعابه كما كانت، بلا كشوف مقفولة أصلًا في الحزمة.
  async restoreDeletedProject(bundle) {
    if (!bundle?.project?.id) throw new Error('حزمة التراجع غير صالحة');
    if (await this.a.get('projects', bundle.project.id)) return bundle.project;
    await this.a.put('projects', bundle.project);
    for (const store of ['transactions', 'attachments', 'estimates', 'feeSettings']) {
      for (const row of bundle[store] || []) await this.a.put(store, row);
    }
    await this._audit('projects', bundle.project.id, 'undo-delete', null, bundle.project);
    return bundle.project;
  }

  // حذف بوابة/بند فاضي فقط (اسم اتكتب غلط مثلًا). أي حركة مرتبطة،
  // حتى المؤرشفة أو اللي فيها تفاصيل، تمنع الحذف نهائيًا.
  async deleteEmptyItem(id, confirmed) {
    if (!confirmed) throw new Error('يلزم تأكيد المستخدم قبل حذف البوابة');
    const item = await this.a.get('items', id);
    if (!item) throw new Error('البوابة غير موجودة');
    const linked = (await this.a.list('transactions')).filter((t) => t.itemId === id);
    if (linked.length) {
      const withDetails = linked.filter((t) => (t.details || []).length).length;
      throw new Error(`لا يمكن حذف بوابة «${item.name}» لأن فيها ${linked.length} حركة` +
        (withDetails ? ` منها ${withDetails} بتفاصيل` : '') +
        '. عدّل اسمها أو انقل حركاتها لبوابة تانية الأول.');
    }
    await this.backup('before-delete-empty-item');
    await this.a.delete('items', id);
    await this._audit('items', id, 'delete-empty', item, null);
    return item;
  }

  async reclassifyTransaction(txId, newItemId, confirmed) {
    if (!confirmed) throw new Error('يلزم تأكيد المستخدم قبل الترحيل');
    const tx = await this.a.get('transactions', txId);
    if (!tx) throw new Error('الحركة غير موجودة');
    if (TX_TYPES[tx.type].kind !== 'cost') throw new Error('الترحيل للتكاليف فقط');
    await this.backup('before-reclassify');
    return this.put('transactions', { ...tx, itemId: newItemId });
  }

  async backup(reason) {
    const snap = await this.exportAll();
    snap.reason = reason;
    this.onBackup(snap);
    return snap;
  }

  async exportAll() {
    const data = {};
    for (const s of Object.keys(STORES)) data[s] = await this.a.list(s);
    // نسخة أمان ما قبل الاستعادة محلية فقط: لا تدخل النسخ الاحتياطية
    // حتى لا تتضخم النسخ بنسخة داخل نسخة كل مرة.
    data.meta = data.meta.filter((r) => r.id !== 'preRestoreSafety');
    return { app: 'finishing-app', version: 1, exportedAt: this.now(), data };
  }

  // الاستعادة الآمنة بترتيب لا يقبل المساومة:
  // 1) تحقق كامل من بنية الملف قبل لمس أي بيان.
  // 2) نسخة أمان فعلية من الحالي عبر onSafety (تنزيل ملف و/أو رفع Drive)
  //    ويُنتظر نجاحها؛ فشلها يوقف الاستعادة والبيانات كما هي.
  // 3) استبدال ذرّي بمعاملة واحدة (replaceAll) ومعه نسخة الأمان محفوظة
  //    في meta داخل نفس المعاملة إن مرّرها المستدعي، فلا نصف ممسوح أبدًا.
  async restore(snapshot, confirmed, { onSafety = null, safetySnapshot = null } = {}) {
    if (!confirmed) throw new Error('يلزم تأكيد المستخدم قبل الاستعادة');
    validateSnapshot(snapshot);
    if (safetySnapshot) validateSnapshot(safetySnapshot);
    const safety = safetySnapshot || await this.exportAll();
    if (onSafety) await onSafety(safety);
    else if (this.onBackup) await this.onBackup({ ...safety, reason: 'before-restore' });
    const data = {};
    for (const s of Object.keys(STORES)) data[s] = snapshot.data[s] || [];
    if (safetySnapshot) {
      // أحدث نسخة أمان تحل محل أي واحدة قديمة داخل الملف المستعاد نفسه.
      data.meta = [
        ...data.meta.filter((r) => r.id !== 'preRestoreSafety'),
        { id: 'preRestoreSafety', value: { at: this.now(), snapshot: safetySnapshot } },
      ];
    }
    if (typeof this.a.replaceAll !== 'function') {
      throw new Error('محرك التخزين لا يدعم الاستعادة الذرّية؛ لم تتغير البيانات');
    }
    await this.a.replaceAll(data);
  }

  // اعتماد كشف: يثبّت لقطة بالأرقام، والنسخة الجديدة تأخذ رقم تعديل أعلى.
  async approveStatement(projectId, kind, confirmed, profitPercentBp, settlementDiscount = 0) {
    if (!confirmed) throw new Error('يلزم تأكيد المستخدم قبل الاعتماد');
    const project = await this.a.get('projects', projectId);
    if (!project) throw new Error('المشروع غير موجود');
    const [all, items] = await Promise.all([this.a.list('transactions'), this.a.list('items')]);
    const txs = all.filter((t) => t.projectId === projectId);
    const fee = (await this.a.list('feeSettings')).find((f) => f.projectId === projectId);
    const prev = (await this.a.list('statements')).filter((s) => s.projectId === projectId && s.kind === kind);
    const revision = prev.reduce((m, s) => Math.max(m, s.revision), 0) + 1;
    await this.backup('before-approve');
    const snap = buildStatementSnapshot({ project, transactions: txs, items, feeSetting: fee, kind, revision, now: this.now(), profitPercentBp, settlementDiscount });
    const rec = { id: `${projectId}:${kind}:${revision}`, ...snap };
    await this.a.put('statements', rec);
    await this._audit('statements', rec.id, 'approve', null, { revision, summary: snap.summary });
    return rec;
  }

  list(storeName) { return this.a.list(storeName); }
  get(storeName, id) { return this.a.get(storeName, id); }
}
