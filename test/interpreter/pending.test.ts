import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { startSmt } from '../../src/smt/smt.ts';
import type { Smt } from '../../src/smt/smt.ts';
import { SymbolicBoolean } from '../../src/symbolic/symbolic-boolean.ts';
import { SymbolicDate } from '../../src/symbolic/symbolic-date.ts';
import { SymbolicInteger } from '../../src/symbolic/symbolic-integer.ts';
import { SymbolicString } from '../../src/symbolic/symbolic-string.ts';
import { assertNeverAnother } from './async-javascript.ts';
import type { AsyncOutcome } from './async-javascript.ts';
import { pathsOf, show } from './paths.ts';

const GET = 'const get = async (x) => x;';
const ONLY = 'the interpreter follows a promise only in "await", in the "return" of an async function and in "await Promise.all(list)"';
const LEFT = 'a promise is neither awaited nor returned when its statement ends';
const SHARED = 'one element of "Promise.all" changes something that is older than itself, and another element can see that';
const LATE = 'after an "await", an async function changes';
const WAITING = 'while a promise is not awaited yet, the code changes';

interface ReportedCase {
  readonly name: string;
  readonly body: string;
  /** What Node.js gives. */
  readonly real: AsyncOutcome;
  /** The start of the reason, or nothing when the interpreter gives the real result. */
  readonly refusal?: string;
}

// The programs of async-meaning.mjs, the probe of the report on the structure of the interpreter. Only the output became a result.
void test.each(
  [
    { name: 'A, a lost update', body: `${GET} let total = 0; await Promise.all([1, 2].map(async (x) => { total += await get(x); })); return total;`, real: { returned: 2 }, refusal: `${LATE} the variable "total"` },
    {
      name: 'B, a try around a call that nobody awaits',
      body: "const f = async () => { throw new Error('app'); }; const g = async () => { try { return f(); } catch { return 'caught'; } }; return await g();",
      real: { threw: 'Error' },
    },
    {
      name: 'C, the order of two helpers',
      body: `${GET} const log = []; const f = async (n) => { log.push(n + 1); await get(0); log.push(n + 2); }; await Promise.all([f('a'), f('b')]); return log.join(' ');`,
      real: { returned: 'a1 b1 a2 b2' },
      refusal: `${LATE} a list or an object`,
    },
    { name: 'D, two reads', body: `${GET} let got = 0; const r = await Promise.all([get(1), get(2)]); got = r.join(); return got;`, real: { returned: '1,2' } },
    { name: 'E, a try around an await', body: "const f = async () => { throw new Error('app'); }; let s; try { await f(); } catch { s = 'caught'; } return s;", real: { returned: 'caught' } },
    {
      name: 'F, two failures',
      body: `${GET} const fail = async (m) => { await get(0); throw m; }; const late = async (m) => { await get(0); await get(0); throw m; }; await Promise.all([late('first in the list'), fail('second in the list')]);`,
      real: { threw: 'second in the list' },
      refusal: 'more than one element of "Promise.all" throws, and the faster one gives the error',
    },
    {
      name: 'G, the caller writes while a call waits',
      body: `${GET} let n = 0; const f = async () => { await get(0); return n; }; const g = async (x) => x; const r = await Promise.all([f(), g((n = 5))]); return r.join();`,
      real: { returned: '5,5' },
      refusal: `${WAITING} the variable "n"`,
    },
    {
      name: 'H, forEach with an async callback',
      body: `${GET} let hidden = 0; [1, 2].forEach(async () => { await get(0); hidden++; }); return hidden;`,
      real: { returned: 0 },
      refusal: `${LATE} the variable "hidden"`,
    },
    // The same without a write, so only the promise that nobody awaits is left.
    { name: 'H, without a write', body: `${GET} const seen = 0; [1, 2].forEach(async () => { await get(0); }); return seen;`, real: { returned: 0 }, refusal: LEFT },
  ] satisfies readonly ReportedCase[],
  ({ name, body, real, refusal }: ReportedCase) =>
    test(`pending: case ${name}: ${refusal === undefined ? 'is what Node.js gives' : 'is refused'}`, async () => {
      const smt = await startSmt();

      const found = await assertNeverAnother(smt, body);

      assert.deepEqual(found.real, real);
      assert.equal(found.refusal?.slice(0, refusal?.length), refusal);
    }),
);

/** The setup of the rows below. */
const HELPERS = `${GET} const fail = async (m) => { await get(0); throw m; }; const failAtOnce = async (m) => { throw m; };`;

