import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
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

void test.each(
  [
    'return [];',
    'return [1, [2, 3], { a: 4 }];',
    "return { a: 1, 'b c': 2, 3: 'three', 1.50: 'number' };",
    "const a = 1; const k = 'b'; return { a, [k + 1]: 2, [3]: 3, [null]: 4, [true]: 5 };",
    // A name that comes twice keeps its first place.
    'return { a: 1, b: 2, a: 3 };',
    "let log = ''; const o = { [(log += 'a')]: (log += 'b'), [(log += 'c')]: 1 }; return [log, o];",
    'const o = { a: { b: [1, { c: 5 }] } }; return o.a.b[1].c;',
    "const o = { a: 1 }; const k = 'a'; return [o[k], o['a'], o.b, o[undefined], o[1]];",
    'const o = { 1: 2, null: 3 }; return [o[1], o["1"], o[null], o[1.0]];',
    'const list = [1, 2]; return [list[0], list["1"], list[2], list[-1], list["01"], list.length, list.a];',
    "return ['abc'.length, 'abc'[1], 'abc'[3], 'abc'['-1'], ''.length, 'a\\u{1f600}'.length, 'a\\u{1f600}'[1], 'abc'.missing];",
    'return [(1).a, true.a];',
    'const o = {}; o.a = 1; o["b"] = 2; o[3] = 4; return o;',
    'const o = { toString: 5 }; o.valueOf = 6; return [o.toString, o.valueOf];',
    'const list = [1]; list[1] = 2; list[list.length] = 3; list[0] = 9; return list;',
    'const list = [1, 2, 3]; list.length = 1; list[1] = 7; return [list, list.length];',
    'const a = { n: 1 }; const b = a; b.n = 2; return [a.n, a === b, a === { n: 2 }];',
    'const o = { a: 1, b: 2 }; const r = delete o.a; o.a = 3; return [r, o, delete o.none];',
    "const o = { a: 1, b: undefined }; return ['a' in o, 'b' in o, 'c' in o, 0 in [5], 1 in [5], 'length' in []];",
    'const o = { a: undefined, ...{ b: 1, c: 2 }, b: 3 }; return o;',
    'return { ...null, ...undefined, ...false, ...5, a: 1 };',
    "return [...[1, 2], 3, ...'a\\u{1f600}'];",
    'const inner = [1]; const copy = [...inner]; copy[0] = 2; return [inner, copy];',
    'const inner = { a: 1 }; const copy = { ...inner }; copy.a = 2; return [inner, copy];',
    // An error of JavaScript.
    'return null.a;',
    'return v.a.b;',
    "return undefined['a'];",
    'v.a = 1;',
    "let log = ''; try { null.a = (log += 'right'); } catch { return log; }",
    "let log = ''; try { null.a += (log += 'right'); } catch { return log; }",
    "let log = ''; try { null[(log += 'name')]; } catch { return log; }",
    'delete v.a;',
  ],
  (body) => test(`properties: ${body} gives what JavaScript gives`, () => assertLikeJavaScript(body)),
);

const unknown = {
  integer: (smt: Smt): unknown => new SymbolicInteger(smt, smt.int('v'), undefined),
  decimal: (smt: Smt): unknown => new SymbolicFloat(smt, smt.float('v'), undefined),
  text: (smt: Smt): unknown => new SymbolicString(smt, smt.string('v'), undefined),
  truth: (smt: Smt): unknown => new SymbolicBoolean(smt, smt.bool('v'), undefined),
  date: (smt: Smt): unknown => new SymbolicDate(smt, smt.int('v'), undefined),
  body: (smt: Smt): unknown => symbolicRecord([['amount', new SymbolicInteger(smt, smt.int('amount'), undefined)], ['size', new SymbolicInteger(smt, smt.int('size'), undefined)]]),
};

interface RefusedCase {
  readonly body: string;
  readonly v?: (smt: Smt) => unknown;
  readonly why: string;
}

class Order {
  total = 1;
}

const withGetter = Object.defineProperty({}, 'a', { get: () => 1, enumerable: true });

