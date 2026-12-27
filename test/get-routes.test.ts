import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

void test('a GET route and a HEAD route get a verdict about their handler, in the proof and in the replay', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/get-routes.ts'), 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.map((route) => [
    `${route.method} ${route.path}`,
    ...route.findings.map((finding) => (finding.label === 'VIOLATED' ? `VIOLATED, ${finding.reachedBy?.join(' -> ') ?? 'not reached'}` : finding.label)),
  ]);
  assert.deepEqual(verdicts, [
    ['GET /visits/first', 'PROVED'],
    ['GET /visits/start', 'PROVED'],
    ['GET /visits/finish-first-buggy', 'VIOLATED, GET /visits/start {} -> GET /visits/finish-first-buggy {}'],
    ['GET /visits/with-a-schema', 'PROVED'],
    ['HEAD /visits/first', 'PROVED'],
  ]);
  assert.deepEqual(result.provedButBroken, []);
  assert.deepEqual(result.sqlite.differences, []);
  assert.deepEqual(result.model.differences, []);
});
