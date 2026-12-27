import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { Refusal } from '../../src/check/refusal.ts';
import { Thrown } from '../../src/interpreter/completion.ts';
import { callFunction } from '../../src/interpreter/functions.ts';
import { readHandler } from '../../src/interpreter/reader.ts';
import { startSmt } from '../../src/smt/smt.ts';
import { SymbolicBoolean } from '../../src/symbolic/symbolic-boolean.ts';
import { SymbolicInteger } from '../../src/symbolic/symbolic-integer.ts';
import { assertLikeJavaScript } from './javascript.ts';
import { pathsOf } from './paths.ts';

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

void test.each(
  [
    // Assignments
    'let a = 1; a = 2; return a;',
    'let a; const b = a; a = 1; return [a, b];',
    'let a = 1; const b = (a = 5); return [a, b];',
    'let a, b; a = b = 3; return [a, b];',
    'let a = 1; { a = 2; let b = a; b = 9; } return a;',
    'let a = 7; a += 2; a -= 1; a *= 6; a /= 4; a %= 5; return a;',
    "let a = 'x'; a += 1; a += null; return a;",
    'let a = 1; a = a + (a = 5); return a;',
    'let a = 1; a += (a = 5); return a;',
    'const o = { a: 1 }; o.a += 2; o.b = o.a; o.b -= 1; return o;',
    'let a = 0, b = 1, c = null, d = 5; a &&= 9; b &&= 9; c ??= 9; d ??= 9; a ||= 7; return [a, b, c, d];',
    'const o = { a: 0 }; o.a ||= 4; o.b ??= 5; o.c &&= 6; return o;',
    "let log = ''; const at = (name, value) => { log += name; return value; }; const o = {}; at('a', o)[at('b', 'k')] = at('c', 1); return [log, o];",
    "let log = ''; const at = (name, value) => { log += name; return value; }; const o = { k: 1 }; at('a', o)[at('b', 'k')] += at('c', 1); return [log, o];",
    'const list = [1, 2]; let i = 0; list[i++] += 10; return [list, i];',
    // `++` and `--`
    'let a = 1; const b = a++; const c = ++a; const d = a--; const e = --a; return [a, b, c, d, e];',
    "let a = '5'; const b = a++; return [a, b];",
    'let a; a++; return a;',
    'let a = null; return [a--, a];',
    'const o = { a: 1 }; return [o.a++, ++o.a, o.a--, o];',
    'let calls = 0; const o = { a: 1 }; const f = () => { calls += 1; return o; }; f().a++; return [calls, o.a];',
    // A constant and the time before the declaration
    'const a = 1; a = 2;',
    'const a = 1; try { a = 2; } catch { return a; }',
    'const a = 1; a++;',
    "let log = ''; const a = 1; try { a += (log += 'right'); } catch { return log; }",
    'const a = 0; a &&= 2; return a;',
    'a = 1; let a;',
    'a = 1; const a = 2;',
    'for (const i = 0; i < 2; i++) {}',
    // Loops
    'let n = 0; while (n < 5) n++; return n;',
    'let n = 0; while (true) { n++; if (n < 3) continue; break; } return n;',
    'let n = 0; do { n++; if (n === 2) continue; } while (n < 4); return n;',
    'let n = 0; do n++; while (false); return n;',
    'let s = 0; for (let i = 0, k = 10; i < k; i += 3, k--) s += i * k; return s;',
    'let i = 0; for (;;) { if (i++ > 3) break; } return i;',
    'let i; for (i = 0; i < 3; i++); return i;',
    'let s = 0; for (let i = 0; i < 5; i++) { if (i === 2) continue; s += i; } return s;',
    'const list = []; for (let i = 0; i < 3; i++) list[i] = () => i; return [list[0](), list[1](), list[2]()];',
    'const list = []; for (let i = 0; i < 3; i++) { list[i] = () => i; i += 0; } return [list[0](), list[1](), list[2]()];',
    'let first; for (let i = 0, get = () => i; i < 3; i++) first = get; return first();',
    'const list = []; for (let i = 0; i < 3; list[i] = () => i, i++); return [list[0](), list[1](), list[2]()];',
    'let i = 9; for (let i = 0; i < 2; i++) { let i = 5; i++; } return i;',
    'for (let i = 0; i < 3; i++) { if (i === 1) return i; } return 9;',
    'let s = 0; for (const x of [1, 2, 3]) { if (x === 2) continue; s += x; } return s;',
    'const out = []; for (const x of [1, 2]) out[out.length] = () => x; return [out[0](), out[1]()];',
    'const list = [1, 2]; for (const x of list) { if (x < 5) list[list.length] = x + 3; } return list;',
    'const list = [1, 2, 3]; let s = 0; for (const x of list) { s += x; list.length = 1; } return s;',
    "const out = []; for (const c of 'a\\u{1f600}b') out[out.length] = c; return out;",
    'let x; for (x of [1, 2]); return x;',
    'const o = {}; for (o.last of [1, 2]); return o;',
    'const x = [1]; for (const x of x) return x;',
    "const out = []; for (const name in { b: 1, a: 2, 1: 3 }) out[out.length] = name; return out;",
    "const o = { a: 1, b: 2, c: 3 }; const out = []; for (const name in o) { delete o.b; o.d = 4; out[out.length] = name; } return out;",
    'const out = []; for (const name in [7, 8]) out[out.length] = name; return out;',
    'for (const name in null) return name; return 5;',
    // Labels
    'let s = 0; outer: for (let i = 0; i < 3; i++) { for (let k = 0; k < 3; k++) { if (k === 1) continue outer; s += 10 * i + k; } } return s;',
    'let s = 0; outer: for (const i of [1, 2, 3]) { for (const k of [1, 2]) { if (i === 2) break outer; s += k; } } return s;',
    'let n = 0; outer: while (n < 5) { do { n++; continue outer; } while (true); } return n;',
    'let n = 0; outer: do { n++; for (;;) continue outer; } while (n < 3); return n;',
    'a: b: for (let i = 0; i < 2; i++) { for (;;) continue a; } return 1;',
    'let a = 1; here: { a = 2; if (a === 2) break here; a = 3; } return a;',
    'let n = 0; here: for (;;) { switch (n) { case 2: break here; default: n++; continue here; } } return n;',
    // `switch`
    ...[0, 1, 2, 3, "'1'", 'NaN'].map((value) => `let log = ''; switch (${value === 'NaN' ? "-'x'" : value}) { case 1: log += 'one '; default: log += 'default '; case 2: log += 'two '; break; case 3: log += 'three'; } return log;`),
    "let log = ''; const at = (value) => { log += value; return value; }; switch (at(2)) { case at(1): default: log += 'd'; case at(2): log += 'x'; case at(3): } return log;",
    'switch (1) {} return 2;',
    'switch (5) { case 1: return 1; } return 2;',
    'let a = 1; switch (a) { case 1: let a = 2; } return a;',
    'switch (1) { case 0: let a = 2; break; case 1: return a; }',
    'switch (1) { case 1: return f(); case 2: function f() { return 7; } }',
    'let s = 0; for (const x of [1, 2, 3]) { switch (x) { case 2: continue; } s += x; } return s;',
    // `throw` and `try`
    'throw 5;',
    'throw { a: 1 };',
    'try { throw 5; } catch (error) { return error + 1; }',
    'try { throw 5; } catch { return 1; }',
    'try { return 1; } catch { return 2; }',
    'try { throw { a: [1, 2] }; } catch ({ a: [, b] }) { return b; }',
    'let a = 1; try { a = 2; throw 1; } catch { a += 10; } finally { a += 100; } return a;',
    'try { throw 1; } finally { return 2; }',
    'try { return 1; } finally { return 2; }',
    'try { throw 1; } catch { throw 2; } finally { return 3; }',
    'try { throw 1; } catch (error) { throw error + 1; }',
    'try { try { throw 1; } finally { throw 2; } } catch (error) { return error; }',
    'let a = 1; const f = () => { try { return a; } finally { a = 2; } }; return [f(), a];',
    'for (const x of [1, 2]) { try { throw x; } finally { continue; } } return 9;',
    'for (;;) { try { return 1; } finally { break; } } return 2;',
    'let n = 0; for (const x of [1, 2, 3]) { try { if (x === 2) continue; n += x; } finally { n += 10; } } return n;',
    'here: { try { throw 1; } finally { break here; } } return 4;',
    'const error = 1; try { throw 2; } catch (error) { { let error = 3; } } return error;',
    // The comma and the empty statement
    'let a = 1; const b = (a++, a++, a); return [a, b];',
    ';; if (true) ; else ; return 1;',
  ],
  (body) => test(`statements: ${body} gives what JavaScript gives`, () => assertLikeJavaScript(body)),
);