// Each body stands on line 3 of the file.
void test.each(
  [
    // An unknown value has no property that its class models.
    { v: unknown.text, body: 'return v.length;', why: 'the interpreter has no model for the property "length" of an unknown text' },
    { v: unknown.text, body: 'return v[0];', why: 'the interpreter has no model for the property "0" of an unknown text' },
    { v: unknown.integer, body: 'return v.missing;', why: 'the interpreter has no model for the property "missing" of an unknown whole number' },
    { v: unknown.integer, body: 'return v.term;', why: 'the interpreter has no model for the property "term" of an unknown whole number' },
    { v: unknown.decimal, body: 'return v.toFixed;', why: 'the interpreter has no model for the property "toFixed" of an unknown decimal number' },
    { v: unknown.truth, body: 'return v.oneWay;', why: 'the interpreter has no model for the property "oneWay" of an unknown boolean' },
    { v: unknown.date, body: 'return v.getTime;', why: 'the interpreter has no model for the property "getTime" of an unknown date' },
    { v: unknown.integer, body: 'v.extra = 1;', why: 'the interpreter does not write the property "extra" of an unknown whole number' },
    { v: unknown.text, body: 'delete v.a;', why: 'the interpreter does not delete the property "a" of an unknown text' },
    { v: unknown.text, body: 'return { ...v };', why: 'the interpreter does not spread an unknown text into an object' },
    { v: unknown.text, body: 'return [...v];', why: 'the interpreter does not go through the elements of an unknown text' },
    // An unknown name.
    { v: unknown.text, body: 'return ({ a: 1 })[v];', why: 'the interpreter has no model for a property whose name is an unknown text' },
    { v: unknown.integer, body: 'return [1][v];', why: 'the interpreter has no model for a property whose name is an unknown whole number' },
    { v: unknown.text, body: 'const o = {}; o[v] = 1;', why: 'the interpreter has no model for a property whose name is an unknown text' },
    { v: unknown.text, body: 'const o = {}; delete o[v];', why: 'the interpreter has no model for a property whose name is an unknown text' },
    { v: unknown.text, body: 'return v in {};', why: 'the interpreter has no model for a property whose name is an unknown text' },
    { v: unknown.text, body: 'return { [v]: 1 };', why: 'the interpreter has no model for a property whose name is an unknown text' },
    { body: 'return ({})[{}];', why: 'the interpreter has no model for a property whose name is an object' },
    { v: () => Symbol('a'), body: 'return ({})[v];', why: 'the interpreter has no model for a property whose name is a symbol' },
    // The names of a row or a body are not known: a request can leave a field out.
    { v: unknown.body, body: "return 'size' in v;", why: 'the interpreter does not ask which names a row or a body has' },
    { v: unknown.body, body: 'for (const name in v) return name;', why: 'the interpreter does not ask which names a row or a body has' },
    { v: unknown.body, body: 'const { amount, ...rest } = v; return rest;', why: 'the interpreter does not ask which names a row or a body has' },
    { v: unknown.body, body: 'const { size = 10 } = v; return size;', why: 'the interpreter does not ask which names a row or a body has' },
    { v: unknown.body, body: 'let size; ({ size = 10 } = v); return size;', why: 'the interpreter does not ask which names a row or a body has' },
    { v: unknown.body, body: 'const f = ({ size = 10 }) => size; return f(v);', why: 'the interpreter does not ask which names a row or a body has' },
    { v: unknown.body, body: 'return { ...v };', why: 'the interpreter does not ask which names a row or a body has' },
    { v: unknown.body, body: 'delete v.size;', why: 'the interpreter does not delete the property "size" of a row or a body' },
    { v: unknown.body, body: 'v.size = 1;', why: 'the interpreter does not write the property "size" of a row or a body' },
    { v: unknown.body, body: 'return v.other;', why: 'the interpreter has no model for the property "other" of a row or a body' },
    { v: unknown.body, body: 'return v.toString;', why: 'the interpreter has no model for the property "toString" of a row or a body' },
    { v: unknown.body, body: 'return [...v];', why: 'the interpreter does not go through the elements of a row or a body' },
    // What reaches a prototype.
    ...['__proto__', 'constructor', 'prototype'].flatMap((name) => [
      { body: `return ({}).${name};`, why: `the interpreter does not follow the property "${name}", which leads to a class` },
      { body: `return ({})['${name}'];`, why: `the interpreter does not follow the property "${name}", which leads to a class` },
      { body: `({}).${name} = 1;`, why: `the interpreter does not follow the property "${name}", which leads to a class` },
      { body: `return { ${name}: 1 };`, why: `the interpreter does not follow the property "${name}", which leads to a class` },
      { body: `const { ${name}: a } = {};`, why: `the interpreter does not follow the property "${name}", which leads to a class` },
      { body: `return '${name}' in {};`, why: `the interpreter does not follow the property "${name}", which leads to a class` },
    ]),
    { body: 'return ({}).toString;', why: 'the interpreter has no model for the property "toString" of an object' },
    { body: 'return [].map;', why: 'the interpreter has no model for the property "map" of a list' },
    { body: "return 'a'.trim;", why: 'the interpreter has no model for the property "trim" of a text' },
    { body: 'return (5).toFixed;', why: 'the interpreter has no model for the property "toFixed" of the number 5' },
    { body: "return 'map' in [];", why: 'the interpreter has no model for the property "map" of a list' },
    { body: 'const f = () => 1; return f.name;', why: 'the interpreter has no model for the property "name" of a function' },
    // Objects that are not a plain list or object.
    { v: () => new Order(), body: 'return v.total;', why: 'the interpreter has no model for the property "total" of an object of a class' },
    { v: () => new Map(), body: 'return v.get;', why: 'the interpreter has no model for the property "get" of a map' },
    { v: () => new WeakMap(), body: 'return v.get;', why: 'the interpreter has no model for the property "get" of an object of a class' },
    { v: () => Object.create({ a: 1 }), body: 'return v.a;', why: 'the interpreter has no model for the property "a" of an object of a class' },
    { v: () => new Proxy({ a: 1 }, {}), body: 'return v.a;', why: 'the interpreter has no model for the property "a" of an object of a class' },
    { v: () => new Error('no'), body: 'return v.message;', why: 'the interpreter has no model for the property "message" of an object of a class' },
    { v: () => withGetter, body: 'return v.a;', why: 'the interpreter has no model for the property "a" of an object, which is a getter or a setter' },
    { v: () => withGetter, body: 'return { ...v };', why: 'the interpreter has no model for the property "a" of an object, which is a getter or a setter' },
    // An object that is older than the run belongs to more than one request.
    { v: () => ({ a: 1 }), body: 'v.a = 2;', why: 'the interpreter does not change an object that the handler did not make' },
    { v: () => [1], body: 'v[0] = 2;', why: 'the interpreter does not change an object that the handler did not make' },
    { v: () => ({ a: 1 }), body: 'delete v.a;', why: 'the interpreter does not change an object that the handler did not make' },
    // Lists have no holes and no names.
    { body: 'const list = []; list[1] = 1;', why: 'the interpreter does not write the property "1" of a list with 0 elements' },
    { body: 'const list = [1]; list.length = 2;', why: 'the interpreter does not give a list with 1 elements the length the number 2' },
    { v: unknown.integer, body: 'const list = [1]; list.length = v;', why: 'the interpreter does not give a list with 1 elements the length an unknown whole number' },
    { body: 'const list = [1]; list.a = 2;', why: 'the interpreter does not write the property "a" of a list with 1 elements' },
    { body: 'const list = [1]; delete list[0];', why: 'the interpreter does not delete the property "0" of a list' },
    { body: "'a'.b = 1;", why: 'the interpreter does not write the property "b" of a text' },
    { body: "return 'a' in 'abc';", why: 'the interpreter does not ask which names a text has' },
    { body: "return { ...'abc' };", why: 'the interpreter does not spread a text into an object' },
    { body: 'return [...5];', why: 'the interpreter does not go through the elements of the number 5' },
    { body: 'let list = [1]; for (let i = 0; i < 20; i++) list = [...list, ...list];', why: 'the interpreter does not make a list of more than 10,000 elements' },
    { body: "let text = 'a'; for (let i = 0; i < 40; i++) text += text;", why: 'the interpreter has no model for "+" between a text and a text' },
  ] satisfies readonly RefusedCase[],
  ({ v, body, why }: RefusedCase) =>
    test(`properties: ${body} is refused: ${why}`, async () => {
      const smt = await startSmt();

      const [path] = pathsOf(smt, `\n${body}`, v?.(smt));

      assert.equal(path?.ending, `refuses: ${why} (orders.ts:3)`);
    }),
);

void test.each(['return v.amount;', "return v['amount'];", 'const { amount } = v; return amount;', "const { ['amount']: a } = v; return a;", 'const f = ({ amount }) => amount; return f(v);'], (body) =>
  test(`properties: a declared field of a body by a known name is followed: ${body}`, async () => {
    const smt = await startSmt();

    const paths = pathsOf(smt, body, unknown.body(smt));

    assert.deepEqual(paths, [{ conditions: [], obligations: [], ending: 'returns SymbolicInteger amount' }]);
  }),
);

void test('properties: two fields of a body that are read in one condition give no decision', async () => {
  const smt = await startSmt();

  const paths = pathsOf(smt, 'return v.amount > 1 && v.size > 2;', unknown.body(smt));

  assert.deepEqual(paths.map(({ conditions }) => conditions), [[]]);
});

void test('properties: a read that throws on the right side of && throws only on the path where JavaScript runs it', async () => {
  const smt = await startSmt();

  const paths = pathsOf(smt, 'return v && w.a;', unknown.truth(smt), null);

  assert.deepEqual(paths.map(({ ending }) => ending), ["throws TypeError: Cannot read properties of null (reading 'a')", 'returns false']);
});
