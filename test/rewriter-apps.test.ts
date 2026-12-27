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
    [
      '/own-now-in-a-row-loop',
      'UNKNOWN: a loop over rows may change only its row and what the body itself made, because the check runs the body once for all rows, but it changes the variable "called" (own-date.ts:63). Use sum() or count() for a total',
    ],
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

// A database without rows never runs the filter, so PROVED is wrong. The replay breaks each route.
void test.each(
  [
    { path: '/no-and', line: 48 },
    { path: '/helper', line: 58 },
    { path: '/next-line', line: 69 },
  ],
  ({ path, line }) =>
    test(`a filter that writes in another way is refused with the variable and its line: ${path}`, async () => {
      const check = new AppCheck(join(import.meta.dirname, 'apps/filter-effects.ts'), 1);

      const result = await check.check();

      assert.ok(!(result instanceof InterruptedCheck));
      const verdicts = result.routes.find((route) => route.path === path)?.findings.map((finding) => (finding.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding.label));
      assert.deepEqual(verdicts, [`UNKNOWN: a filter must only compute, because the check runs it once for all rows, but it changes the variable "seen" (filter-effects.ts:${line})`]);
    }),
);

void test.each(
  [
    { path: '/bug/counter', write: 'changes the variable "rows"' },
    { path: '/bug/step', write: 'changes the variable "rows"' },
    { path: '/bug/logical', write: 'changes the variable "seen"' },
    { path: '/bug/pattern', write: 'changes the variable "seen"' },
    { path: '/bug/pattern-with-a-default', write: 'changes the variable "seen"' },
    { path: '/bug/loop-variable', write: 'changes the variable "seen"' },
    { path: '/bug/loop-key', write: 'changes the variable "seen"' },
    { path: '/bug/property', write: 'changes the property "seen"' },
    { path: '/bug/element', write: 'changes an element of an object' },
    { path: '/bug/delete', write: 'deletes the property "door"' },
    { path: '/bug/helper', write: 'changes the variable "seen"' },
    { path: '/bug/caught', write: 'changes the variable "seen"' },
    { path: '/bug/getter', write: 'changes the property "passed"' },
    { path: '/bug/class-field', write: 'changes the variable "seen"' },
    { path: '/bug/where', write: 'changes the variable "seen"' },
    { path: '/bug/worker', write: 'changes the variable "seen"' },
    { path: '/bug/insert', write: 'changes the table "tasks"' },
    { path: '/bug/update', write: 'changes the table "tasks"' },
    { path: '/bug/table-delete', write: 'changes the table "tasks"' },
    { path: '/bug/update-in-a-loop', write: 'changes the table "tasks"' },
  ],
  ({ path, write }) =>
    test(`a filter that ${write} is refused: ${path}`, async () => {
      const check = new AppCheck(join(import.meta.dirname, 'apps/filter-writes.ts'), 1);

      const result = await check.check();

      assert.ok(!(result instanceof InterruptedCheck));
      const verdicts = result.routes.find((route) => route.path === path)?.findings.map((finding) => (finding.label === 'UNKNOWN' ? finding.reason.replace(/:\d+\)$/, ')') : finding.label));
      assert.deepEqual(verdicts, [`a filter must only compute, because the check runs it once for all rows, but it ${write} (filter-writes.ts)`]);
    }),
);

void test('a filter that changes only its own variables is followed, and a write outside every filter changes no verdict', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/filter-writes.ts'), 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.filter((route) => route.path.startsWith('/right/')).map((route) => [route.path, route.paths, ...route.findings.map((finding) => finding.label)]);
  assert.deepEqual(verdicts, [
    ['/right/local', 2, 'PROVED'],
    ['/right/local-that-changes', 2, 'PROVED'],
    ['/right/pure-helper', 2, 'PROVED'],
    ['/right/handler', 2, 'PROVED'],
    ['/right/handler-bug', 2, 'VIOLATED'],
  ]);
});

// The rewriter sees no write here: a native function changes the list.
void test('a filter that adds to a list with push is not PROVED', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/filter-writes.ts'), 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const labels = result.routes.find((route) => route.path === '/bug/push')?.findings.map((finding) => finding.label);
  assert.equal(labels?.length, 1);
  assert.notEqual(labels[0], 'PROVED');
});

void test.each(
  [
    { invariant: 'writes a counter in every', write: 'changes the variable "rows"' },
    { invariant: 'writes a counter in some', write: 'changes the variable "rows"' },
    { invariant: 'writes a counter outside every', write: 'changes the variable "rows"' },
    { invariant: 'writes a property', write: 'changes the property "seen"' },
    { invariant: 'writes a delete', write: 'deletes the property "door"' },
    { invariant: 'writes in a helper', write: 'changes the variable "rows"' },
    { invariant: 'writes in a getter', write: 'changes the property "passed"' },
  ],
  ({ invariant, write }) =>
    test(`an invariant that ${write} is refused: ${invariant}`, async () => {
      const check = new AppCheck(join(import.meta.dirname, 'apps/invariant-writes.ts'), 1);

      const result = await check.check();

      assert.ok(!(result instanceof InterruptedCheck));
      const verdicts = result.routes.map((route) => {
        const finding = route.findings.find((each) => each.invariant === invariant);
        return finding?.label === 'UNKNOWN' ? finding.reason.replace(/:\d+\)$/, ')') : finding?.label;
      });
      const reason = `an invariant must only compute, because the check runs it once for all rows, but it ${write} (invariant-writes.ts)`;
      assert.deepEqual(verdicts, [reason, reason]);
    }),
);

void test('an invariant that changes only its own variables is followed, beside invariants that are refused', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/invariant-writes.ts'), 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const labels = result.routes.map((route) => route.findings.filter(({ invariant }) => invariant.startsWith('has ')).map((finding) => finding.label));
  assert.deepEqual(labels, [
    ['PROVED', 'PROVED'],
    ['PROVED', 'PROVED'],
  ]);
});

void test('an invariant with a write behind || is UNKNOWN', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/invariant-effect.ts'), 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const reasons = result.routes.map((route) => [route.path, ...route.findings.map((finding) => (finding.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding.label))]);
  assert.deepEqual(reasons, [['/tasks', 'UNKNOWN: an invariant must be a plain condition, without "if", "? :" or a write behind "&&" or "||"']]);
});
