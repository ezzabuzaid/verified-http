import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

void test('the rows of where() are an iterator: a second loop over them is not followed, and neither is a function of the iterator', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/rows-read-twice.ts'), 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = Object.fromEntries(result.routes.map((route) => [route.path, route.findings.map((finding) => (finding.label === 'UNKNOWN' ? finding.reason : finding.label)).join()]));
  assert.equal(verdicts['/bug/two-loops'], 'the rows of where() were read a second time, and a real request finds none left then: call where() again');
  assert.match(verdicts['/bug/some-before-a-loop'] ?? '', /some/);
  assert.equal(verdicts['/right/where-again'], 'PROVED');
  assert.deepEqual(result.provedButBroken, []);
});
