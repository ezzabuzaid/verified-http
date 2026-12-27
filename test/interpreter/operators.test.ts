import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { executions } from '../../src/check/execution.ts';
import { Refusal } from '../../src/check/refusal.ts';
import { readHandler } from '../../src/interpreter/reader.ts';
import { callFunction } from '../../src/interpreter/statements.ts';
import { startSmt } from '../../src/smt/smt.ts';
import type { BoolTerm, Smt, Term } from '../../src/smt/smt.ts';
import { symbolicRecord } from '../../src/symbolic/symbolic.ts';
import type { Symbolic } from '../../src/symbolic/symbolic.ts';
import { SymbolicBoolean } from '../../src/symbolic/symbolic-boolean.ts';
import { SymbolicDate } from '../../src/symbolic/symbolic-date.ts';
import { SymbolicFloat } from '../../src/symbolic/symbolic-float.ts';
import { SymbolicInteger } from '../../src/symbolic/symbolic-integer.ts';
import { SymbolicString } from '../../src/symbolic/symbolic-string.ts';
import { pathsOf, show } from './paths.ts';

const plainValues = [0, -0, 1, -3, 7, 1.5, NaN, Infinity, 2 ** 53, '', '5', ' 7 ', 'a', 'b', true, false, null, undefined];

const binaryOperators = ['+', '-', '*', '/', '%', '<', '<=', '>', '>=', '===', '!==', '==', '!=', '&&', '||', '??'];

// JavaScript itself gives each expected value, for the same text and the same two values.
void test.each(
  [
    ...binaryOperators.map((operator) => `return v ${operator} w;`),
    ...['-', '+', '!', '!!', 'typeof ', 'void '].map((operator) => `return ${operator}v;`),
    "return v ? w : 'no';",
    'if (v) return w;',
    'if (v) return 1; else return w;',
    'if (v) { if (w) return 1; } else if (w) return 2; else { return 3; } return 4;',
    'return 1 + v * 2 - w;',
    'return (1 + v) * 2;',
    'return -v - -w;',
    'return !v === w;',
    'return v && w || 1;',
    'return v || w && 1;',
    'return (v ?? 1) || w;',
    'return v < w ? v : w;',
    "return typeof v === 'number' && v > 1;",
    'const a = v && w; return a;',
  ],
  (body) =>
    test(`operators: ${body} gives what JavaScript gives on plain values`, () => {
      const javaScript = new Function('v', 'w', body);
      const handler = readHandler(`export default async function handler(v: any, w: any) {\n${body}\n}`, 'orders.ts');
      const differences: string[] = [];

      for (const v of plainValues) {
        for (const w of plainValues) {
          const expected: unknown = javaScript(v, w);
          const found = callFunction(handler, [v, w]);
          if (!Object.is(found, expected)) differences.push(`v=${show(v)}, w=${show(w)}: ${show(found)} for ${show(expected)}`);
        }
      }

      assert.deepEqual(differences, []);
    }),
);

const unknowns = {
  integer: (smt: Smt, name: string): SymbolicInteger => new SymbolicInteger(smt, smt.int(name), undefined),
  decimal: (smt: Smt, name: string): SymbolicFloat => new SymbolicFloat(smt, smt.float(name), undefined),
  text: (smt: Smt, name: string): SymbolicString => new SymbolicString(smt, smt.string(name), undefined),
  truth: (smt: Smt, name: string): SymbolicBoolean => new SymbolicBoolean(smt, smt.bool(name), undefined),
  date: (smt: Smt, name: string): SymbolicDate => new SymbolicDate(smt, smt.int(name), undefined),
} satisfies Record<string, (smt: Smt, name: string) => Symbolic>;
type KindName = keyof typeof unknowns;

interface TermCase {
  readonly kind: KindName;
  readonly body: string;
  readonly result: 'SymbolicInteger' | 'SymbolicFloat' | 'SymbolicBoolean';
  term(smt: Smt): Term;
}

const [v, w] = ['v', 'w'];

