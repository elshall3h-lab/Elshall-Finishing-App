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
