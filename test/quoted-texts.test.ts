import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

void test('a counterexample keeps the quotes of a text, so the replay reaches a bug that needs exactly that text', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/quoted-texts.ts'), 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const found = result.routes.map((route) => [route.path, ...route.findings.map((finding) => (finding.label === 'VIOLATED' ? finding.reachedBy : finding.label))]);
  assert.deepEqual(found, [
    ['/notes', 'PROVED'],
    ['/notes/quoted-buggy', ['POST /notes/quoted-buggy {"body":"say \\"hi\\" twice"}']],
    ['/notes/finish-buggy', ['POST /notes {"body":"\\"stop\\""}', 'POST /notes/finish-buggy {}']],
  ]);
  const [quoted] = result.routes.find((route) => route.path === '/notes/quoted-buggy')?.findings ?? [];
  assert.ok(quoted?.label === 'VIOLATED');
  assert.equal(quoted.counterexample, 'the request {"body":"say \\"hi\\" twice"} is answered 200');
});
