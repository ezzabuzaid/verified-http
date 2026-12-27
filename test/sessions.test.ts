import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

test('sessions: finds the bug in date arithmetic, and proves the correct routes', async () => {
  const check = new AppCheck(join(import.meta.dirname, '../examples/sessions.ts'), 4);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.map((route) => [
    route.path,
    ...route.findings.map((finding) => (finding.label === 'VIOLATED' ? `VIOLATED, ${finding.reachedBy ? 'reached' : 'not reached'}` : finding.label)),
  ]);
  assert.deepEqual(result.invariants, ['a session ends after it starts']);
  assert.deepEqual(verdicts, [
    ['/sessions', 'PROVED'],
    ['/sessions/extend', 'PROVED'],
    ['/sessions/shorten', 'PROVED'],
    ['/sessions/shorten-buggy', 'VIOLATED, reached'],
  ]);
  assert.deepEqual(result.provedButBroken, []);
  assert.deepEqual(result.sqlite.differences, []);
  assert.deepEqual(result.model.differences, []);
});
