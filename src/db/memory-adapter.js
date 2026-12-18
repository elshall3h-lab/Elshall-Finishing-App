// محوّل في الذاكرة: للاختبارات فقط.
export class MemoryAdapter {
  constructor() { this.m = new Map(); }
  _s(name) { if (!this.m.has(name)) this.m.set(name, new Map()); return this.m.get(name); }
  async get(store, id) { const v = this._s(store).get(id); return v ? structuredClone(v) : undefined; }
  async put(store, rec) { this._s(store).set(rec.id, structuredClone(rec)); }
  async list(store) { return [...this._s(store).values()].map((v) => structuredClone(v)); }
  async delete(store, id) { this._s(store).delete(id); }
  async clear(store) { this._s(store).clear(); }
}
