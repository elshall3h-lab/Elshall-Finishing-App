// محوّل في الذاكرة: للاختبارات فقط.
export class MemoryAdapter {
  constructor() { this.m = new Map(); }
  _s(name) { if (!this.m.has(name)) this.m.set(name, new Map()); return this.m.get(name); }
  async get(store, id) { const v = this._s(store).get(id); return v ? structuredClone(v) : undefined; }
  async put(store, rec) { this._s(store).set(rec.id, structuredClone(rec)); }
  async list(store) { return [...this._s(store).values()].map((v) => structuredClone(v)); }
  async delete(store, id) { this._s(store).delete(id); }
  async clear(store) { this._s(store).clear(); }
  // نفس عقد محوّل IndexedDB: تجهيز النسخة الجديدة كاملة على جنب
  // ثم تبديلها دفعة واحدة؛ أي فشل أثناء التجهيز يترك القديمة سليمة.
  async replaceAll(data) {
    const next = new Map();
    for (const [store, rows] of Object.entries(data)) {
      const m = new Map();
      for (const rec of rows || []) m.set(rec.id, structuredClone(rec));
      next.set(store, m);
    }
    this.m = next;
  }
}
