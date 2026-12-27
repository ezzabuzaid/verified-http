import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { Refusal } from '../../src/check/refusal.ts';
import { callFunction } from '../../src/interpreter/functions.ts';
import { readHandler } from '../../src/interpreter/reader.ts';
import { startSmt } from '../../src/smt/smt.ts';
import { SymbolicInteger } from '../../src/symbolic/symbolic-integer.ts';
import { assertLikeJavaScript } from './javascript.ts';
import { pathsOf } from './paths.ts';

void test.each(
  [
    'const f = (a, b) => a + b; return f(1, 2);',
    'const f = (a) => { a += 1; }; return f(1);',
    'const f = function (a) { return a * 2; }; return f(4);',
    'function f(a) { return a * 2; } return f(4);',
    'return (() => 5)();',
    'return ((a) => (b) => a - b)(5)(3);',
    'const f = () => ({ a: 1 }); return f();',
    'const o = { f: (a) => a + 1, list: [() => 7] }; return [o.f(1), o["f"](2), o.list[0]()];',
    // Hoisting
    'return f(); function f() { return g(); } function g() { return 3; }',
    'const a = f(); function f() { return typeof f; } return a;',
    'let r; { r = f(); function f() { return 1; } } return r;',
    'function f() { return 1; } { function f() { return 2; } } return f();',
    'function f() { return 1; } f = 5; return f;',
    'return f(); let a = 1; function f() { return a; }',
    // Closures
    'let a = 1; const get = () => a; const set = (b) => { a = b; }; set(5); return [get(), a];',
    'const counter = () => { let n = 0; return () => ++n; }; const a = counter(), b = counter(); a(); a(); return [a(), b()];',
    'const f = (a) => { const g = () => a; a = 7; return g(); }; return f(1);',
    // Parameters
    'const f = (a, b) => [a, b]; return [f(1), f(1, 2, 3)];',
    'const f = (a = 1, b = 2) => [a, b]; return [f(), f(undefined, null), f(0)];',
    'const f = (a, b = a + 1, c = b * 2) => [a, b, c]; return f(1);',
    'const f = (a = b, b = 1) => a; return f();',
    'const f = (a = a) => a; return f();',
    'const f = (a, ...rest) => [a, rest]; return [f(), f(1), f(1, 2, 3)];',
    'const f = (...[a, b]) => a - b; return f(5, 3);',
    'const f = (...all) => all; return f(...[1, 2], 3, ..."ab");',
    // A default does not see the variables of the body.
    "const x = 'outer'; const f = (get = () => x) => { const x = 'inner'; return [get(), x]; }; return f();",
    "let log = ''; const at = (a) => { log += a; return a; }; const f = (a, b = at('d')) => a + b; f(at('a'), undefined, at('c')); return log;",
    // The name of a function expression
    'const f = function down(n) { return n === 0 ? 0 : 1 + down(n - 1); }; return f(5);',
    'const f = function g() { g = 1; }; f();',
    'const f = function g() { let g = 1; g = 2; return g; }; return f();',
    // Recursion and errors
    'function f(n) { return n < 2 ? n : f(n - 1) + f(n - 2); } return f(10);',
    'const isEven = (n) => (n === 0 ? true : isOdd(n - 1)); const isOdd = (n) => (n === 0 ? false : isEven(n - 1)); return isEven(9);',
    "const f = () => { throw 'no'; }; try { f(); } catch (error) { return error; }",
    'const f = () => g(); f(); const g = () => 1;',
    'const f = () => 1; return [typeof f, f === f, f === (() => 1), !f];',
    'for (let i = 0; i < 3; i++) { const f = () => { for (;;) break; return i; }; if (f() === 1) return i; }',
  ],
  (body) => test(`functions: ${body} gives what JavaScript gives`, () => assertLikeJavaScript(body)),
);

void test('functions: a closure sees a later write to its variable', () => assertLikeJavaScript('let a = 1; const f = () => a; a = 2; const b = f(); a = 3; return [b, f()];'));

void test('functions: a default parameter reads an earlier parameter', () => assertLikeJavaScript('const f = (a, b = a * 2) => [a, b]; return [f(2), f(2, 3)];'));

interface RefusedCase {
  readonly body: string;
  readonly why: string;
}

