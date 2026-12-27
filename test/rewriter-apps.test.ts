import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

void test('the right side of && and || runs only on the paths where JavaScript runs it', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/right-side.ts'), 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.map((route) => [route.path, ...route.findings.map((finding) => finding.label)]);
  assert.deepEqual(verdicts, [
    ['/tasks', 'PROVED'],
    ['/bug-write-behind-and', 'VIOLATED'],
    ['/safe-write-behind-and', 'PROVED'],
    ['/bug-write-behind-or', 'VIOLATED'],
    ['/safe-write-behind-or', 'PROVED'],
    ['/bug-call-behind-and', 'VIOLATED'],
    ['/safe-call-behind-and', 'PROVED'],
  ]);
  assert.deepEqual(result.provedButBroken, []);
});

void test('a variable of the app named Date is not the clock, and the global Date is', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/own-date.ts'), 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.map((route) => [route.path, ...route.findings.map((finding) => (finding.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding.label))]);
  assert.deepEqual(verdicts, [
    ['/tasks', 'PROVED'],
    ['/own-now', 'VIOLATED'],
    ['/own-new-date', 'VIOLATED'],
    ['/clock', 'VIOLATED'],
    ['/own-now-in-a-row-loop', 'UNKNOWN: a loop over rows calls code other than the store'],
  ]);
});

void test('&& and || with a call on the right are one condition inside an invariant and a filter', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/one-condition.ts'), 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  assert.deepEqual(result.invariants, ['with &&', 'with ||']);
  const verdicts = result.routes.map((route) => [route.path, ...route.findings.map((finding) => finding.label)]);
  assert.deepEqual(verdicts, [
    ['/tasks', 'PROVED', 'PROVED'],
    ['/bug', 'VIOLATED', 'VIOLATED'],
    ['/filter-and', 'PROVED', 'PROVED'],
    ['/filter-or', 'PROVED', 'PROVED'],
    ['/filter-or-buggy', 'VIOLATED', 'VIOLATED'],
  ]);
});

void test('a worker that belongs to the run of no handler takes no decision, so the bug behind it is not PROVED', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/worker.ts'), 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.map((route) => [route.path, ...route.findings.map((finding) => (finding.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding.label))]);
  assert.deepEqual(verdicts, [
    ['/tasks', 'PROVED'],
    ['/bug-and', 'UNKNOWN: code that belongs to no run of a handler used a condition'],
    ['/bug-or', 'UNKNOWN: code that belongs to no run of a handler used a condition'],
    ['/bug-if', 'UNKNOWN: code that belongs to no run of a handler used a condition'],
    ['/bug-and-with-its-error', 'UNKNOWN: code that belongs to no run of a handler used a condition'],
    ['/bug-condition-with-its-error', 'UNKNOWN: code that belongs to no run of a handler used a condition'],
    ['/bug-caught-refusal', 'UNKNOWN: code that belongs to no run of a handler used a condition'],
    ['/bug-without-a-question', 'VIOLATED'],
    ['/bug-sum-with-its-error', 'UNKNOWN: code that belongs to no run of a handler used whole-number arithmetic'],
  ]);
  assert.deepEqual(result.provedButBroken, []);
});

void test('&& and || stay one condition when the right side cannot act, so independent checks do not multiply the paths', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/clamps.ts'), 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.map((route) => [route.path, route.paths, ...route.findings.map((finding) => finding.label)]);
  assert.deepEqual(verdicts, [
    ['/clamp-4', 49, 'PROVED'],
    ['/clamp-5', 97, 'PROVED'],
    ['/clamp-6', 193, 'PROVED'],
  ]);
});

void test('a right side that looks like a plain condition but acts or throws runs only on the paths where JavaScript runs it', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/hidden-action.ts'), 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.map((route) => [route.path, ...route.findings.map((finding) => finding.label)]);
  assert.deepEqual(verdicts, [
    ['/tasks', 'PROVED'],
    ['/getter', 'VIOLATED'],
    ['/getter-behind-two', 'VIOLATED'],
    ['/getter-inside-two', 'VIOLATED'],
    ['/value-of', 'VIOLATED'],
    ['/throws', 'VIOLATED'],
  ]);
});

const mustBePlain = 'UNKNOWN: a filter must be a plain condition, without "if", "? :" or a write behind "&&" or "||"';

void test.each(
  [
    { path: '/and', verdict: mustBePlain },
    { path: '/or', verdict: mustBePlain },
    { path: '/delete', verdict: mustBePlain },
    { path: '/function', verdict: mustBePlain },
    { path: '/pure-helper', verdict: 'PROVED' },
  ],
  ({ path, verdict }) =>
    test(`a filter with a write behind && or || is refused, and one with a pure helper is not: ${path}`, async () => {
      const check = new AppCheck(join(import.meta.dirname, 'apps/filter-effects.ts'), 1);

      const result = await check.check();

      assert.ok(!(result instanceof InterruptedCheck));
      const verdicts = result.routes.find((route) => route.path === path)?.findings.map((finding) => (finding.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding.label));
      assert.deepEqual(verdicts, [verdict]);
    }),
);

// A database without rows never runs the filter, so PROVED is wrong. The replay breaks both.
void test.each([{ path: '/no-and' }, { path: '/helper' }], ({ path }) =>
  test(`a filter that writes in another way is not PROVED: ${path}`, { todo: '#11514' }, async () => {
    const check = new AppCheck(join(import.meta.dirname, 'apps/filter-effects.ts'), 1);

    const result = await check.check();

    assert.ok(!(result instanceof InterruptedCheck));
    const labels = result.routes.find((route) => route.path === path)?.findings.map((finding) => finding.label);
    assert.equal(labels?.length, 1);
    assert.notEqual(labels[0], 'PROVED');
  }),
);

void test('an invariant with a write behind || is UNKNOWN', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/invariant-effect.ts'), 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const reasons = result.routes.map((route) => [route.path, ...route.findings.map((finding) => (finding.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding.label))]);
  assert.deepEqual(reasons, [['/tasks', 'UNKNOWN: an invariant must be a plain condition, without "if", "? :" or a write behind "&&" or "||"']]);
});