void test.each(
  [
    { kind: 'integer', body: 'return v + w;', result: 'SymbolicInteger', term: (smt) => smt.int(v).add(smt.int(w)) },
    { kind: 'integer', body: 'return v - 1;', result: 'SymbolicInteger', term: (smt) => smt.int(v).sub(smt.intValue(1)) },
    { kind: 'integer', body: 'return 1 - v;', result: 'SymbolicInteger', term: (smt) => smt.intValue(1).sub(smt.int(v)) },
    { kind: 'integer', body: 'return v * w;', result: 'SymbolicInteger', term: (smt) => smt.int(v).mul(smt.int(w)) },
    { kind: 'integer', body: 'return +v;', result: 'SymbolicInteger', term: (smt) => smt.int(v) },
    { kind: 'integer', body: 'return 5 < v;', result: 'SymbolicBoolean', term: (smt) => smt.intValue(5).lt(smt.int(v)) },
    { kind: 'integer', body: 'return v >= w;', result: 'SymbolicBoolean', term: (smt) => smt.int(v).ge(smt.int(w)) },
    { kind: 'integer', body: 'return v == 5;', result: 'SymbolicBoolean', term: (smt) => smt.int(v).eq(smt.intValue(5)) },
    { kind: 'integer', body: 'return v !== w;', result: 'SymbolicBoolean', term: (smt) => smt.int(v).neq(smt.int(w)) },
    { kind: 'integer', body: 'return !v;', result: 'SymbolicBoolean', term: (smt) => smt.not(smt.int(v).neq(smt.intValue(0))) },
    { kind: 'decimal', body: 'return v / w;', result: 'SymbolicFloat', term: (smt) => smt.floatDivide(smt.float(v), smt.float(w)) },
    { kind: 'decimal', body: 'return 0.5 + v;', result: 'SymbolicFloat', term: (smt) => smt.floatAdd(smt.floatValue(0.5), smt.float(v)) },
    // It is not `0 - v`, which gives 0 for 0 where JavaScript gives -0.
    { kind: 'decimal', body: 'return -v;', result: 'SymbolicFloat', term: (smt) => smt.floatSubtract(smt.floatValue(-0), smt.float(v)) },
    { kind: 'decimal', body: 'return v === w;', result: 'SymbolicBoolean', term: (smt) => smt.floatEqual(smt.float(v), smt.float(w)) },
    { kind: 'text', body: "return v === 'open';", result: 'SymbolicBoolean', term: (smt) => smt.equal(smt.string(v), smt.stringValue('open')) },
    { kind: 'text', body: 'return v != w;', result: 'SymbolicBoolean', term: (smt) => smt.not(smt.equal(smt.string(v), smt.string(w))) },
    { kind: 'truth', body: 'return !v;', result: 'SymbolicBoolean', term: (smt) => smt.not(smt.bool(v)) },
    { kind: 'truth', body: 'return v === w;', result: 'SymbolicBoolean', term: (smt) => smt.equal(smt.bool(v), smt.bool(w)) },
    { kind: 'date', body: 'return v < w;', result: 'SymbolicBoolean', term: (smt) => smt.int(v).lt(smt.int(w)) },
    { kind: 'date', body: 'return v - w;', result: 'SymbolicInteger', term: (smt) => smt.int(v).sub(smt.int(w)) },
    { kind: 'date', body: 'return +v;', result: 'SymbolicInteger', term: (smt) => smt.int(v) },
  ] satisfies readonly TermCase[],
  ({ kind, body, result, term }: TermCase) =>
    test(`operators: ${kind}: ${body} is one term, on one path`, async () => {
      const smt = await startSmt();

      const paths = pathsOf(smt, body, unknowns[kind](smt, 'v'), unknowns[kind](smt, 'w'));

      assert.deepEqual(paths.map(({ conditions, ending }) => ({ conditions, ending })), [{ conditions: [], ending: `returns ${result} ${String(term(smt))}` }]);
    }),
);

void test.each(
  [
    { kind: 'integer', body: 'return v + w;' },
    { kind: 'integer', body: 'return -v;' },
    // Two dates can be further apart than a number is exact.
    { kind: 'date', body: 'return v - w;' },
  ] satisfies readonly { kind: KindName; body: string }[],
  ({ kind, body }: { kind: KindName; body: string }) =>
    test(`operators: ${kind}: ${body} must be shown to stay exact`, async () => {
      const smt = await startSmt();

      const [path] = pathsOf(smt, body, unknowns[kind](smt, 'v'), unknowns[kind](smt, 'w'));

      assert.deepEqual(path?.obligations, ['whole-number arithmetic stays exact (below 2^53)']);
    }),
);

interface PlainCase {
  readonly kind: KindName;
  readonly body: string;
  readonly result: string;
}

