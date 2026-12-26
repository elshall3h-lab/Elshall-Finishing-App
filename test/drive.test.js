import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as D from '../src/drive.js';

test('مجلد Drive باسم التطبيق الدقيق ومسار معروف مكتوب', () => {
  assert.equal(D.FOLDER_NAME, 'مشروعات التشطيب - نسخ احتياطية');
  assert.equal(D.PATH_TEXT,
    'Google Drive / مشروعات التشطيب - نسخ احتياطية / elshall-finishing-backup-YYYY-MM-DD-HHmm.json');
  assert.equal(D.SCOPE, 'https://www.googleapis.com/auth/drive.file');
  assert.ok(D.INDEX_TEXT.includes(D.PATH_TEXT));
  assert.ok(D.validClientId(D.DEFAULT_CLIENT_ID));
});

test('أسماء نسخ مؤرخة ونسخة أمان قبل الاستعادة', () => {
  const d = new Date(2026, 11, 19, 23, 45);
  assert.equal(D.fileName('backup', d), 'elshall-finishing-backup-2026-12-19-2345.json');
  assert.equal(D.fileName('safety', d), 'elshall-finishing-safety-before-restore-2026-12-19-2345.json');
  assert.equal(D.dayKey(d), '2026-12-19');
});

test('معاينة الاستعادة تعدّ المحتوى وترفض ملفًا غريبًا', () => {
  const snap = { app: 'finishing-app', version: 1, exportedAt: '2026-12-19T21:00:00.000Z', data: {
    projects: [{ id: 'p1', name: 'مشروع' }],
    transactions: [
      { id: 't1', projectId: 'p1', type: 'petty', amount: 100 },
      { id: 't2', projectId: 'p1', type: 'petty', amount: 200 }],
    parties: [{ id: 'x1', name: 'طرف' }], items: [],
    statements: [{ id: 'p1:final:1', projectId: 'p1', kind: 'final', revision: 1, summary: {} }],
    attachments: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }],
    officeParties: [{ id: 'o1', name: 'طرف مكتب' }],
    officeEntries: [
      { id: 'e1', officePartyId: 'o1', kind: 'due', amount: 100, date: '2026-12-01' },
      { id: 'e2', officePartyId: 'o1', kind: 'payment', amount: 50, date: '2026-12-02' }] } };
  assert.deepEqual(D.previewSnapshot(snap), {
    exportedAt: '2026-12-19T21:00:00.000Z', projects: 1, transactions: 2,
    parties: 1, items: 0, statements: 1, attachments: 3, officeParties: 1, officeEntries: 2, officeWorkItems: 0 });
  assert.throws(() => D.previewSnapshot({ app: 'yawmiyat-elshall', data: {} }),
    /مش نسخة صالحة/);
  assert.throws(() => D.previewSnapshot(null), /مش نسخة صالحة/);
});

test('عميل Drive بمحاكاة: مجلد وفهرس ورفع وقائمة وتنزيل', async () => {
  const calls = [];
  const payload = JSON.stringify({ app: 'finishing-app', version: 1,
    data: { projects: [{ id: 'p1', name: 'مشروع' }], transactions: [] } });
  const fetchMock = async (url, opts = {}) => {
    calls.push({ url, opts });
    const json = (body) => ({ ok: true, status: 200, json: async () => body,
      text: async () => payload, clone() { return this; }, headers: { get: () => null } });
    if (url.includes('uploadType=multipart')) return json({ id: 'file1', name: 'elshall-finishing-backup-2026-12-19-2345.json' });
    if (url.includes('alt=media')) return json({});
    if (decodeURIComponent(url).includes("name contains 'elshall-finishing-'")) return json({ files: [
      { id: 'file1', name: 'elshall-finishing-backup-2026-12-19-2345.json', createdTime: '2026-12-19T21:45:00Z' },
      { id: 'x', name: 'other.json' }] });
    if (opts.method === 'POST') return json({ id: 'folder1', name: D.FOLDER_NAME });
    return json({ files: [] });
  };
  const client = D.createClient({ fetch: fetchMock, getToken: async () => 'token-test' });
  const folder = await client.createFolder(true);
  assert.equal(folder.id, 'folder1');
  assert.equal(JSON.parse(calls.at(-1).opts.body).name, D.FOLDER_NAME);
  await client.ensureIndex(folder.id, true);
  assert.ok(calls.some((c) => String(c.opts.body || '').includes(D.INDEX_NAME)));
  const up = await client.uploadText(folder.id,
    D.fileName('backup', new Date(2026, 11, 19, 23, 45)), payload, 'application/json', '', true);
  assert.equal(up.id, 'file1');
  const files = await client.listBackups(folder.id, true);
  assert.equal(files.length, 1);
  assert.equal(files[0].id, 'file1');
  const restored = JSON.parse(await client.downloadText('file1', true));
  assert.equal(restored.app, 'finishing-app');
  assert.equal(D.previewSnapshot(restored).projects, 1);
});

test('مجدول النسخ يدمج التغييرات المتلاحقة في نسخة واحدة', async () => {
  let runs = 0;
  const timers = [];
  const scheduler = D.createScheduler(async () => { runs++; }, 15000,
    (fn) => { timers.push(fn); return timers.length; }, () => {});
  scheduler.schedule(); scheduler.schedule(); scheduler.schedule();
  await timers.at(-1)();
  assert.equal(runs, 1);
});

test('بصمة النسخة ثابتة لنفس البيانات', async () => {
  const a = await D.hashText('{"projects":[]}');
  const b = await D.hashText('{"projects":[]}');
  assert.equal(a, b);
  assert.ok(a.startsWith('sha256-'));
});

test('مرآة safe-area في :root ولا استخدام مباشر لـ env خارجها', () => {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  for (const v of ['--sat:env(safe-area-inset-top,0px)', '--sab:env(safe-area-inset-bottom,0px)',
    '--sal:env(safe-area-inset-left,0px)', '--sar:env(safe-area-inset-right,0px)']) {
    assert.ok(css.includes(v), v);
  }
  const outsideRoot = css.replace(/--sa[tblr]:env\(safe-area-inset-[a-z]+,0px\);/g, '');
  assert.ok(!outsideRoot.includes('env(safe-area'), 'لا env(safe-area) مباشر خارج المرآة');
  for (const v of ['var(--sat)', 'var(--sab)', 'var(--sal)', 'var(--sar)']) {
    assert.ok(css.includes(v), v);
  }
});
