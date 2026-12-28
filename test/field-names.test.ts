import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';
import { Violated } from '../src/check/verdict.ts';
import { proveApp } from '../src/interpreter/prove-app.ts';

const file = join(import.meta.dirname, 'apps/field-names.ts');
const INVARIANT = 'the done part never passes the total';
const LABELS = [
  ['/bug/now', 'VIOLATED'],
  ['/bug/count', 'VIOLATED'],
  ['/bug/total', 'VIOLATED'],
  ['/right', 'PROVED'],
];

void test('field names: the executor keeps a field apart from the clock and from the totals of the store', async () => {
  const result = await new AppCheck(file, 2).check();

  assert.ok(!(result instanceof InterruptedCheck));
  assert.deepEqual(result.routes.map(({ path, findings }) => [path, findings[0]?.label]), LABELS);
});

void test('field names: the interpreter keeps a field apart from them too, and the counterexample has the plain name', async () => {
  const proof = await proveApp(file);

  assert.ok(proof.kind === 'proved app');
  const verdicts = proof.reports.map(({ route, verdicts: all }) => [route.path, all.get(INVARIANT)] as const);
  assert.deepEqual(verdicts.map(([path, verdict]) => [path, verdict?.label]), LABELS);
  const names = verdicts.flatMap(([, verdict]) => (verdict instanceof Violated ? Object.keys(verdict.counterexample.inputs) : []));
  assert.deepEqual(names, ['now', 'count of tasks', 'total of tasks.done']);
});
