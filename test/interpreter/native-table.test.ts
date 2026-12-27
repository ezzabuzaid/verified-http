import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { BuiltInFunctions } from '../../src/check/built-in-functions.ts';
import { CallbackFunctions } from '../../src/check/callback-functions.ts';
import { ComputingFunctions } from '../../src/check/computing-functions.ts';
import { MovingFunctions } from '../../src/check/moving-functions.ts';
import { nativeTable } from '../../src/interpreter/native-table.ts';
import { assertLikeJavaScript } from './javascript.ts';
import { casesOfTheirOwn, nativeCases } from './native-cases.ts';

void test.each(
  Object.entries(nativeCases).flatMap(([name, bodies]) => bodies.map((body) => ({ name, body }))),
  ({ name, body }) => test(`natives: ${name}: ${body} gives what JavaScript gives`, () => assertLikeJavaScript(body)),
);

void test('natives: each function of the table has a case', () => {
  const { called, constructed } = nativeTable.functions;
  const names = new Set([...called, ...constructed].map(({ name }) => name));

  assert.deepEqual([...names].toSorted(), [...new Set([...Object.keys(nativeCases), ...casesOfTheirOwn])].toSorted());
});

void test('natives: the table has no function that the executor does not know, except the clock, chance and the log', () => {
  const executor = new BuiltInFunctions();
  const { called, constructed } = nativeTable.functions;

  const more = [...called.filter((each) => !executor.called(each.called)), ...constructed.filter((each) => !executor.constructed(each.called))].map(({ name }) => name);

  assert.deepEqual(more.toSorted(), ['Date.now', 'Math.random', 'console.debug', 'console.error', 'console.info', 'console.log', 'console.warn', 'crypto.randomUUID', 'new Date']);
});

void test('natives: the functions of the executor that the table does not have', () => {
  const { called } = nativeTable.functions;
  const known = new Set<unknown>(called.map((each) => each.called));

  const missing = [...new ComputingFunctions(), ...new MovingFunctions(), ...new CallbackFunctions()].filter(([each]) => !known.has(each)).map(([each]) => (typeof each === 'function' ? each.name : String(each)));

  // It is a second way to read a property, and properties.ts is the only one.
  assert.deepEqual(missing, ['get']);
});