void test.each(
  [
    { kind: 'integer', body: 'return typeof v;', result: '"number"' },
    { kind: 'decimal', body: 'return typeof v;', result: '"number"' },
    { kind: 'text', body: 'return typeof v;', result: '"string"' },
    { kind: 'truth', body: 'return typeof v;', result: '"boolean"' },
    { kind: 'date', body: 'return typeof v;', result: '"object"' },
    { kind: 'text', body: 'return void v;', result: 'undefined' },
    { kind: 'integer', body: "return v === '5';", result: 'false' },
    { kind: 'text', body: 'return 5 !== v;', result: 'true' },
    { kind: 'date', body: 'return v === 5;', result: 'false' },
    { kind: 'truth', body: 'return v === 1;', result: 'false' },
    // A date is an object, and JavaScript takes every object for true.
    { kind: 'date', body: "return v ? 'yes' : 'no';", result: '"yes"' },
    { kind: 'date', body: 'return !v;', result: 'false' },
  ] satisfies readonly PlainCase[],
  ({ kind, body, result }: PlainCase) =>
    test(`operators: ${kind}: ${body} is a plain value for every value of the kind`, async () => {
      const smt = await startSmt();

      const paths = pathsOf(smt, body, unknowns[kind](smt, 'v'));

      assert.deepEqual(paths, [{ conditions: [], obligations: [], ending: `returns ${result}` }]);
    }),
);

interface RefusedCase {
  readonly v: (smt: Smt) => unknown;
  readonly body: string;
  readonly what: string;
}

const closed = { closed: true };
const given: Record<KindName, (smt: Smt) => Symbolic> = {
  integer: (smt) => unknowns.integer(smt, 'v'),
  decimal: (smt) => unknowns.decimal(smt, 'v'),
  text: (smt) => unknowns.text(smt, 'v'),
  truth: (smt) => unknowns.truth(smt, 'v'),
  date: (smt) => unknowns.date(smt, 'v'),
};

// The operator stands on line 3 of the file.
void test.each(
  [
    { v: given.integer, body: 'return v / 2;', what: '"/" between an unknown whole number and the number 2' },
    { v: given.integer, body: 'return 7 % v;', what: '"%" between the number 7 and an unknown whole number' },
    { v: given.integer, body: 'return v < 1.5;', what: '"<" between an unknown whole number and the number 1.5' },
    { v: given.integer, body: 'return v === 1.5;', what: '"===" between an unknown whole number and the number 1.5' },
    { v: given.integer, body: "return v + 'x';", what: '"+" between an unknown whole number and a text' },
    { v: given.integer, body: "return v == '5';", what: '"==" between an unknown whole number and a text' },
    { v: given.integer, body: 'return v * null;', what: '"*" between an unknown whole number and null' },
    { v: given.decimal, body: 'return v % 2;', what: '"%" between an unknown decimal number and the number 2' },
    { v: given.decimal, body: 'return v - true;', what: '"-" between an unknown decimal number and a boolean' },
    { v: given.text, body: "return v + 'x';", what: '"+" between an unknown text and a text' },
    { v: given.text, body: "return v < 'x';", what: '"<" between an unknown text and a text' },
    { v: given.text, body: 'return +v;', what: '"+" on an unknown text' },
    { v: given.text, body: 'return -v;', what: '"-" on an unknown text' },
    { v: given.truth, body: 'return v + 1;', what: '"+" between an unknown boolean and the number 1' },
    { v: given.truth, body: 'return v >= true;', what: '">=" between an unknown boolean and a boolean' },
    { v: given.date, body: 'return v + 1;', what: '"+" between an unknown date and the number 1' },
    { v: given.date, body: 'return v === v;', what: '"===" between an unknown date and an unknown date' },
    { v: given.date, body: 'return v < 5;', what: '"<" between an unknown date and the number 5' },
    { v: given.date, body: 'return -v;', what: '"-" on an unknown date' },
    // The checker gives a field that a request may leave out the same unknown value, so it cannot say that the value is there.
    { v: given.text, body: 'return v === undefined;', what: '"===" between an unknown text and undefined' },
    { v: given.integer, body: 'return null != v;', what: '"!=" between null and an unknown whole number' },
    { v: given.integer, body: 'return v ?? 1;', what: '"??" on an unknown whole number' },
    { v: () => ({}), body: 'return v + 1;', what: '"+" between an object and the number 1' },
    { v: () => ({}), body: "return v == 'x';", what: '"==" between an object and a text' },
    // A real request can have one object or two where the checker has this row.
    { v: () => symbolicRecord([['a', 1]]), body: 'return v === v;', what: '"===" between an object and an object' },
    { v: () => 1n, body: 'return v + 1;', what: '"+" between a bigint and the number 1' },
    { v: () => new Date(NaN), body: 'return v < v;', what: '"<" between an object and an object' },
    { v: (smt) => new SymbolicBoolean(smt, smt.bool('v'), undefined, [], true), body: 'return !v;', what: '"!" on a statement about every row or some row' },
    { v: (smt) => new SymbolicBoolean(smt, smt.bool('v'), undefined, [], true), body: 'return v === true;', what: '"===" between a statement about every row or some row and a boolean' },
    { v: (smt) => new SymbolicBoolean(smt, smt.bool('v'), undefined, [], true), body: 'return v ? 1 : 2;', what: 'a condition on a statement about every row or some row' },
    { v: (smt) => new SymbolicInteger(smt, smt.int('v'), closed), body: 'return v + 1;', what: '"+" on a value from inside a loop over rows, after the loop' },
    { v: (smt) => new SymbolicBoolean(smt, smt.bool('v'), closed), body: 'return true && !v;', what: '"!" on a value from inside a loop over rows, after the loop' },
    { v: (smt) => new SymbolicBoolean(smt, smt.bool('v'), closed), body: 'return v && true;', what: 'a condition on a value from inside a loop over rows, after the loop' },
  ] satisfies readonly RefusedCase[],
  ({ v: value, body, what }: RefusedCase) =>
    test(`operators: ${body} is refused: ${what}`, async () => {
      const smt = await startSmt();

      const paths = pathsOf(smt, `\n${body}`, value(smt));

      assert.deepEqual(paths, [{ conditions: [], obligations: [], ending: `refuses: the interpreter has no model for ${what} (orders.ts:3)` }]);
    }),
);

