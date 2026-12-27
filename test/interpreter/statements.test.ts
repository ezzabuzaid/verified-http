import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { Refusal } from '../../src/check/refusal.ts';
import { Thrown } from '../../src/interpreter/completion.ts';
import { readHandler } from '../../src/interpreter/reader.ts';
import { callFunction } from '../../src/interpreter/statements.ts';

/** Interprets the body of a handler that gets `v`. */
function run(body: string, v?: unknown): unknown {
  return callFunction(readHandler(`export default async function handler(v: any) {\n${body}\n}`, 'orders.ts'), [v]);
}

const given = { some: 'object' };

void test.each(
  [
    { body: 'return v;', result: given },
    { body: 'return (v);', result: given },
    { body: 'return;', result: undefined },
    { body: '', result: undefined },
    { body: 'return undefined;', result: undefined },
    { body: 'return null;', result: null },
    { body: 'return true;', result: true },
    { body: 'return false;', result: false },
    { body: 'return 0x10;', result: 16 },
    { body: 'return 1_000.5;', result: 1000.5 },
    { body: 'return 9007199254740993;', result: 9007199254740992 },
    { body: 'return 1e999;', result: Infinity },
    { body: "return 'a\\n\\u{1f600}';", result: 'a\n\u{1f600}' },
    { body: 'return `a\\tb`;', result: 'a\tb' },
    { body: 'const a = v, b = a; return b;', result: given },
    { body: 'const __a = 1; return __a;', result: 1 },
    { body: "'use strict'; v; return 1;", result: 1 },
    { body: 'let a = 1; { let a = 2; } return a;', result: 1 },
    { body: 'let a = 1; { let b = a; return b; }', result: 1 },
    { body: 'const undefined = 1; return undefined;', result: 1, name: 'a variable with the name undefined' },
    { body: '{ let v = 2; return v; }', result: 2 },
  ],
  ({ body, result }) =>
    test(`interpreter: ${JSON.stringify(body)} gives what JavaScript gives`, () => {
      assert.equal(run(body, given), result);
    }),
);

void test('interpreter: a return inside a block ends the function with its value', () => {
  assert.equal(run('{ { return 1; } } return 2;'), 1);
});

void test.each(['return a; let a = 1;', 'a; const a = 1;', 'const a = a;', 'let a = 1; { a; let a = 2; }'], (body) =>
  test(`interpreter: ${body} throws the ReferenceError of the app`, () => {
    assert.throws(
      () => run(body),
      (error) => {
        assert.ok(error instanceof Thrown);
        assert.ok(error.value instanceof ReferenceError);
        assert.equal(error.value.message, "Cannot access 'a' before initialization");
        return true;
      },
    );
  }),
);

void test.each(['Date', 'arguments', 'handler', 'toString'], (name) =>
  test(`interpreter: the name ${name}, which no variable has, is refused with its line`, () => {
    assert.throws(() => run(`return ${name};`), new Refusal(`the interpreter does not know the name "${name}" (orders.ts:2)`));
  }),
);
