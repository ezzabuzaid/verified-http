import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

const file = join(import.meta.dirname, 'apps/caught-errors.ts');
const nobody = (error: string): string =>
  `UNKNOWN: an error that no "throw" of the app made reached a "catch" or a "finally" of the app, and the checker cannot tell whether a real request would fail the same way (${error})`;
const noTrim = nobody('TypeError: task.status.trim is not a function');

void test.each(
  [
    { does: 'answers 500 for an error that nobody meant', path: '/answers-500', verdict: noTrim },
    { does: 'throws its own error instead', path: '/throws-its-own', verdict: noTrim },
    { does: 'takes the error apart', path: '/reads-only-the-message', verdict: noTrim },
    { does: 'drops the error in a "finally"', path: '/finally-answers-500', verdict: noTrim },
    { does: 'drops the error of a "catch" in a "finally"', path: '/finally-hides-the-error-of-a-catch', verdict: noTrim },
    { does: 'catches in a callback of a built-in', path: '/catches-in-a-callback', verdict: nobody('TypeError: each.status.trim is not a function') },
    { does: 'catches an error inside the store', path: '/catches-an-error-inside-the-store', verdict: nobody('TypeError: the table has no column "nope"') },
    { does: 'catches in a worker of the module', path: '/catches-in-a-worker', verdict: noTrim },
    { does: 'answers 500 for its own error', path: '/its-own-error-answers-500', verdict: 'PROVED' },
    { does: 'lets its own error pass a "finally"', path: '/its-own-error-passes-a-finally', verdict: 'PROVED' },
    { does: 'answers 500 for a rejection of the store', path: '/store-rejection-answers-500', verdict: 'PROVED' },
    { does: 'answers 200 for its own error, with a wrong write', path: '/its-own-error-answers-200', verdict: 'VIOLATED' },
  ],
  ({ does, path, verdict }) =>
    test(`a handler that ${does} is ${verdict.split(':')[0]}`, async () => {
      const check = new AppCheck(file, 2);

      const result = await check.check();

      assert.ok(!(result instanceof InterruptedCheck));
      const verdicts = result.routes.find((route) => route.path === path)?.findings.map((finding) => (finding.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding.label));
      assert.deepEqual(verdicts, [verdict]);
    }),
);

// A promise takes these errors, so the app has no `catch` clause that the checker can see.
void test.each(['/handles-a-rejection', '/calls-catch', '/waits-for-all-settled'], (path) =>
  test(`an error that nobody meant and that a promise takes is not called PROVED: ${path}`, { todo: '#11514' }, async () => {
    const check = new AppCheck(file, 2);

    const result = await check.check();

    assert.ok(!(result instanceof InterruptedCheck));
    const labels = result.routes.find((route) => route.path === path)?.findings.map((finding) => finding.label);
    assert.equal(labels?.length, 1);
    assert.notEqual(labels[0], 'PROVED');
  }),
);

void test('an invariant that catches an error is UNKNOWN and is not assumed, so it hides no bug from the other invariant', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/invariants-that-catch.ts'), 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  assert.deepEqual(result.invariants, ['plain', 'gives false', 'gives true']);
  const caught = 'UNKNOWN: an error reached a "catch" or a "finally" of the invariant (TypeError: task.status.trim is not a function)';
  const verdicts = result.routes.map((route) => [route.path, ...route.findings.map((finding) => (finding.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding.label))]);
  assert.deepEqual(verdicts, [
    ['/tasks', 'PROVED', caught, caught],
    ['/bug', 'VIOLATED', caught, caught],
  ]);
  assert.deepEqual(result.provedButBroken, []);
});
