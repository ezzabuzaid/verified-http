import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

test('orders: finds the two bugs, proves the correct routes, and says UNKNOWN for a total computed by a loop', async () => {
  const check = new AppCheck(join(import.meta.dirname, '../examples/orders.ts'), 4);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.map((route) => [
    route.path,
    ...route.findings.map((finding) => (finding.label === 'VIOLATED' ? `VIOLATED, ${finding.reachedBy ? 'reached' : 'not reached'}` : finding.label)),
  ]);
  assert.deepEqual(result.invariants, ['no order is refunded beyond its amount', 'refunds never exceed sales']);
  assert.deepEqual(verdicts, [
    ['/orders', 'PROVED', 'PROVED'],
    ['/refund', 'PROVED', 'PROVED'],
    ['/refund-buggy', 'VIOLATED, reached', 'VIOLATED, reached'],
    ['/orders/delete', 'PROVED', 'PROVED'],
    ['/refunds/reset-large', 'PROVED', 'PROVED'],
    ['/refunds/overpay-large-buggy', 'VIOLATED, reached', 'VIOLATED, reached'],
    ['/refunds/total', 'PROVED', 'PROVED'],
    ['/refunds/total-by-loop', 'UNKNOWN', 'UNKNOWN'],
  ]);
  assert.deepEqual(result.provedButBroken, []);
  assert.deepEqual(result.sqlite.differences, []);
  assert.deepEqual(result.model.differences, []);
});
