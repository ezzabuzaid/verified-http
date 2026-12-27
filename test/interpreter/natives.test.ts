import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { appErrors } from '../../src/check/app-errors.ts';
import { Decisions, Execution, executions } from '../../src/check/execution.ts';
import { Thrown } from '../../src/interpreter/completion.ts';
import { callFunction } from '../../src/interpreter/functions.ts';
import { readHandler } from '../../src/interpreter/reader.ts';
import { startSmt } from '../../src/smt/smt.ts';
import type { Smt } from '../../src/smt/smt.ts';
import { symbolicRecord } from '../../src/symbolic/symbolic.ts';
import { SymbolicBoolean } from '../../src/symbolic/symbolic-boolean.ts';
import { SymbolicDate } from '../../src/symbolic/symbolic-date.ts';
import { SymbolicFloat } from '../../src/symbolic/symbolic-float.ts';
import { SymbolicInteger } from '../../src/symbolic/symbolic-integer.ts';
import { SymbolicString } from '../../src/symbolic/symbolic-string.ts';
import { assertLikeJavaScript } from './javascript.ts';
import { pathsOf } from './paths.ts';

const unknown = {
  integer: (smt: Smt, name = 'v'): unknown => new SymbolicInteger(smt, smt.int(name), undefined),
  decimal: (smt: Smt, name = 'v'): unknown => new SymbolicFloat(smt, smt.float(name), undefined),
  text: (smt: Smt, name = 'v'): unknown => new SymbolicString(smt, smt.string(name), undefined),
  truth: (smt: Smt, name = 'v'): unknown => new SymbolicBoolean(smt, smt.bool(name), undefined),
  date: (smt: Smt, name = 'v'): unknown => new SymbolicDate(smt, smt.int(name), undefined),
  body: (smt: Smt): unknown => symbolicRecord([['size', new SymbolicInteger(smt, smt.int('size'), undefined)]]),
};

void test.each(
  [
    // Syntax around calls
    "const a = 1, b = 'x'; return `${a}-${b}${null}${undefined}${true}${1e21}${-0}`;",
    "let log = ''; const at = (a) => { log += a; return a; }; return [`${at('a')}${at('b')}`, log];",
    "const o = { a: { f: (x) => x + 1 }, n: null }; return [o?.a?.f(1), o.n?.a.b.c, o.missing?.[0], o.n?.(), o.a.g?.(1), o?.['a'].f?.(2)];",
    "let log = ''; const at = (a) => { log += a; return a; }; const o = null; return [o?.a(at('a')), o?.[at('b')], log];",
    'const o = { a: undefined }; return o.a?.b.c.d;',
    'const o = { a: null }; return (o.a?.b).c;',
    'const o = { a: null, b: { c: 1 } }; return o.b?.[o.a?.b ?? "c"];',
    'const o = {}; return o?.a.b;',
    "return ['a'].at(5)?.trim() ?? 'none';",
    "return ' a '?.trim?.();",
    'const { max } = Math; const M = Math; return [max(1, 2), M.min(1, 2), typeof Date, Math.PI, Number.MAX_SAFE_INTEGER, NaN, Infinity];',
    "const Math = { abs: () => 'own' }; return Math.abs(1);",
    // What the callbacks see and change
    'let count = 0; [1, 2, 3].forEach(() => { count += 1; }); return count;',
    'const seen = []; [1, 2].forEach((each) => seen.push(each * 2)); return seen;',
    'return [[1, 2], [3]].map((row) => row.map((each) => each + 1)).flat().reduce((a, b) => a + b, 0);',
    "try { [1, 2].forEach((each) => { if (each === 2) throw 'two'; }); } catch (error) { return error; }",
    'try { [1].map((each) => each.a.b); } catch { return 1; }',
    'const list = [1, 2, 3]; list.forEach((each) => { if (each === 1) list.pop(); }); return list;',
    "const groups = {}; for (const each of ['a', 'b', 'a']) (groups[each] ??= []).push(each); return groups;",
    "return Object.entries({ b: 1, a: 2 }).toSorted(([a], [b]) => (a < b ? -1 : 1)).map(([key, value]) => `${key}=${value}`).join('&');",
  ],
  (body) => test(`natives: ${body} gives what JavaScript gives`, () => assertLikeJavaScript(body)),
);

