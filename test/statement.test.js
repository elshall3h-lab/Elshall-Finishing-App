import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildClientStatement, statementText } from '../src/ui/statement.js';
import { finalStatementSummary } from '../src/core/calc.js';

test('كشف العميل: الإجمالي النهائي فقط بلا نسبة ولا أسعار مورد', () => {
  const txs = [
    { type: 'supply_install', amount: 10000000, partyId: 'sup1' },
    { type: 'client_collection', amount: 4000000 },
  ];
  const sum = finalStatementSummary(txs, 1000); // 10%
  const st = buildClientStatement({ name: 'شقة', client: 'عميل', address: 'رأس البر' }, sum, { date: '2026-12-18' });
  assert.deepEqual(st.rows.map((r) => r[1]), [11000000, 4000000, 7000000]);
  const text = statementText(st);
  assert.ok(!text.includes('%') && !text.includes('10') || text.includes('2026'));
  assert.ok(!/مورد|نسبة|ربح|تكلفة/.test(text));
});

test('بروفـة الكشف قبل القفل: عنوان بروفة وبلا نسبة أو أسعار مورد', async () => {
  const { PARTY_KINDS } = await import('../src/core/schema.js');
  assert.deepEqual(PARTY_KINDS, ['supplier', 'craftsman', 'contractor', 'other']);
  const txs = [{ type: 'supply_install', amount: 42477000, partyId: 'sup1' }];
  const st = buildClientStatement({ name: 'شقة القبطان', client: 'القبطان' },
    finalStatementSummary(txs, 0), { date: '2026-12-18', draft: true });
  assert.equal(st.title, 'الكشف النهائي — بروفة');
  assert.deepEqual(st.rows.map((r) => r[1]), [42477000, 0, 42477000]);
  assert.ok(!/مورد|نسبة|ربح|%/.test(statementText(st)));
});

test('الخصم لا يظهر للعميل في الكشف، والإجمالي بالصافي', () => {
  const txs = [{ type: 'supply_install', grossAmount: 9102500, discount: 2500, amount: 9100000, partyId: 'sup1' }];
  const st = buildClientStatement({ name: 'شقة القبطان' }, finalStatementSummary(txs, 0), { date: '2026-12-18', draft: true });
  assert.deepEqual(st.rows.map((r) => r[1]), [9100000, 0, 9100000]);
  assert.ok(!/خصم|مورد|91,025/.test(statementText(st)));
});
