import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

void test('a route for all methods gets a verdict for each method, and a middleware is no route', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/all-methods.ts'), 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.map((route) => [
    `${route.method} ${route.path}`,
    ...route.findings.map((finding) => (finding.label === 'VIOLATED' ? `VIOLATED, ${finding.reachedBy?.join(' -> ') ?? 'not reached'}` : finding.label)),
  ]);
  const methods = ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH', 'QUERY', 'PURGE'];
  assert.deepEqual(verdicts, [
    ...methods.map((method) => [`${method} /bug`, `VIOLATED, ${method} /bug {}`]),
    ['GET /shared', 'PROVED'],
    ...methods.slice(1).map((method) => [`${method} /shared`, `VIOLATED, ${method} /shared {}`]),
    ...methods.map((method) => [`${method} /below/right`, 'PROVED']),
    ['PURGE /below/tasks', 'PROVED'],
  ]);
  assert.deepEqual(result.sqlite.differences, []);
  assert.deepEqual(result.model.differences, []);
});
