import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

test('tasks: proves a route whose failure undoes its write, and says UNKNOWN for a handler that hangs, spins or leaves the store', async () => {
  const check = new AppCheck(join(import.meta.dirname, '../examples/tasks.ts'), 4);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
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
  assert.deepEqual(result.routes.find((route) => route.path === '/tasks/jump-then-hang')?.findings, [
    { invariant: 'the done part never passes the total', label: 'UNKNOWN', reason: 'the handler waits for something outside the store: a timer, a network call or a promise that nothing resolves' },
  ]);
  // The answer of this route is random. The replay refuses it too, so it sends the same requests in every run.
  assert.deepEqual(result.routes.find((route) => route.path === '/tasks/gamble')?.findings, [
    { invariant: 'the done part never passes the total', label: 'UNKNOWN', reason: 'the handler uses Math.random, which is outside the store' },
  ]);
  assert.deepEqual(result.provedButBroken, []);
  assert.deepEqual(result.model.differences, []);
});
