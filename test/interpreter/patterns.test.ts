import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { startSmt } from '../../src/smt/smt.ts';
import { SymbolicInteger } from '../../src/symbolic/symbolic-integer.ts';
import { assertLikeJavaScript } from './javascript.ts';
import { pathsOf } from './paths.ts';

void test.each(
  [
    // Declarations
    'const { a, b: c, d } = { a: 1, b: 2 }; return [a, c, d];',
    "const k = 'x'; const { [k + 1]: a, 'b c': b, 3: d } = { x1: 1, 'b c': 2, 3: 4 }; return [a, b, d];",
    'const { a: { b: [, c] } } = { a: { b: [1, 2] } }; return c;',
    'const [a, , b, c] = [1, 2, 3]; return [a, b, c];',
    "const [a, b] = 'x\\u{1f600}'; return [a, b];",
    "const { length, 0: first } = 'abc'; return [length, first];",
    'const {} = { a: 1 }, [] = [1]; return 1;',
    'const [a, ...rest] = [1, 2, 3]; return [a, rest];',
    'const [a, ...rest] = []; return [a, rest];',
    'const [a, ...[b, c]] = [1, 2, 3]; return [a, b, c];',
    "const { a, ['b']: b, ...rest } = { a: 1, b: 2, c: 3, d: 4 }; return [a, b, rest];",
    'const o = { a: 1, b: 2 }; const { ...copy } = o; copy.a = 5; return [o, copy];',
    // Defaults
    'const { a = 1, b = 2, c = 3, d = 4 } = { a: undefined, b: null, c: 0 }; return [a, b, c, d];',
    'const [a = 1, b = 2, c = 3] = [undefined, null]; return [a, b, c];',
    'const { a = 1, b = a + 1 } = {}; return [a, b];',
    'const { a: { b = 2 } = {} } = {}; return b;',
    'let calls = 0; const f = () => { calls++; return 9; }; const { a = f(), b = f() } = { a: 1 }; return [a, b, calls];',
    'const { a = b, b = 1 } = {}; return a;',
    'const a = 5; { const { a = a } = {}; }',
    'const { a = 1 } = { a: undefined }; const f = () => a; return f();',
    // Assignments
    'let a = 1, b = 2; [a, b] = [b, a]; return [a, b];',
    'let a, b, rest; ({ a, b = 5, ...rest } = { a: 1, c: 3 }); return [a, b, rest];',
    'let a, b; ({ x: a, y: { z: [b = 7] } } = { x: 1, y: { z: [] } }); return [a, b];',
    'const o = {}; const list = []; [o.a, list[0], ...o.rest] = [1, 2, 3, 4]; return [o, list];',
    'const o = {}; ({ a: o.b, c: o.d = 4 } = { a: 1 }); return o;',
    'let a; const source = { a: 1, b: 2 }; const result = ({ a } = source); return [a, result === source];',
    "let log = ''; const at = (name, value) => { log += name; return value; }; const o = {}; ({ [at('a', 'x')]: at('b', o).p = at('c', 1), [at('d', 'y')]: at('e', o).q } = {}); return [log, o];",
    "let log = ''; const at = (name, value) => { log += name; return value; }; const o = {}; [at('a', o).p = at('b', 1), at('c', o).q = at('d', 2)] = [undefined, 5]; return [log, o];",
    'const a = 1; [a] = [2];',
    'let a = 0, b = 0; for (let i = 0; i < 3; i++) [a, b] = [b + 1, a]; return [a, b];',
    // Loops
    'let s = 0; for (const [a, { b = 10 }] of [[1, { b: 2 }], [3, {}]]) s += a * b; return s;',
    'let a, b; const out = []; for ({ a, b = 3 } of [{ a: 1 }, { a: 2, b: 4 }]) out[out.length] = [a, b]; return out;',
    'for (const [a] of [[1], [2]]) { if (a === 2) return a; }',
    // Parameters
    'const f = ({ a, b = a }, [c, ...d]) => [a, b, c, d]; return f({ a: 1 }, [2, 3, 4]);',
  ],
  (body) => test(`patterns: ${body} gives what JavaScript gives`, () => assertLikeJavaScript(body)),
);

void test('patterns: the default of a pattern is not used for null', () => assertLikeJavaScript('const { a = 1 } = { a: null }; const [b = 2] = [null]; return [a, b];'));

interface RefusedCase {
  readonly body: string;
  readonly why: string;
}

// `v` is an unknown whole number.
void test.each(
  [
    // The value can be a field that a request left out, and then JavaScript uses the default.
    { body: 'const { a = 1 } = { a: v };', why: 'the interpreter does not know whether an unknown whole number is there, so it cannot use a default' },
    { body: 'const [a = 1] = [v];', why: 'the interpreter does not know whether an unknown whole number is there, so it cannot use a default' },
    { body: 'const f = (a = 1) => a; f(v);', why: 'the interpreter does not know whether an unknown whole number is there, so it cannot use a default' },
    { body: 'const { a } = v;', why: 'the interpreter does not take an unknown whole number apart' },
    { body: 'const {} = v;', why: 'the interpreter does not take an unknown whole number apart' },
    { body: 'const { ...a } = v;', why: 'the interpreter does not take an unknown whole number apart' },
    { body: 'const { [v]: a } = {};', why: 'the interpreter has no model for a property whose name is an unknown whole number' },
    { body: 'const [a] = v;', why: 'the interpreter does not go through the elements of an unknown whole number' },
    { body: 'const { a } = null;', why: 'the interpreter does not take null apart' },
    { body: 'const { a } = undefined;', why: 'the interpreter does not take undefined apart' },
    { body: 'const [a] = {};', why: 'the interpreter does not go through the elements of an object' },
    { body: "const { ...a } = 'abc';", why: 'the interpreter does not spread a text into an object' },
  ] satisfies readonly RefusedCase[],
  ({ body, why }: RefusedCase) =>
    test(`patterns: ${body} is refused: ${why}`, async () => {
      const smt = await startSmt();

      const [path] = pathsOf(smt, `\n${body}`, new SymbolicInteger(smt, smt.int('v'), undefined));

      assert.equal(path?.ending, `refuses: ${why} (orders.ts:3)`);
    }),
);

void test('patterns: an unknown value goes through a pattern without a default', async () => {
  const smt = await startSmt();

  const paths = pathsOf(smt, 'const { a: [b], ...rest } = { a: [v], c: v }; return rest.c === b;', new SymbolicInteger(smt, smt.int('v'), undefined));

  assert.deepEqual(paths.map(({ ending }) => ending), [`returns SymbolicBoolean ${String(smt.int('v').eq(smt.int('v')))}`]);
});
