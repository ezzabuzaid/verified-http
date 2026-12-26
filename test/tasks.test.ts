import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { AppCheck } from '../src/check/app-check.ts';

test('tasks: proves a route whose failure undoes its write, and says UNKNOWN for a handler that hangs, spins or leaves the store', async () => {
  const check = new AppCheck(join(import.meta.dirname, '../examples/tasks.ts'), 4);

  const result = await check.check();

  const verdicts = result.routes.map((route) => [
    route.path,
    ...route.findings.map((finding) => (finding.label === 'VIOLATED' ? `VIOLATED, ${finding.reachedBy ? 'reached' : 'not reached'}` : finding.label)),
  ]);
  assert.deepEqual(result.invariants, ['the done part never passes the total']);
  assert.deepEqual(verdicts, [
    ['/tasks', 'PROVED'],
    ['/tasks/advance', 'PROVED'],
    ['/tasks/jump-then-fail', 'PROVED'],
    ['/tasks/jump-then-hang', 'UNKNOWN'],
    ['/tasks/jump-late', 'UNKNOWN'],
    ['/tasks/spin', 'UNKNOWN'],
    ['/tasks/export', 'UNKNOWN'],
    ['/tasks/notify', 'UNKNOWN'],
    ['/tasks/gamble', 'UNKNOWN'],
  ]);
  assert.deepEqual(result.provedButBroken, []);
  assert.deepEqual(result.sqlite.differences, []);
  assert.deepEqual(result.model.differences, []);
});