void test.each(
  [
    // What may open a promise
    'return await get(1);',
    'return get(1);',
    'return await get(await get(get === undefined ? 1 : 2));',
    'const f = async () => get(3); return (await f()) + 1;',
    'const f = async () => { return get(3); }; const [a] = await Promise.all([f()]); return a;',
    'async function f(a) { return a * 2; } return (await f(4)) + (await f(await f(1)));',
    'const f = async function down(n) { return n === 0 ? 0 : 1 + (await down(n - 1)); }; return await f(5);',
    'return await (get === undefined ? get(1) : get(2));',
    'return await (true && get(1));',
    'return await (null ?? get(1));',
    'return await (0, get(1));',
    'const o = { get }; return [await o.get(1), await o?.get(2), await o.none?.(3)];',
    // A plain value
    'return await 5;',
    'return [await null, await undefined, await "a", await [1]];',
    'return await { a: 1 };',
    'return (await (async () => {})()) === undefined;',
    // Where an await can stand
    'let sum = 0; for (let i = 0; i < 4; i++) sum += await get(i); return sum;',
    'let sum = 0; for (const x of await get([1, 2, 3])) { if ((await get(x)) === 2) continue; sum += x; } return sum;',
    'let i = 0; while ((await get(i)) < 3) i++; return i;',
    'let i = 0; do { i++; } while (await get(i < 3)); return i;',
    'let i = 0; for (;; i = await get(i + 1)) if (i === 3) return i;',
    "if (await get(false)) return 'a'; else return 'b';",
    "switch (await get(2)) { case await get(1): return 'one'; case await get(2): return 'two'; }",
    'const add = (a, b, c) => a + b * 10 + c * 100; return add(await get(1), 2, await get(3));',
    'return [await get(1), ...(await get([2, 3]))];',
    'return { a: await get(1), [await get("b")]: 2 };',
    'return `${await get(1)} and ${await get(2)}`;',
    'const { a, b = await get(2) } = await get({ a: 1 }); return [a, b];',
    'let a = 1; a += await get(2); a ||= await get(5); return a;',
    'let a = 1; const f = async () => { a = 10; return 1; }; a += await f(); return a;',
    'const o = { a: 1 }; o[await get("b")] = await get(2); return o;',
    'return (await get({ a: { b: 7 } }))?.a.b;',
    // Errors
    "try { await fail('no'); } catch (e) { return e; } return 'not';",
    "try { return await failAtOnce('no'); } catch (e) { return [e]; }",
    "try { return failAtOnce('no'); } catch { return 'caught'; }",
    "try { return fail('no'); } catch { return 'caught'; }",
    "const log = []; try { log.push(await get(1)); await fail('no'); log.push(2); } catch (e) { log.push(e, await get(3)); } finally { log.push(await get(4)); } return log;",
    "const f = async () => { try { return await get(1); } finally { await get(2); } }; return await f();",
    "const f = async () => { try { throw 'a'; } finally { return await get(2); } }; return await f();",
    'const f = async (a = missing) => a; const missing = 1; return await f();',
    'const f = async ({ a }) => a; return await f({ a: 3 });',
    'const f = async (a, b = g()) => a; const g = () => { throw "early"; }; try { return await f(1); } catch (e) { return e; }',
    'const f = async (n) => { if (n === 0) throw "deep"; try { return await f(n - 1); } catch (e) { throw e + n; } }; try { await f(3); } catch (e) { return e; }',
    "const f = async () => { throw 'x'; }; const g = async () => { await f(); return 1; }; try { await g(); } catch (e) { return e; }",
    // What a helper may change
    'const f = async (n) => { const list = []; for (let i = 0; i < n; i++) list.push(await get(i)); return list; }; return await f(3);',
    'const f = async () => { const o = {}; await get(0); o.a = 1; o.b = 2; delete o.a; return o; }; const o = await f(); o.c = 3; return o;',
    'let n = 0; const f = async () => { n += 1; return n; }; await f(); await f(); return n;',
    'const log = []; const f = async (x) => { log.push(x); await get(0); return x; }; await f(1); log.push(2); await f(3); return log;',
    'const f = async () => { let n = 0; const up = () => { n += 1; }; await get(0); up(); up(); return n; }; return await f();',
    'let n = 0; await get(0); n = 1; const list = []; await get(0); list.push(n); return list;',
    // Closures
    'let a = 1; const see = () => a; await get(0); a = 2; return see();',
    'const make = async (a) => { await get(0); return () => a; }; const f = await make(4); return f();',
    'const fs = []; for (let i = 0; i < 3; i++) { fs.push(() => i); await get(0); } return fs.map((f) => f());',
    // Promise.all
    'return await Promise.all([]);',
    'return await Promise.all([1, "a", null]);',
    'return await Promise.all([get(1)]);',
    'return await Promise.all([1, get(2), 3]);',
    'const a = 5; return await Promise.all([1, 2].map(async (x) => (await get(x)) + a));',
    'const xs = [1, 2]; return await Promise.all([...xs.map(async (x) => x * 2), get(9), ...xs]);',
    'const [a, [b]] = await Promise.all([get(1), get([2])]); return a + b;',
    "try { await Promise.all([get(1), fail('one')]); } catch (e) { return e; }",
    "try { return await Promise.all([failAtOnce('one'), get(1)]); } catch (e) { return e; }",
    "const f = async () => { await Promise.all([fail('one')]); }; try { return f(); } catch { return 'caught'; }",
    'const sums = await Promise.all([[1, 2], [3]].map(async (xs) => { let sum = 0; for (const x of xs) sum += await get(x); return sum; })); return sums;',
    'let n = 0; const f = async () => { n = 3; await get(0); return n; }; const r = await Promise.all([f()]); return [r, n];',
    'const tree = async (n) => (n === 0 ? 1 : (await Promise.all([tree(n - 1), tree(n - 1)])).reduce((a, b) => a + b)); return await tree(4);',
    'return await Promise.all(true ? [1, 2].map(async (x) => x) : []);',
  ],
  (body) =>
    test(`pending: ${body} gives what Node.js gives`, async () => {
      const smt = await startSmt();

      const { refusal } = await assertNeverAnother(smt, `${HELPERS} ${body}`);

      assert.equal(refusal, undefined);
    }),
);

