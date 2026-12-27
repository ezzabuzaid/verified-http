import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

// The solver needs about 30 seconds for the decimal case. The time limit is only a guard against a hang.
test('ledger: finds the rounding bug in decimal numbers, and proves the same logic in whole cents', { timeout: 600_000 }, async () => {
  const check = new AppCheck(join(import.meta.dirname, '../examples/ledger.ts'), 4);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.map((route) => [
    route.path,
    ...route.findings.map((finding) => (finding.label === 'VIOLATED' ? `VIOLATED, ${finding.reachedBy ? 'reached' : 'not reached'}` : finding.label)),
  ]);
  assert.deepEqual(result.invariants, ['a decimal invoice: paid plus due is the amount', 'a bill in cents: paid plus due is the amount']);
  assert.deepEqual(verdicts, [
    ['/invoices', 'PROVED', 'PROVED'],
    ['/invoices/pay', 'VIOLATED, reached', 'PROVED'],
    ['/bills', 'PROVED', 'PROVED'],
    ['/bills/pay', 'PROVED', 'PROVED'],
    ['/bills/weight', 'UNKNOWN', 'UNKNOWN'],
  ]);
  assert.deepEqual(result.provedButBroken, []);
  assert.deepEqual(result.sqlite.differences, []);
  assert.deepEqual(result.model.differences, []);
});
