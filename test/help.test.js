import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HELP_SECTIONS, helpSectionForPath } from '../src/ui/help.js';

test('المساعدة تفتح على قسم الشاشة الحالية', () => {
  assert.equal(helpSectionForPath('/'), 'home');
  assert.equal(helpSectionForPath('/statement-preview/abc'), 'preview');
  assert.equal(helpSectionForPath('/final/abc'), 'final');
  assert.equal(helpSectionForPath('/statements'), 'final');
  assert.equal(helpSectionForPath('/reports'), 'reports');
  assert.equal(helpSectionForPath('/tx/new'), 'movement');
  assert.equal(helpSectionForPath('/items'), 'items');
  assert.equal(helpSectionForPath('/item/abc'), 'items');
  assert.equal(helpSectionForPath('/office-parties'), 'office');
  assert.equal(helpSectionForPath('/parties'), 'parties');
  assert.equal(helpSectionForPath('/settings'), 'settings');
  assert.equal(helpSectionForPath('/project/abc'), 'projects');
});

test('كل قسم مساعدة له عنوان ونقاط، والمعرّفات فريدة', () => {
  const ids = HELP_SECTIONS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const s of HELP_SECTIONS) {
    assert.ok(s.title && s.points.length >= 2, s.id);
  }
});

test('الشاشات بلا مستطيلات تعليمات وزر المساعدة في الترويسة', () => {
  const app = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(index, /id="help"/);
  assert.doesNotMatch(app, /preview-note|gate-hint/);
  assert.doesNotMatch(app, /التقارير دي داخلية: اختصار|كل بند معمول له بوابة خاصة: دوس|اكتب نسبة إشراف المكتب وستُضاف/);
});