interface RefusedCase {
  readonly body: string;
  /** The start of the reason. */
  readonly why: string;
}

void test.each(
  [
    // A promise that somebody keeps, or only looks at
    { body: 'const p = get(1); return await p;', why: ONLY },
    { body: 'let p; p = get(1); return await p;', why: ONLY },
    { body: 'const f = async () => 1; const p = f(); const a = await p; return a + (await p);', why: ONLY },
    { body: 'get(1); return 1;', why: LEFT },
    { body: '[get(1)]; return 1;', why: ONLY },
    { body: 'return get(1).then((x) => x + 1);', why: ONLY },
    { body: 'return get(1).catch(() => 0);', why: ONLY },
    { body: 'return get(1).finally(() => 0);', why: ONLY },
    { body: 'return `${get(1)}`;', why: ONLY },
    { body: 'return typeof get(1);', why: ONLY },
    { body: 'void get(1); return 1;', why: ONLY },
    { body: 'return !get(1);', why: ONLY },
    { body: 'return get(1) === get(1);', why: ONLY },
    { body: 'if (get(false)) return 1; return 2;', why: ONLY },
    { body: 'return get(false) ? 1 : 2;', why: ONLY },
    { body: 'return get(false) || 1;', why: ONLY },
    { body: 'return get(false) && 1;', why: ONLY },
    { body: 'return get(null) ?? 1;', why: ONLY },
    { body: 'while (get(false)) return 1; return 2;', why: ONLY },
    { body: 'switch (get(1)) { default: return 1; }', why: ONLY },
    { body: 'throw get(1);', why: ONLY },
    { body: 'return Boolean(get(1));', why: ONLY },
    { body: 'return JSON.stringify(get(1));', why: ONLY },
    { body: 'const list = []; list.push(get(1)); return list.length;', why: ONLY },
    { body: 'const list = [get(1)]; return list.length;', why: ONLY },
    { body: 'const o = { a: get(1) }; return 1;', why: ONLY },
    { body: 'const o = {}; o.a = get(1); return 1;', why: ONLY },
    { body: 'const f = async (p) => await p; return await f(get(1));', why: ONLY },
    { body: 'const f = () => get(1); return await f();', why: ONLY },
    { body: 'const f = (p = get(1)) => 1; return f();', why: ONLY },
    { body: 'const { a } = get({ a: 1 }); return a;', why: ONLY },
    { body: 'const [a] = [1].map(async (x) => x); return 1;', why: ONLY },
    { body: 'for (const p of [1].map(async (x) => x)) await p; return 1;', why: ONLY },
    { body: 'return [1, 2].map(async (x) => x).length;', why: ONLY },
    { body: 'return await [1].map(async (x) => x)[0];', why: ONLY },
    { body: '[1, 2].map(async (x) => x); return 1;', why: LEFT },
    { body: 'return [1].map(async (x) => x);', why: LEFT },
    { body: 'return await [1].map(async (x) => x);', why: 'an "await" stands where another promise is not awaited yet' },
    { body: 'return await Promise.all([[1].map(async (x) => x)]);', why: 'an "await" stands where another promise is not awaited yet' },
    { body: 'return await (get(1), get(2));', why: ONLY },
    { body: 'return [1, 2].filter(async () => false);', why: 'the interpreter does not give a promise to Array.prototype.filter' },
    { body: 'return [2, 1].sort(async () => 0);', why: 'the interpreter does not give a promise to Array.prototype.sort' },
    { body: 'return [2, 1].flatMap(async () => 0);', why: 'the interpreter does not give a promise to Array.prototype.flatMap' },
    { body: 'return await [1, 2, 3].reduce(async (sum, x) => (await sum) + x, 0);', why: 'the interpreter does not give a promise to Array.prototype.reduce' },
    { body: 'const f = async (a) => { [1].forEach(async () => 1); return a; }; return await f(1);', why: LEFT },
    { body: 'const f = (a = [1].forEach(async () => 1)) => 1; return f();', why: LEFT },
    { body: 'const f = (a = [1].forEach(async () => 1)) => {}; return f();', why: LEFT },
    { body: "const boom = () => { throw 'no'; }; try { await Promise.all([get(1), boom()]); } catch (e) { return e; }", why: LEFT },
    { body: "const boom = () => { throw 'no'; }; const f = async () => { await Promise.all([get(1), boom()]); }; try { await f(); } catch (e) { return e; }", why: LEFT },
    { body: 'return await Promise.all([get(1), await get(2)]);', why: 'an "await" stands where another promise is not awaited yet' },
    // A finally runs while the promise that is returned still waits
    { body: 'let n = 0; const f = async () => { await get(0); return n; }; const g = async () => { try { return f(); } finally { n = 5; } }; return await g();', why: 'a "finally" runs before the promise that is returned' },
    // The other functions of Promise
    { body: 'return Promise.all([1]);', why: 'the interpreter follows "Promise.all" only as "await Promise.all(list)"' },
    { body: 'const all = Promise.all; return 1;', why: 'the interpreter follows "Promise.all" only as "await Promise.all(list)"' },
    { body: 'return await Promise.all(...[[1]]);', why: 'the interpreter follows "Promise.all" only as "await Promise.all(list)"' },
    { body: 'return await Promise.all([1], 2);', why: 'the interpreter follows "Promise.all" only as "await Promise.all(list)"' },
    { body: "return await Promise.all('ab');", why: '"Promise.all" gets a text, and the interpreter follows only a list' },
    ...['race([1])', 'any([1])', 'allSettled([1])', 'resolve(1)', 'withResolvers()'].map((call) => ({ body: `return await Promise.${call};`, why: `the interpreter does not follow "Promise.${call.slice(0, call.indexOf('('))}"` })),
    { body: 'try { await Promise.reject(1); } catch { return 1; }', why: 'the interpreter does not follow "Promise.reject"' },
    { body: 'return await new Promise((resolve) => resolve(1));', why: 'the interpreter does not follow "new Promise"' },
    { body: 'const P = Promise; return 1;', why: 'the interpreter does not follow "Promise" as a value' },
    { body: 'return await { then: (go) => go(7) };', why: 'an object with a function "then" stands where JavaScript calls that function' },
    { body: 'return { then: (go) => go(7) };', why: 'an object with a function "then" stands where JavaScript calls that function' },
    { body: 'const f = async () => ({ then: (go) => go(7) }); return await f();', why: 'an object with a function "then" stands where JavaScript calls that function' },
    { body: 'return await Promise.all([{ then: (go) => go(7) }]);', why: 'an object with a function "then" stands where JavaScript calls that function' },
    // Changes of something older
    { body: 'const list = []; const f = async () => { await get(0); list.push(1); }; await f(); return list;', why: `${LATE} a list or an object` },
    { body: 'const o = {}; const f = async () => { await get(0); delete o.a; }; await f(); return o;', why: `${LATE} a list or an object` },
    { body: 'const o = {}; const f = async (given) => { await get(0); given.a = 1; }; await f(o); return o;', why: `${LATE} a list or an object` },
    { body: 'let n = 0; const up = () => { n += 1; }; const f = async () => { await get(0); up(); }; await f(); return n;', why: `${LATE} the variable "n"` },
    { body: 'let n = 0; const f = async () => { n = 1; }; const g = async () => { await get(0); await f(); }; await g(); return n;', why: `${LATE} the variable "n"` },
    { body: 'let n = 0; const f = async () => { n = 1; return n; }; return await Promise.all([f(), 2]);', why: SHARED },
    { body: 'let n = 0; const f = async () => { n = 1; return n; }; return await Promise.all([get(0), f()]);', why: `${WAITING} the variable "n"` },
    { body: 'let n = 0; await Promise.all([1, 2].map(async (x) => { n += x; })); return n;', why: `${WAITING} the variable "n"` },
    { body: 'let n = 0; return await Promise.all([get(0), (n = 1)]);', why: `${WAITING} the variable "n"` },
    // The first element leaves a list where the next one finds it, and changes it later.
    { body: 'const box = {}; const f = async () => { const own = []; box.own = own; await get(0); own.push(1); return 0; }; return await Promise.all([f(), box.own.length]);', why: SHARED },
    { body: 'const box = {}; const f = async () => { const own = []; box.own = own; await get(0); own.push(1); return 0; }; return await Promise.all([f(), ...box.own]);', why: SHARED },
    // The interpreter sees an empty list here, and JavaScript one with an element.
    { body: 'const box = {}; const f = async () => { const own = [1]; box.own = own; await get(0); own.pop(); return 0; }; return await Promise.all([f(), ...box.own]);', why: SHARED },
    // Going through an iterator changes it.
    {
      body: 'const steps = [1, 2].values(); const f = async (n) => { for (let i = 0; i < n; i++) await get(0); const [a] = steps; return a; }; return await Promise.all([f(3), f(0)]);',
      why: `${LATE} a list or an object`,
    },
    {
      body: 'const steps = [1, 2].values(); const f = async (n) => { for (let i = 0; i < n; i++) await get(0); return Array.from(steps); }; return await Promise.all([f(3), f(0)]);',
      why: `${LATE} a list or an object`,
    },
    { body: 'const f = async (n) => (n === 0 ? 0 : await f(n - 1)); return await f(60);', why: 'the app called its functions more than 50 deep' },
  ] satisfies readonly RefusedCase[],
  ({ body, why }: RefusedCase) =>
    test(`pending: ${body} is refused: ${why}`, async () => {
      const smt = await startSmt();

      const { refusal } = await assertNeverAnother(smt, `${HELPERS} ${body}`);

      assert.equal(refusal?.slice(0, why.length), why);
    }),
);