interface RefusedCase {
  readonly body: string;
  readonly v?: (smt: Smt) => unknown;
  readonly why: string;
}

const noDate = 'the interpreter does not make a date of a text without a time zone';

// Each body stands on line 3 of the file.
void test.each(
  [
    // A function that is not in the table
    { body: 'structuredClone(1);', why: 'the interpreter does not know the name "structuredClone"' },
    { body: "'a'.normalize();", why: 'the interpreter has no model for the property "normalize" of a text' },
    { body: "'a'.localeCompare('b');", why: 'the interpreter has no model for the property "localeCompare" of a text' },
    { body: 'Math.sin(1);', why: 'the interpreter has no model for the property "sin" of Math' },
    { body: 'Object.freeze({});', why: 'the interpreter has no model for the property "freeze" of Object' },
    { body: 'Date();', why: 'the interpreter does not call "Date", which is no function of the app' },
    { v: () => structuredClone, body: 'v(1);', why: 'the interpreter does not call "v", which is no function of the app' },
    { body: 'new Boolean(1);', why: 'the interpreter does not make a new "Boolean"' },
    { body: 'const F = () => 1; new F();', why: 'the interpreter does not make a new "F"' },
    // The ways around the table
    { body: 'Reflect.apply(Math.max, null, [1]);', why: 'the interpreter has no model for the property "apply" of Reflect' },
    { body: 'Reflect.construct(Date, []);', why: 'the interpreter has no model for the property "construct" of Reflect' },
    { body: "Reflect.get({}, 'constructor');", why: 'the interpreter has no model for the property "get" of Reflect' },
    { body: 'Math.max.call(null, 1);', why: 'the interpreter has no model for the property "call" of a function' },
    { body: 'Math.max.apply(null, [1]);', why: 'the interpreter has no model for the property "apply" of a function' },
    { body: 'Math.max.bind(null, 1)();', why: 'the interpreter has no model for the property "bind" of a function' },
    { body: 'const f = (a) => a; f.call(null, 1);', why: 'the interpreter has no model for the property "call" of a function' },
    { body: 'Array.prototype.map;', why: 'the interpreter does not follow the property "prototype", which leads to a class' },
    { body: "[].constructor.constructor('return 1')();", why: 'the interpreter does not follow the property "constructor", which leads to a class' },
    { body: "eval('1');", why: 'the interpreter does not know the name "eval"' },
    { body: "new Function('return 1')();", why: 'the interpreter does not know the name "Function"' },
    { body: 'Math.max = 1;', why: 'the interpreter does not write the property "max" of Math' },
    { body: 'const { [Symbol.iterator]: a } = Math;', why: 'the interpreter does not know the name "Symbol"' },
    // Computing with something that is not plain
    { v: unknown.integer, body: 'JSON.stringify({ a: [v] });', why: 'the interpreter does not call JSON.stringify with a value of the request or of a row' },
    { v: unknown.body, body: 'JSON.stringify(v);', why: 'the interpreter does not call JSON.stringify with a value of the request or of a row' },
    { v: unknown.text, body: "'abc'.includes(v);", why: 'the interpreter does not call String.prototype.includes with a value of the request or of a row' },
    { v: unknown.integer, body: 'new Set([v]);', why: 'the interpreter does not call new Set with a value of the request or of a row' },
    { v: unknown.integer, body: "[1, v].join(',');", why: 'the interpreter does not call Array.prototype.join with a value of the request or of a row' },
    { v: unknown.integer, body: '[v, 1].sort();', why: 'the interpreter does not call Array.prototype.sort with a value of the request or of a row' },
    { body: 'JSON.stringify({ a: () => 1 });', why: 'the interpreter does not call JSON.stringify with a function' },
    { body: "'a'.replace('a', () => 'b');", why: 'the interpreter does not call String.prototype.replace with a function' },
    { body: 'Number({ valueOf: () => 1 });', why: 'the interpreter does not call Number with a function' },
    // The text of a date depends on the time zone, and the words and the stack of an error on the code around it.
    { body: 'String(new Date(5));', why: 'the interpreter does not call String with an object that it cannot look into' },
    { body: "JSON.stringify(new Error('a'), ['stack']);", why: 'the interpreter does not call JSON.stringify with an object that it cannot look into' },
    { body: "new Error('a').stack;", why: 'the interpreter has no model for the property "stack" of an error' },
    { body: 'try { null.a; } catch (error) { return error.message; }', why: 'the interpreter has no model for the property "message" of an object of a class' },
    // Moving
    { v: unknown.integer, body: '[1].at(v);', why: 'the interpreter does not call Array.prototype.at with a value of the request or of a row' },
    { v: unknown.integer, body: '[1].fill(9, v);', why: 'the interpreter does not call Array.prototype.fill with a value of the request or of a row' },
    { v: unknown.integer, body: 'Object.fromEntries([[v, 1]]);', why: 'the interpreter does not call Object.fromEntries with a value of the request or of a row' },
    { v: unknown.body, body: 'Object.keys(v);', why: 'the interpreter does not call Object.keys with a value of the request or of a row' },
    { v: unknown.body, body: 'Object.assign({}, v);', why: 'the interpreter does not call Object.assign with a value of the request or of a row' },
    { v: () => Object.defineProperty({}, 'a', { get: () => 1, enumerable: true }), body: 'Object.values(v);', why: 'the interpreter does not call Object.values with a function' },
    // Something that is older than the run
    { v: () => [1], body: 'v.push(2);', why: 'the interpreter does not change an object that the handler did not make' },
    { v: () => [2, 1], body: 'v.sort((a, b) => a - b);', why: 'the interpreter does not change an object that the handler did not make' },
    { v: () => ({}), body: 'Object.assign(v, { a: 1 });', why: 'the interpreter does not change an object that the handler did not make' },
    { v: () => new Map(), body: "v.set('a', 1);", why: 'the interpreter does not change an object that the handler did not make' },
    { v: () => new Date(5), body: 'v.setTime(1);', why: 'the interpreter does not change an object that the handler did not make' },
    { v: () => [[1]], body: 'v.at(0).push(2);', why: 'the interpreter does not change an object that the handler did not make' },
    { v: () => [[1]], body: 'v.find(() => true).push(2);', why: 'the interpreter does not change an object that the handler did not make' },
    { v: () => new Map([['a', [1]]]), body: "v.get('a').push(2);", why: 'the interpreter does not change an object that the handler did not make' },
    // Callbacks
    { body: '[1].filter(Boolean);', why: 'the interpreter does not call Array.prototype.filter with a callback that is no function of the app' },
    { body: "['1'].map(Number);", why: 'the interpreter does not call Array.prototype.map with a callback that is no function of the app' },
    { body: '[1].map(Math.random);', why: 'the interpreter does not call Array.prototype.map with a callback that is no function of the app' },
    { body: '[2, 1].sort(Math.max);', why: 'the interpreter does not call Array.prototype.sort with a callback that is no function of the app' },
    { v: unknown.integer, body: '[1].map(v);', why: 'the interpreter does not call Array.prototype.map with a callback that is no function of the app' },
    ...[
      { result: '({})', kind: 'an object' },
      { result: '({ valueOf: () => -1 })', kind: 'an object' },
      { result: '(() => 1)', kind: 'a function' },
      { result: 'true', kind: 'a boolean' },
      { result: "'1'", kind: 'a text' },
      { result: 'undefined', kind: 'undefined' },
    ].flatMap(({ result, kind }) => ['sort', 'toSorted'].map((name) => ({ body: `[2, 1].${name}(() => ${result});`, why: `the comparer of Array.prototype.${name} must give a number, and it gives ${kind}` }))),
    { v: unknown.date, body: '[2, 1].sort(() => v);', why: 'the comparer of Array.prototype.sort must give a number, and it gives an unknown date' },
    // Unknown values without a model
    { v: unknown.text, body: 'v.toUpperCase();', why: 'the interpreter has no model for the property "toUpperCase" of an unknown text' },
    { v: unknown.integer, body: 'v.toString();', why: 'the interpreter has no model for the property "toString" of an unknown whole number' },
    { v: unknown.date, body: 'v.getUTCMonth();', why: 'the interpreter has no model for the property "getUTCMonth" of an unknown date' },
    { v: unknown.date, body: 'v.setTime(1);', why: 'the interpreter has no model for the property "setTime" of an unknown date' },
    { v: unknown.text, body: 'Number(v);', why: 'the interpreter does not call Number with a value of the request or of a row' },
    { v: unknown.integer, body: 'String(v);', why: 'the interpreter does not call String with a value of the request or of a row' },
    { v: unknown.decimal, body: 'Math.abs(v);', why: 'the interpreter does not call Math.abs with a value of the request or of a row' },
    { v: unknown.date, body: '[new Date(5)].includes(v);', why: 'the interpreter does not call Array.prototype.includes with a value of the request or of a row' },
    { v: unknown.decimal, body: '[v].includes(v);', why: 'the interpreter does not call Array.prototype.includes with a value of the request or of a row' },
    { v: unknown.decimal, body: '[1, NaN].includes(v);', why: 'the interpreter does not call Array.prototype.includes with a value of the request or of a row' },
    { v: unknown.decimal, body: 'new Set([1, NaN]).has(v);', why: 'the interpreter does not call Set.prototype.has with a value of the request or of a row' },
    { v: unknown.integer, body: '[1, 2].includes(v, 1);', why: 'the interpreter does not call Array.prototype.includes with a value of the request or of a row' },
    { v: unknown.integer, body: '[1, null].includes(v);', why: 'the interpreter does not call Array.prototype.includes with a value of the request or of a row' },
    { v: unknown.integer, body: 'v?.a;', why: 'the interpreter has no model for "?." on an unknown whole number' },
    { v: unknown.body, body: 'v.size?.a;', why: 'the interpreter has no model for "?." on an unknown whole number' },
    { v: unknown.text, body: 'return `a${v}`;', why: 'the interpreter has no model for "+" between a text and an unknown text' },
    { body: 'return `${new Date(5)}`;', why: 'the interpreter has no model for "+" between a text and a known date' },
    { body: 'return `${{}}`;', why: 'the interpreter has no model for "+" between a text and an object' },
    // Time
    { body: "new Date('2026-12-27T00:00');", why: noDate },
    { body: "new Date('2026-12-27T00:00:00.123');", why: noDate },
    { body: "new Date('Dec 27, 2026');", why: noDate },
    { body: "new Date('2026-1-5');", why: noDate },
    { body: "new Date('27.12.2026');", why: noDate },
    { v: unknown.text, body: 'new Date(v);', why: 'the interpreter does not make a date of an unknown text' },
    { v: unknown.decimal, body: 'new Date(v);', why: 'the interpreter does not make a date of an unknown decimal number' },
    { body: 'new Date([5]);', why: 'the interpreter does not make a date of an object' },
    { body: 'new Date(2026, 0, 1);', why: 'the interpreter does not make a date of a year and a month, which are in the time zone of the machine' },
    ...['getMonth', 'getHours', 'getDate', 'getDay', 'getFullYear', 'getTimezoneOffset', 'toString', 'toLocaleString', 'toLocaleDateString', 'toDateString', 'setHours'].map((name) => ({
      body: `new Date(5).${name}();`,
      why: `the interpreter has no model for the property "${name}" of an object of a class`,
    })),
    { body: 'performance.now();', why: 'the interpreter does not know the name "performance"' },
    { body: "Date.parse('2026-12-27');", why: 'the interpreter has no model for the property "parse" of Date' },
    { body: 'crypto.getRandomValues([]);', why: 'the interpreter has no model for the property "getRandomValues" of crypto' },
    { body: 'const { randomUUID } = crypto; randomUUID();', why: 'the interpreter does not call crypto.randomUUID without its object' },
    // Too large
    { body: 'Array(20000);', why: 'the interpreter does not call Array with so many parts' },
    { body: 'Array.from({ length: 1e9 });', why: 'the interpreter does not call Array.from with so many parts' },
    { body: "'ab'.repeat(1e8);", why: 'the result of String.prototype.repeat is too large for the interpreter' },
    { body: 'let list = [1, 1]; for (let i = 0; i < 60; i++) list = [list, list]; list.flat(Infinity);', why: 'the interpreter does not call Array.prototype.flat with so many parts' },
    { body: 'let list = [1, 1]; for (let i = 0; i < 60; i++) list = [list, list]; JSON.stringify(list);', why: 'the interpreter does not call JSON.stringify with so many parts' },
  ] satisfies readonly RefusedCase[],
  ({ v, body, why }: RefusedCase) =>
    test(`natives: ${body} is refused: ${why}`, async () => {
      const smt = await startSmt();

      const [path] = pathsOf(smt, `\n${body}`, v?.(smt));

      assert.equal(path?.ending, `refuses: ${why} (orders.ts:3)`);
    }),
);