void test('operators: a known date and an unknown one compare as moments', async () => {
  const smt = await startSmt();

  const [path] = pathsOf(smt, 'return v < w;', new Date(5), unknowns.date(smt, 'w'));

  assert.equal(path?.ending, `returns SymbolicBoolean ${String(smt.intValue(5).lt(smt.int('w')))}`);
});

void test('operators: two lists of the app are equal only when they are the same list', async () => {
  const smt = await startSmt();
  const list = [1];

  const endings = [pathsOf(smt, 'return v === w;', list, list), pathsOf(smt, 'return v === w;', list, [1])].map(([path]) => path?.ending);

  assert.deepEqual(endings, ['returns true', 'returns false']);
});

void test.each(['return v + 1;', 'return v > 1;', 'return typeof v;', 'if (v) return 1;', 'return v ?? 1;'], (body) =>
  test(`operators: ${body} is refused for an unknown value in code of the module, which belongs to no run`, async () => {
    const smt = await startSmt();
    const handler = readHandler(`export default async function handler(v: any) { ${body} }`, 'orders.ts');
    const module = executions.app('file:///orders.ts');

    const loading = executions.load(module, async () => callFunction(handler, [unknowns.integer(smt, 'v')]));

    await assert.rejects(loading, new Refusal('code that belongs to no run of a handler used a value of the request or of a row'));
  }),
);

interface BranchCase {
  readonly kind: KindName;
  readonly body: string;
  /** Each path: its conditions and its ending. */
  paths(smt: Smt): readonly (readonly [conditions: readonly BoolTerm[], ending: string])[];
}

