import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { collectStatementDocuments } from '../src/ui/statement.js';

const app = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

test('v41: keyboard inset stable — no offsetTop, no scroll listener, no kb scroll margin', () => {
  assert.ok(!app.includes('window.innerHeight - vv.height - vv.offsetTop'));
  assert.ok(!app.includes("addEventListener('scroll', syncKeyboardInset)"));
  assert.ok(!app.includes("scrollIntoView({ block: 'center'"));
  assert.ok(!css.includes('scroll-padding-block-end:calc(124px + var(--kb))'));
  assert.ok(!css.includes('scroll-margin-block-end:calc(124px + var(--kb))'));
});

test('v41: project form important first, notes last, small sticky save', () => {
  const form = app.slice(app.indexOf("class: 'project-form'"), app.indexOf("route(/^\\/project\\/(.+)$/"));
  assert.ok(form.indexOf('اسم المشروع') < form.indexOf('ملاحظات'));
  assert.ok(form.includes("class: 'pair'"));
  assert.ok(form.includes('save-actions'));
});

test('v41: document selection in statement, item and party gates; office excluded', () => {
  assert.ok((app.match(/docPicker\(/g) || []).length >= 5);
  const txs = [{ id: 't1', type: 'material', date: '2026-12-27', attachmentIds: ['a1', 'a2', 'a3'] }];
  const atts = [
    { id: 'a1', name: 'فاتورة.jpg', mime: 'image/jpeg' },
    { id: 'a2', name: 'office.jpg', mime: 'image/jpeg', internalOffice: true },
    { id: 'a3', name: 'party.jpg', mime: 'image/jpeg', partyInvoice: true },
  ];
  assert.deepEqual(collectStatementDocuments(txs, atts, []).map((d) => d.id), ['a1']);
});