void test('statements: f().a += 1 runs f once', () =>
  assertLikeJavaScript('let calls = 0; const o = { a: 1 }; const f = () => { calls += 1; return o; }; f().a += 1; return [calls, o.a];'));

void test('statements: a finally that returns replaces a thrown error', () => assertLikeJavaScript("try { throw 'lost'; } finally { return 'kept'; }"));

void test('statements: a labelled continue goes on with the outer loop', () =>
  assertLikeJavaScript('const out = []; outer: for (let i = 0; i < 3; i++) { for (const k of [0, 1, 2]) { if (k === i) continue outer; out[out.length] = [i, k]; } out[out.length] = i; } return out;'));

void test('statements: a switch falls through, and its default can stand in the middle', () =>
  assertLikeJavaScript("const out = []; for (const x of [1, 2, 3, 4]) { switch (x) { case 1: out[out.length] = 'one'; default: out[out.length] = 'default'; case 3: out[out.length] = 'three'; break; case 4: out[out.length] = 'four'; } } return out;"));

void test.each(
  [
    'while (true) {}',
    'do {} while (true);',
    'for (;;) {}',
    'for (;;) continue;',
    'const list = [1]; for (const x of list) list[list.length] = x;',
    'while (v) {}',
    'for (let i = 0; i < 40; i++) for (let k = 0; k < 40; k++) {}',
    // The app cannot take the end of its path for an error, and no `finally` runs.
    'try { for (;;) {} } catch { return 1; } finally { return 2; }',
  ],
  (body) =>
    test(`statements: ${body} ends its path with the limit of the loops`, async () => {
      const smt = await startSmt();

      const [path] = pathsOf(smt, body, new SymbolicBoolean(smt, smt.bool('v'), undefined));

      assert.equal(path?.ending, 'refuses: a loop ran for more than 1,000 steps');
    }),
);