interface PathsCase {
  readonly v: (smt: Smt, name?: string) => unknown;
  readonly body: string;
  readonly paths: readonly string[];
}

// Each path is its conditions and its end.
void test.each(
  [
    // The answers of a callback
    { v: unknown.integer, body: 'return [v, w].filter((each) => each > 2).length;', paths: ['(> v 2) & (> w 2): returns 2', '(> v 2) & (not (> w 2)): returns 1', '(not (> v 2)) & (> w 2): returns 1', '(not (> v 2)) & (not (> w 2)): returns 0'] },
    { v: unknown.integer, body: 'return [v, w].some((each) => each > 2);', paths: ['(> v 2): returns true', '(not (> v 2)) & (> w 2): returns true', '(not (> v 2)) & (not (> w 2)): returns false'] },
    { v: unknown.integer, body: 'return [1, 2].find((each) => each === v);', paths: ['(= 1 v): returns 1', '(not (= 1 v)) & (= 2 v): returns 2', '(not (= 1 v)) & (not (= 2 v)): returns undefined'] },
    { v: unknown.integer, body: 'return [1, 2].every((each) => v);', paths: ['(distinct v 0) & (distinct v 0): returns true', '(distinct v 0) & (not (distinct v 0)): returns false', '(not (distinct v 0)): returns false'] },
    { v: unknown.integer, body: 'return [1, 2].sort(() => v)[0];', paths: ['(< v 0): returns 2', '(not (< v 0)) & (> v 0): returns 1', '(not (< v 0)) & (not (> v 0)): returns 1'] },
    // What a callback gives on, nobody asks
    { v: unknown.integer, body: 'return [v].map((each) => each)[0];', paths: [': returns SymbolicInteger v'] },
    { v: unknown.integer, body: 'return [v].flatMap((each) => [each, each])[1];', paths: [': returns SymbolicInteger v'] },
    { v: unknown.truth, body: 'let last; [1].forEach(() => { last = v; return v; }); return last;', paths: [': returns SymbolicBoolean v'] },
    { v: unknown.decimal, body: 'return [v, w].reduce((a, b) => b);', paths: [': returns SymbolicFloat w'] },
    // Moving
    { v: unknown.text, body: 'const list = []; list.push(v); list.unshift(1); return list.pop();', paths: [': returns SymbolicString v'] },
    { v: unknown.text, body: "return Object.fromEntries(Object.entries({ a: v })).a;", paths: [': returns SymbolicString v'] },
    { v: unknown.text, body: 'return Object.assign({}, { a: v }).a;', paths: [': returns SymbolicString v'] },
    { v: unknown.text, body: "return new Error('a', { cause: v }).cause;", paths: [': returns SymbolicString v'] },
    { v: unknown.text, body: 'for (const [, each] of [v].entries()) return each;', paths: [': returns SymbolicString v'] },
    // Models
    { v: unknown.integer, body: 'return Boolean(v);', paths: [': returns SymbolicBoolean (distinct v 0)'] },
    { v: unknown.truth, body: 'return Boolean(v);', paths: [': returns SymbolicBoolean v'] },
    { v: unknown.date, body: 'return Boolean(v);', paths: [': returns true'] },
    { v: unknown.body, body: 'return Boolean(v);', paths: [': returns true'] },
    { v: unknown.integer, body: 'return Number(v);', paths: [': returns SymbolicInteger v'] },
    { v: unknown.decimal, body: 'return Number(v);', paths: [': returns SymbolicFloat v'] },
    { v: unknown.date, body: 'return Number(v);', paths: [': returns SymbolicInteger v'] },
    { v: unknown.text, body: 'return String(v);', paths: [': returns SymbolicString v'] },
    { v: unknown.integer, body: 'return Math.abs(v);', paths: ['(< v 0): returns SymbolicInteger (- 0 v)', '(not (< v 0)): returns SymbolicInteger v'] },
    { v: unknown.integer, body: 'return [1, 2].includes(v);', paths: [': returns SymbolicBoolean (or (= 1 v) (= 2 v))'] },
    { v: unknown.integer, body: "return ['1', 2].includes(v);", paths: [': returns SymbolicBoolean (= 2 v)'] },
    { v: unknown.integer, body: 'return [].includes(v);', paths: [': returns false'] },
    { v: unknown.integer, body: 'return [v].includes(1);', paths: [': returns SymbolicBoolean (= v 1)'] },
    { v: unknown.integer, body: 'return [v, 1].includes(1);', paths: [': returns true'] },
    { v: unknown.integer, body: 'return new Set([1, 2]).has(v);', paths: [': returns SymbolicBoolean (or (= 1 v) (= 2 v))'] },
    { v: unknown.date, body: 'return v.getTime();', paths: [': returns SymbolicInteger v'] },
    { v: unknown.date, body: 'return v.valueOf();', paths: [': returns SymbolicInteger v'] },
    { v: unknown.date, body: 'return new Date(v).getTime();', paths: [': returns SymbolicInteger v'] },
    { v: unknown.text, body: 'return [v.valueOf(), v.toString()][1];', paths: [': returns SymbolicString v'] },
    { v: unknown.integer, body: 'return v.valueOf();', paths: [': returns SymbolicInteger v'] },
    // The log reads nothing
    ...['debug', 'error', 'info', 'log', 'warn'].map((name) => ({ v: unknown.text, body: `return console.${name}('order', v, { v });`, paths: [': returns undefined'] })),
    { v: unknown.text, body: 'let n = 0; console.log((n += 1)); return n;', paths: [': returns 1'] },
  ] satisfies readonly PathsCase[],
  ({ v, body, paths }: PathsCase) =>
    test(`natives: ${body} gives ${paths.length} paths`, async () => {
      const smt = await startSmt();

      const found = pathsOf(smt, body, v(smt), v(smt, 'w'));

      assert.deepEqual(found.map(({ conditions, ending }) => `${conditions.map((each) => each.replace(/\s+/g, ' ')).join(' & ')}: ${ending}`), paths);
    }),
);