void test('pending: a reason names the line of the code', async () => {
  const smt = await startSmt();

  const { refusal } = await assertNeverAnother(smt, `${GET}\nget(1);\nreturn 1;`);

  assert.equal(refusal, `${LEFT} (orders.ts:3)`);
});

// An unknown number, text, boolean or date has no `then`, so JavaScript gives it back as it is.
void test.each(
  [
    { kind: 'whole number', unknown: (smt: Smt) => new SymbolicInteger(smt, smt.int('v'), undefined) },
    { kind: 'text', unknown: (smt: Smt) => new SymbolicString(smt, smt.string('v'), undefined) },
    { kind: 'boolean', unknown: (smt: Smt) => new SymbolicBoolean(smt, smt.bool('v'), undefined) },
    { kind: 'date', unknown: (smt: Smt) => new SymbolicDate(smt, smt.int('v'), undefined) },
  ],
  ({ kind, unknown }) =>
    test(`pending: an await of an unknown ${kind} gives that value`, async () => {
      const smt = await startSmt();
      const v = unknown(smt);

      const endings = ['return await v;', 'const [one] = await Promise.all([v]); return one;'].map((body) => pathsOf(smt, body, v)[0]?.ending);

      assert.deepEqual(endings, [`returns ${show(v)}`, `returns ${show(v)}`]);
    }),
);

void test('pending: a helper gives an unknown value through its promise, once for each path', async () => {
  const smt = await startSmt();
  const v = new SymbolicInteger(smt, smt.int('v'), undefined);

  const paths = pathsOf(smt, "const isLarge = async (n) => { if (n > 5) return 'large'; throw 'small'; }; try { return await isLarge(v); } catch (e) { return e; }", v);

  assert.deepEqual(paths.map(({ ending }) => ending), ['returns "large"', 'returns "small"']);
});
