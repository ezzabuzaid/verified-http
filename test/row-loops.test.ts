import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

const file = join(import.meta.dirname, 'apps/row-loops.ts');

// With the right number of rows a real request breaks each of these routes, so PROVED is wrong.
void test('a loop over rows that changes something older than its body, ends early or has another loop in it is UNKNOWN, by whatever call it gets there', async () => {
  const check = new AppCheck(file, 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const older = (write: string, line: number): string =>
    `a loop over rows may change only its row and what the body itself made, because the check runs the body once for all rows, but it ${write} (row-loops.ts:${line}). Use sum() or count() for a total`;
  const early = 'a loop over rows stops early: use some() to ask whether a row exists';
  const expected = [
    ['/bug/keys', older('changes the variable "count"', 41)],
    ['/bug/array-of', older('changes the variable "count"', 49)],
    ['/bug/list-forEach', older('changes the variable "count"', 57)],
    ['/bug/list-map', older('changes the variable "count"', 68)],
    ['/bug/new', older('changes the variable "count"', 80)],
    ['/bug/alias', older('changes the variable "count"', 89)],
    ['/bug/direct', older('changes the variable "count"', 100)],
    ['/bug/variable', older('changes the variable "count"', 109)],
    ['/bug/alias-of-object', older('changes the property "count"', 116)],
    ['/bug/element', older('changes an element of an object', 124)],
    ['/bug/step', older('changes the property "count"', 132)],
    ['/bug/delete', older('deletes an element of an object', 140)],
    ['/bug/delete-in-a-chain', older('deletes an element of an object', 148)],
    ['/bug/pattern', older('changes the property "count"', 156)],
    ['/bug/loop-target', older('changes the property "count"', 164)],
    ['/bug/private', older('changes the property "#count"', 172)],
    ['/bug/super', older('changes the property "count"', 188)],
    ['/bug/var', older('changes the variable "count"', 202)],
    ['/bug/variable-of-another-loop', older('changes the variable "count"', 211)],
    ['/bug/row', older('changes the property "done"', 223)],
    ['/bug/late-count', older('changes the variable "count"', 234)],
    ['/bug/late-push', 'a loop over rows must only compute, because the check runs it once for all rows, but it calls seen.push(…), which changes its receiver (row-loops.ts:249)'],
    ['/bug/late-insert', 'a loop over rows did not wait for work that it started, and that work went on after its turn: it used insert() of the table "tasks"'],
    ['/bug/break', early],
    ['/bug/return', early],
    ['/bug/throw-in-a-helper', early],
    ['/bug/continue-outside', early],
    ['/bug/loop-in-a-loop', 'a loop over rows inside another loop over rows is not followed'],
  ] as const;
  const paths = new Set<string>(expected.map(([path]) => path));
  const verdicts = result.routes.filter((route) => paths.has(route.path)).map((route) => [route.path, ...route.findings.map((finding) => (finding.label === 'UNKNOWN' ? finding.reason : finding.label))]);
  assert.deepEqual(verdicts, expected);
});

void test('a loop over rows may change what its body made, also through functions: a right loop is PROVED and a wrong one is VIOLATED', async () => {
  const check = new AppCheck(file, 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = Object.fromEntries(result.routes.map((route) => [route.path, route.findings.map((finding) => finding.label).join()]));
  const own = ['/own-variable', '/own-variable-of-a-loop', '/own-object', '/own-class', '/own-async'];
  assert.deepEqual(own.map((path) => [path, verdicts[`/right${path}`], verdicts[`/bug${path}`]]), own.map((path) => [path, 'PROVED', 'VIOLATED']));
  assert.deepEqual([verdicts['/right/body'], verdicts['/right/loop-in-a-function']], ['PROVED', 'PROVED']);
  assert.equal(verdicts['/bug/count-in-a-loop'], 'VIOLATED');
});

// No real request comes to the wrong write of these two.
void test('a loop over rows follows a total only when its body holds no row of that table', async () => {
  const check = new AppCheck(file, 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = Object.fromEntries(result.routes.map((route) => [route.path, route.findings.map((finding) => (finding.label === 'UNKNOWN' ? finding.reason : finding.label)).join()]));
  assert.equal(verdicts['/right/count-beside-its-row'], 'inside a loop over rows, a total of the table "notes" is not followed when the loop also reads a row of that table');
  assert.equal(verdicts['/right/count-of-another-table'], 'PROVED');
});

// Nothing in the code says that an iterator changes when it is read.
void test('a loop over rows that reads an iterator which is older than its body is not PROVED', { todo: '#11516' }, async () => {
  const check = new AppCheck(file, 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const proved = result.routes.filter((route) => route.path.startsWith('/bug/iterator-') && route.findings.some((finding) => finding.label === 'PROVED'));
  assert.deepEqual(proved.map((route) => route.path), []);
});
