import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

/** The verdict of one route, with the reason when it is UNKNOWN. */
async function verdictOf(app: string, path: string): Promise<string | undefined> {
  const result = await new AppCheck(join(import.meta.dirname, 'apps', app), 1).check();
  assert.ok(!(result instanceof InterruptedCheck));
  const [finding] = result.routes.find((route) => route.path === path)?.findings ?? [];
  return finding?.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding?.label;
}

const stopped = (place: string): string =>
  `UNKNOWN: a loop over the rows of the table "tasks" stopped after the store refused a write (${place}), and the rows before that one keep their writes, so what the table holds then is not known. Catch the error in the body and let the loop go on`;

const missed = (line: number): string =>
  `UNKNOWN: a loop over rows may change only its row and what the body itself made, because the check runs the body once for all rows, but it changes the variable "isMissed" (store-answers.ts:${line}). Use sum() or count() for a total`;

// A real request breaks each route under `/bug/`, so PROVED is wrong there.
void test.each(
  [
    { path: '/bug/caught-update', verdict: 'VIOLATED' },
    { path: '/right/caught-update', verdict: 'PROVED' },
    { path: '/right/refused-update', verdict: 'PROVED' },
    { path: '/bug/caught-around-the-loop', verdict: stopped('store-answers.ts:59') },
    { path: '/bug/break-after-a-refused-update', verdict: stopped('store-answers.ts:67') },
    { path: '/bug/read-after-a-refused-update', verdict: stopped('store-answers.ts:80') },
  ],
  ({ path, verdict }) =>
    test(`the store can refuse the write of one row in a loop: ${path}`, async () => {
      assert.equal(await verdictOf('store-answers.ts', path), verdict);
    }),
);

// Some of the refused rows end the loop, and the others stay in it. A table that has only the others keeps what they write.
void test.each(
  [
    { path: '/bug/rethrow-for-some', verdict: 'VIOLATED' },
    { path: '/right/rethrow-for-some', verdict: 'PROVED' },
    { path: '/bug/rethrow-for-some-partial', verdict: 'VIOLATED' },
    { path: '/bug/return-for-others', verdict: stopped('store-refused-rows.ts:65') },
    { path: '/bug/throw-after-caught', verdict: 'VIOLATED' },
    {
      path: '/bug/flag-on-the-other-side',
      verdict:
        'UNKNOWN: a loop over rows may change only its row and what the body itself made, because the check runs the body once for all rows, but it changes the variable "isMissed" (store-refused-rows.ts:94). Use sum() or count() for a total',
    },
    { path: '/bug/swallow-first', verdict: 'VIOLATED' },
    { path: '/right/swallow-first', verdict: 'PROVED' },
    { path: '/bug/rethrow-at-both-ends', verdict: 'VIOLATED' },
    { path: '/right/rethrow-at-both-ends', verdict: 'PROVED' },
    { path: '/bug/decided-before-the-refusal', verdict: 'VIOLATED' },
    { path: '/right/decided-before-the-refusal', verdict: 'PROVED' },
    { path: '/bug/refused-again-for-some', verdict: 'VIOLATED' },
    { path: '/right/refused-again-for-some', verdict: 'PROVED' },
    { path: '/bug/small-row-ends-the-loop', verdict: 'UNKNOWN: a loop over rows stops early: use some() to ask whether a row exists' },
  ],
  ({ path, verdict }) =>
    test(`the refused rows of a loop do not all go on in the same way: ${path}`, async () => {
      assert.equal(await verdictOf('store-refused-rows.ts', path), verdict);
    }),
);

void test.each(
  [
    { path: '/bug/soft-for-some', verdict: stopped('store-soft-errors.ts:30') },
    {
      path: '/bug/mistake-before-a-refused-update',
      verdict:
        'UNKNOWN: an error that no "throw" of the app made reached a "catch" or a "finally" of the app, and the checker cannot tell whether a real request would fail the same way (SyntaxError: Unexpected token \'o\', "no JSON" is not valid JSON)',
    },
  ],
  ({ path, verdict }) =>
    test(`one row of a loop fails the request, and another row ends it with an answer that keeps the writes: ${path}`, async () => {
      assert.equal(await verdictOf('store-soft-errors.ts', path), verdict);
    }),
);

// What the check does not follow yet. The routes under `/right/` are right, and a real request finds the bug of the other one.
void test.each(
  [
    { path: '/bug/swallow-then-insert', verdict: stopped('store-refused-rows.ts:204') },
    { path: '/right/try-around-accepted', verdict: stopped('store-refused-rows.ts:218') },
    { path: '/right/insert-then-throw', verdict: 'UNKNOWN: a loop over rows stops early: use some() to ask whether a row exists' },
    { path: '/right/throw-when-gone', verdict: 'UNKNOWN: a loop over rows stops early: use some() to ask whether a row exists' },
    { path: '/right/clock-after-the-loop', verdict: stopped('store-refused-rows.ts:237') },
    { path: '/right/swallow-one-write', verdict: stopped('store-refused-rows.ts:246') },
    {
      path: '/right/filter-throws-500',
      verdict: 'UNKNOWN: a filter must only compute, because the check runs it once for all rows, but it ends with an error (Error: no) (store-refused-rows.ts:250)',
    },
  ],
  ({ path, verdict }) =>
    test(`the check cannot follow what comes after the answer of the store: ${path}`, async () => {
      assert.equal(await verdictOf('store-refused-rows.ts', path), verdict);
    }),
);

void test('a loop that stops at a refused write is UNKNOWN when the error handler of the app gives an answer that keeps the writes', async () => {
  assert.equal(await verdictOf('store-error-handler.ts', '/bug'), stopped('store-error-handler.ts:24'));
});

void test.each(
  [
    { path: '/bug/deleted-before-the-loop', verdict: missed(93) },
    { path: '/bug/deleted-between-two-loops', verdict: missed(136) },
    { path: '/right/deleted-before-the-loop', verdict: 'PROVED' },
    { path: '/right/answer-of-an-update', verdict: 'PROVED' },
  ],
  ({ path, verdict }) =>
    test(`update() in a loop says whether the row is still there: ${path}`, async () => {
      assert.equal(await verdictOf('store-answers.ts', path), verdict);
    }),
);

void test.each(
  [
    { path: '/bug/some-filter-throws', line: 111 },
    { path: '/bug/where-filter-throws', line: 115 },
  ],
  ({ path, line }) =>
    test(`a filter that throws is UNKNOWN, because an empty table never runs it: ${path}`, async () => {
      assert.equal(
        await verdictOf('store-answers.ts', path),
        `UNKNOWN: a filter must only compute, because the check runs it once for all rows, but it ends with an error (Error: no tasks today) (store-answers.ts:${line})`,
      );
    }),
);

// The rewriter puts its check of a write in front of the list, where the loop has no turn yet.
void test.each([{ path: '/bug/older-target' }, { path: '/bug/var-target' }], ({ path }) =>
  test(`a loop over rows whose target is older than the loop is not PROVED: ${path}`, { todo: '#11514' }, async () => {
    assert.notEqual(await verdictOf('store-answers.ts', path), 'PROVED');
  }),
);