void test('statements: a loop with exactly 1,000 turns is within the limit', () => assertLikeJavaScript('let n = 0; for (let i = 0; i < 1000; i++) n += i; return n;'));

void test('statements: a loop of code that belongs to no run is refused, because nothing counts its turns', () => {
  assert.throws(() => run('while (true) {}'), new Refusal('code that belongs to no run of a handler runs a loop, and nothing counts its turns (orders.ts:2)'));
});

interface PathsCase {
  readonly body: string;
  readonly endings: readonly string[];
}

// `v` is an unknown whole number.
void test.each(
  [
    { body: "switch (v) { case 1: return 'one'; case 2: return 'two'; default: return 'other'; }", endings: ['returns "one"', 'returns "two"', 'returns "other"'] },
    { body: "switch (1) { case v: return 'same'; } return 'other';", endings: ['returns "same"', 'returns "other"'] },
    { body: "for (let i = 0; i < v; i++) { if (i === 1) return 'many'; } return 'few';", endings: ['returns "many"', 'returns "few"', 'returns "few"'] },
    { body: 'let a = 1; if (v > 5) a = 2; return a;', endings: ['returns 2', 'returns 1'] },
    { body: 'try { if (v > 5) throw 1; return 2; } catch (error) { return error; }', endings: ['returns 1', 'returns 2'] },
    { body: 'let a = v; a++; return a;', endings: ['returns SymbolicInteger (+ v 1)'] },
    { body: 'let a = v; return a++;', endings: ['returns SymbolicInteger v'] },
    { body: 'let a = v; a -= 1; return a;', endings: ['returns SymbolicInteger (- v 1)'] },
    { body: 'throw v;', endings: ['throws SymbolicInteger v'] },
    { body: 'let a = v; a ||= 4; return a;', endings: ['returns SymbolicInteger v', 'returns 4'] },
    { body: 'let a = v; a ??= 4;', endings: ['refuses: the interpreter has no model for "??" on an unknown whole number (orders.ts:2)'] },
    { body: 'for (const x of v) return x;', endings: ['refuses: the interpreter does not go through the elements of an unknown whole number (orders.ts:2)'] },
    { body: 'for (const x of null) return x;', endings: ['refuses: the interpreter does not go through the elements of null (orders.ts:2)'] },
    { body: 'none = 1;', endings: ['refuses: the interpreter does not know the name "none" (orders.ts:2)'] },
    { body: 'undefined = 1;', endings: ['refuses: the interpreter does not know the name "undefined" (orders.ts:2)'] },
    // JavaScript does not load the next ones.
    { body: 'break;', endings: ['refuses: a "break" stands in nothing that it can end (orders.ts:1)'] },
    { body: 'here: { continue here; }', endings: ['refuses: a "continue here" stands in nothing that it can end (orders.ts:1)'] },
  ] satisfies readonly PathsCase[],
  ({ body, endings }: PathsCase) =>
    test(`statements: the paths of ${body}`, async () => {
      const smt = await startSmt();

      const paths = pathsOf(smt, body, new SymbolicInteger(smt, smt.int('v'), undefined));

      assert.deepEqual(paths.map(({ ending }) => ending), endings);
    }),
);

void test.each(['fetch', 'globalThis', 'arguments', 'handler', 'toString'], (name) =>
  test(`interpreter: the name ${name}, which no variable has, is refused with its line`, () => {
    assert.throws(() => run(`return ${name};`), new Refusal(`the interpreter does not know the name "${name}" (orders.ts:2)`));
  }),
);
