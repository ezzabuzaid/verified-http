import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

test('shop: finds which invariant each buggy route breaks across two linked tables, and proves the correct routes', async () => {
  const check = new AppCheck(join(import.meta.dirname, '../examples/shop.ts'), 4);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.map((route) => [
    route.path,
    ...route.findings.map((finding) => (finding.label === 'VIOLATED' ? `VIOLATED, ${finding.reachedBy ? 'reached' : 'not reached'}` : finding.label)),
  ]);
  assert.deepEqual(result.invariants, ['every order belongs to a customer', 'what a customer spent is the total of their orders']);
  assert.deepEqual(verdicts, [
    ['/customers', 'PROVED', 'PROVED'],
    ['/orders', 'PROVED', 'PROVED'],
    ['/orders-buggy', 'VIOLATED, reached', 'PROVED'],
    ['/orders/cancel', 'PROVED', 'PROVED'],
    ['/orders/cancel-buggy', 'PROVED', 'VIOLATED, reached'],
    ['/customers/delete', 'PROVED', 'PROVED'],
    ['/customers/delete-buggy', 'VIOLATED, reached', 'PROVED'],
  ]);
  assert.deepEqual(result.provedButBroken, []);
  assert.deepEqual(result.sqlite.differences, []);
  assert.deepEqual(result.model.differences, []);
});