void test.each(
  [
    { body: 'v();', why: 'the interpreter does not call "v", which is no function of the app' },
    { body: 'const o = {}; o.missing();', why: 'the interpreter does not call "o.missing", which is no function of the app' },
    { body: 'const o = { f: () => ({}) }; o.f().g();', why: 'the interpreter does not call "o.f(…).g", which is no function of the app' },
    { body: '(1 + 1)();', why: 'the interpreter does not call "(…)", which is no function of the app' },
    { body: 'structuredClone(v);', why: 'the interpreter does not know the name "structuredClone"' },
    { body: "'a'.normalize();", why: 'the interpreter has no model for the property "normalize" of a text' },
    { body: '[1].toLocaleString();', why: 'the interpreter has no model for the property "toLocaleString" of a list' },
    { body: 'const f = () => arguments;\nf();', why: 'the interpreter does not know the name "arguments"' },
  ] satisfies readonly RefusedCase[],
  ({ body, why }: RefusedCase) =>
    test(`functions: ${body} is refused: ${why}`, async () => {
      const smt = await startSmt();

      const [path] = pathsOf(smt, body, new SymbolicInteger(smt, smt.int('v'), undefined));

      assert.equal(path?.ending, `refuses: ${why} (orders.ts:2)`);
    }),
);

void test('functions: a function that JavaScript or the checker made is no function of the app', async () => {
  const smt = await startSmt();

  const [path] = pathsOf(smt, 'return v(1);', structuredClone);

  assert.equal(path?.ending, 'refuses: the interpreter does not call "v", which is no function of the app (orders.ts:2)');
});

const TOO_DEEP = 'refuses: the app called its functions more than 50 deep, as an endless recursion does';

void test.each(
  [
    'const f = () => f(); f();',
    'function f(n) { return 1 + f(n + 1); } return f(0);',
    'const a = () => b(); const b = () => a(); a();',
    'const f = (a = f()) => a; f();',
    // The app cannot take the end of its path for an error.
    'const f = () => { try { return f(); } catch { return 1; } finally { return 2; } }; return f();',
    'function f(n) { if (n === 0) { return 0; } else { for (let i = 0; i < 1; i++) { try { switch (1) { case 1: { return 1 + f(n - 1); } } } finally { ; } } } } return f(500);',
  ],
  (body) =>
    test(`functions: ${body} ends its path with the limit of the depth`, async () => {
      const smt = await startSmt();

      const paths = pathsOf(smt, body, undefined);

      assert.deepEqual(paths.map(({ ending }) => ending), [TOO_DEEP]);
    }),
);

void test('functions: 49 calls inside the handler are within the limit of the depth', () => assertLikeJavaScript('const f = (n) => (n === 1 ? 1 : 1 + f(n - 1)); return f(49);'));

void test('functions: code that needs more of the stack than the host has ends its path and not the process', async () => {
  const smt = await startSmt();
  const nested = `${'g('.repeat(300)}f()${')'.repeat(300)}`;

  // The app cannot take the full stack for an error of its own.
  const [path] = pathsOf(smt, `const g = (a) => a; const f = () => { try { return ${nested}; } catch { return 1; } finally { return 2; } }; return f();`, undefined);

  assert.equal(path?.ending, 'refuses: the code of the app is nested too deep for the interpreter');
});

void test('functions: the calls of one run have a limit', async () => {
  const smt = await startSmt();

  const [path] = pathsOf(smt, 'function f(n) { return n < 2 ? n : f(n - 1) + f(n - 2); } return f(30);', undefined);

  assert.equal(path?.ending, 'refuses: the app called its functions more than 1,000 times in one run, as a deep or endless recursion does');
});

void test('functions: a call inside code that belongs to no run is refused, because nothing counts it', () => {
  const handler = readHandler('export default async function handler() {\nconst f = () => 1; f(); }', 'orders.ts');

  assert.throws(() => callFunction(handler, []), new Refusal('code that belongs to no run of a handler calls a function of the app, and nothing counts its calls'));
});

void test('functions: the depth starts again for each run, also after a run that ended at the limit', async () => {
  const smt = await startSmt();

  const endings = ['const f = () => f(); f();', 'const f = (n) => (n === 0 ? 5 : f(n - 1)); return f(48);'].map((body) => pathsOf(smt, body, undefined)[0]?.ending);

  assert.deepEqual(endings, [TOO_DEEP, 'returns 5']);
});