void test.each(
  [
    {
      kind: 'integer',
      body: "if (v > 5) return 'high'; else return 'low';",
      paths: (smt) => {
        const high = smt.int(v).gt(smt.intValue(5));
        return [[[high], 'returns "high"'], [[smt.not(high)], 'returns "low"']];
      },
    },
    {
      kind: 'integer',
      body: "return v > 5 ? 'high' : v > 1 ? 'middle' : 'low';",
      paths: (smt) => {
        const [high, middle] = [smt.int(v).gt(smt.intValue(5)), smt.int(v).gt(smt.intValue(1))];
        return [[[high], 'returns "high"'], [[smt.not(high), middle], 'returns "middle"'], [[smt.not(high), smt.not(middle)], 'returns "low"']];
      },
    },
    {
      kind: 'integer',
      body: "return v || 'none';",
      paths: (smt) => {
        const some = smt.int(v).neq(smt.intValue(0));
        return [[[some], 'returns SymbolicInteger v'], [[smt.not(some)], 'returns "none"']];
      },
    },
    {
      kind: 'text',
      body: "return v && 'some';",
      paths: (smt) => {
        const some = smt.not(smt.equal(smt.string(v), smt.stringValue('')));
        return [[[some], 'returns "some"'], [[smt.not(some)], 'returns SymbolicString v']];
      },
    },
    {
      // NaN is neither above nor below 0, and JavaScript takes it for false.
      kind: 'decimal',
      body: 'return v ? 1 : 2;',
      paths: (smt) => {
        const some = smt.or(smt.float(v).lt(smt.floatValue(0)), smt.float(v).gt(smt.floatValue(0)));
        return [[[some], 'returns 1'], [[smt.not(some)], 'returns 2']];
      },
    },
    // A right side without an effect: one condition, and no decision.
    { kind: 'integer', body: 'return v > 1 && w > -1;', paths: (smt) => [[[], `returns SymbolicBoolean ${String(smt.and(smt.int(v).gt(smt.intValue(1)), smt.int(w).gt(smt.intValue(-1))))}`]] },
    { kind: 'integer', body: 'return v > 1 || !(w === 2);', paths: (smt) => [[[], `returns SymbolicBoolean ${String(smt.or(smt.int(v).gt(smt.intValue(1)), smt.not(smt.int(w).eq(smt.intValue(2)))))}`]] },
    {
      kind: 'truth',
      body: 'if (v || w && v) return 1; return 2;',
      paths: (smt) => {
        const either = smt.or(smt.bool(v), smt.and(smt.bool(w), smt.bool(v)));
        return [[[either], 'returns 1'], [[smt.not(either)], 'returns 2']];
      },
    },
    { kind: 'truth', body: "return v && typeof w === 'boolean';", paths: () => [[[], 'returns SymbolicBoolean v']] },
    { kind: 'truth', body: 'return v && false;', paths: () => [[[], 'returns false']] },
    // A right side that is no condition stands on a path of its own.
    { kind: 'truth', body: "return v && 'right';", paths: (smt) => [[[smt.bool(v)], 'returns "right"'], [[smt.not(smt.bool(v))], 'returns false']] },
    // A right side that is refused, or that throws, runs only on the path where JavaScript runs it.
    {
      kind: 'truth',
      body: 'return v || w + 1 > 0;',
      paths: (smt) => [[[smt.bool(v)], 'returns true'], [[smt.not(smt.bool(v))], 'refuses: the interpreter has no model for "+" between an unknown boolean and the number 1 (orders.ts:2)']],
    },
    {
      kind: 'truth',
      body: 'return v && w < true;',
      paths: (smt) => [[[smt.bool(v)], 'refuses: the interpreter has no model for "<" between an unknown boolean and a boolean (orders.ts:2)'], [[smt.not(smt.bool(v))], 'returns false']],
    },
    {
      kind: 'truth',
      body: 'return v && late; const late = true;',
      paths: (smt) => [[[smt.bool(v)], "throws ReferenceError: Cannot access 'late' before initialization"], [[smt.not(smt.bool(v))], 'returns false']],
    },
    {
      kind: 'truth',
      body: 'return v && nobody;',
      paths: (smt) => [[[smt.bool(v)], 'refuses: the interpreter does not know the name "nobody" (orders.ts:2)'], [[smt.not(smt.bool(v))], 'returns false']],
    },
    // The sum must be exact only where JavaScript computes it.
    {
      kind: 'integer',
      body: 'return v > 1 && v + w > 2;',
      paths: (smt) => {
        const left = smt.int(v).gt(smt.intValue(1));
        return [[[left], `returns SymbolicBoolean ${String(smt.int(v).add(smt.int(w)).gt(smt.intValue(2)))}`], [[smt.not(left)], 'returns false']];
      },
    },
  ] satisfies readonly BranchCase[],
  ({ kind, body, paths }: BranchCase) =>
    test(`paths: ${kind}: ${body}`, async () => {
      const smt = await startSmt();

      const found = pathsOf(smt, body, unknowns[kind](smt, 'v'), unknowns[kind](smt, 'w'));

      assert.deepEqual(found.map(({ conditions, ending }) => [conditions, ending]), paths(smt).map(([conditions, ending]) => [conditions.map(String), ending]));
    }),
);
