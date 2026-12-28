import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Repo } from '../src/db/repo.js';
import { MemoryAdapter } from '../src/db/memory-adapter.js';

const mk = async () => {
  const backups = [];
  const repo = new Repo(new MemoryAdapter(), { onBackup: (b) => backups.push(b) });
  await repo.init();
  return { repo, backups };
};
const tx = (projectId, o = {}) => ({ projectId, type: 'petty', amount: 1000, date: '2026-12-29', ...o });

test('حذف حركة أرشفة آمنة مع تراجع واسترجاع', async () => {
  const { repo } = await mk();
  await repo.put('projects', { id: 'p1', name: 'غير مكتمل', status: 'active' });
  await repo.put('transactions', tx('p1', { id: 't1' }));
  await repo.archive('transactions', 't1');
  assert.equal((await repo.get('transactions', 't1')).archived, true);
  await repo.unarchive('transactions', 't1');
  assert.equal((await repo.get('transactions', 't1')).archived, false);
});

test('مشروع فارغ وغير مكتمل يُحذفان بعد نسخة أمان ومع تراجع كامل', async () => {
  const { repo, backups } = await mk();
  await repo.put('projects', { id: 'empty', name: 'فارغ', status: 'active' });
  const emptyBundle = await repo.deleteProject('empty', true);
  assert.equal(await repo.get('projects', 'empty'), undefined);
  await repo.restoreDeletedProject(emptyBundle);
  assert.equal((await repo.get('projects', 'empty')).name, 'فارغ');

  await repo.put('projects', { id: 'draft', name: 'غير مكتمل', status: 'paused' });
  await repo.put('transactions', tx('draft', { id: 't-draft' }));
  await repo.put('attachments', { id: 'a-draft', projectId: 'draft', transactionId: 't-draft', name: 'فاتورة.png' });
  let safetySeen = false;
  const bundle = await repo.deleteProject('draft', true, { onSafety: async () => { safetySeen = true; } });
  assert.equal(safetySeen, true);
  assert.equal(await repo.get('projects', 'draft'), undefined);
  assert.equal(await repo.get('transactions', 't-draft'), undefined);
  assert.equal(await repo.get('attachments', 'a-draft'), undefined);
  await repo.restoreDeletedProject(bundle);
  assert.equal((await repo.get('projects', 'draft')).status, 'paused');
  assert.ok(await repo.get('transactions', 't-draft'));
  assert.ok(await repo.get('attachments', 'a-draft'));
  assert.ok(backups.length >= 1);
});

test('مشروع مكتمل أو له كشف مقفول لا يُحذف، أرشفة واسترجاع فقط', async () => {
  const { repo } = await mk();
  await repo.put('projects', { id: 'done', name: 'مكتمل', status: 'done' });
  await assert.rejects(() => repo.deleteProject('done', true), /مكتمل.*أرشفه/);
  await repo.archiveProject('done', true);
  assert.equal((await repo.get('projects', 'done')).archived, true);
  await repo.restoreProject('done');
  assert.equal((await repo.get('projects', 'done')).status, 'done');

  await repo.put('projects', { id: 'locked', name: 'مقفول', status: 'active' });
  await repo.put('transactions', tx('locked', { id: 't-locked', amount: 5000 }));
  await repo.approveStatement('locked', 'final', true, 0, 0);
  assert.deepEqual(await repo.transactionLockedRevisions('t-locked'), [1]);
  await assert.rejects(() => repo.deleteProject('locked', true), /كشف مقفول.*أرشفه/);
  await repo.archiveProject('locked', true);
  assert.equal((await repo.get('projects', 'locked')).archived, true);
  assert.equal((await repo.list('statements')).length, 1);
});

test('الواجهة: حذف واضح وتراجع ومؤرشفة وتأكيدان وتحذير مقفول', () => {
  const app = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  assert.match(app, /🗑 حذف الحركة/);
  assert.match(app, /showUndo\('تم حذف الحركة من الحسابات'/);
  assert.match(app, /route\(\/\^\\\/archived\$\//);
  assert.match(app, /حذف فارغ/);
  assert.match(app, /حذف غير مكتمل/);
  assert.match(app, /تأكيد أخير: حذف المشروع/);
  assert.match(app, /نسخة-أمان-قبل-حذف-مشروع/);
  assert.match(app, /الحذف ممنوع: المشروع له كشف مقفول/);
  assert.match(app, /الحذف ممنوع: المشروع مكتمل/);
  assert.match(app, /الكشف المقفول ثابت ولن يتغير/);
  assert.match(app, /APP_VERSION = '43'/);
});