void test('natives: Date.now() twice gives two moments that the path does not relate', async () => {
  const smt = await startSmt();

  const paths = pathsOf(smt, 'const first = Date.now(); const second = Date.now(); if (first === second) return 1; return second - first;', undefined);

  assert.equal(paths.length, 2);
  // The first moment is the clock of the run, which the prover knows by its name.
  assert.match(paths[1]?.ending ?? '', /^returns SymbolicInteger \(- \|now#\d+\| now\)$/);
  // Each condition but the question itself is about one moment alone.
  const related = paths[1]?.conditions.filter((each) => /\bnow(?!#)/.test(each) && /now#/.test(each));
  assert.equal(related?.length, 1);
});

void test('natives: new Date() is the clock of the run, and Date.now() after it another moment', async () => {
  const smt = await startSmt();

  const [path] = pathsOf(smt, 'const made = new Date(); return Date.now() - made.getTime();', undefined);

  assert.match(path?.ending ?? '', /^returns SymbolicInteger \(- \|now#\d+\| now\)$/);
});

void test('natives: a date of an unknown number asks the proof to show that a date can hold it', async () => {
  const smt = await startSmt();

  const [path] = pathsOf(smt, 'return new Date(v).getTime();', unknown.integer(smt));

  assert.deepEqual(path?.obligations, ['a date can hold the moment (8.64e15 milliseconds before or after 1970)']);
  assert.equal(path?.ending, 'returns SymbolicInteger v');
});

void test('natives: Math.random() is from 0 up to but not 1, and another number each time', async () => {
  const smt = await startSmt();

  const [path] = pathsOf(smt, 'const first = Math.random(); return [first, Math.random()].at(1);', undefined);

  assert.equal(path?.conditions.length, 4);
  assert.match(path?.ending ?? '', /^returns SymbolicFloat \|random#\d+\|$/);
});

void test('natives: crypto.randomUUID() equals no earlier one', async () => {
  const smt = await startSmt();

  const paths = pathsOf(smt, 'const first = crypto.randomUUID(); const second = crypto.randomUUID(); return first === second;', undefined);
  const conditions = paths[0]?.conditions.map((each) => each.replace(/\|(\w+)#\d+\|/g, '$1#').replace(/\s+/g, ' '));

  assert.deepEqual(conditions, ['(not (= id# ""))', '(not (= id# ""))', '(not (= id# id#))']);
});

void test.each(
  ['Date.now()', 'new Date()', 'Math.random()', 'crypto.randomUUID()'],
  (code) =>
    test(`natives: ${code} is refused in code that belongs to no run of a handler`, () => {
      const handler = readHandler(`export default async function handler() { ${code}; }`, 'orders.ts');

      assert.throws(() => callFunction(handler, []), /code that belongs to no run of a handler asks for a value that changes each time \(orders\.ts:1\)/);
    }),
);

void test('natives: the text of a date with a zone is the same moment in each time zone', async () => {
  const home = process.env['TZ'];
  try {
    for (const zone of ['Asia/Amman', 'America/New_York']) {
      process.env['TZ'] = zone;
      await assertLikeJavaScript("return ['2026-12-27', '2026-12-27T00:00Z', '2026-12-27T00:00:00.000-05:00'].map((text) => new Date(text).toISOString());");
    }
  } finally {
    if (home === undefined) delete process.env['TZ'];
    else process.env['TZ'] = home;
  }
});

void test('natives: a fault inside a callback is no error that the app can catch', async () => {
  const smt = await startSmt();

  const [path] = pathsOf(smt, 'try { [1].forEach(() => { v.missing; }); } catch { return 1; } finally { return 2; }', unknown.integer(smt));

  assert.equal(path?.ending, 'refuses: the interpreter has no model for the property "missing" of an unknown whole number (orders.ts:2)');
});

void test.each(
  [
    { body: "throw new Error('no');", isMeant: true },
    { body: "throw TypeError('no');", isMeant: true },
    { body: "JSON.parse('{');", isMeant: false },
    { body: "try { JSON.parse('{'); } catch (error) { throw error; }", isMeant: false },
  ],
  ({ body, isMeant }) =>
    test(`natives: the error of ${body} is ${isMeant ? 'the intent' : 'no intent'} of the app`, async () => {
      const smt = await startSmt();
      const handler = readHandler(`export default async function handler() {\n${body}\n}`, 'orders.ts');
      const execution = new Execution(smt, new Decisions(), smt.int('now'));

      const isMeantError = (error: unknown): boolean => error instanceof Thrown && appErrors.has(error.value) === isMeant;

      assert.throws(() => executions.run(execution, () => callFunction(handler, [])), isMeantError);
    }),
);

void test('natives: a filter may not read the clock, because the check runs it once for all rows', async () => {
  const smt = await startSmt();
  const handler = readHandler('export default async function handler() { return Date.now(); }', 'orders.ts');
  const execution = new Execution(smt, new Decisions(), smt.int('now'));

  const inFilter = (): unknown => executions.run(execution, () => execution.open('a filter').plainly(smt.truth(true), () => callFunction(handler, [])));

  assert.throws(inFilter, /^Error: a filter asks for a value that changes each time, and the check runs it once for all rows \(orders\.ts:1\)$/);
});

void test('natives: the calls of a callback count for the limit of the run', async () => {
  const smt = await startSmt();

  const [path] = pathsOf(smt, 'Array(5000).fill(0).forEach(() => {});', undefined);

  assert.match(path?.ending ?? '', /^refuses: the app called its functions more than 1,000 times/);
});
