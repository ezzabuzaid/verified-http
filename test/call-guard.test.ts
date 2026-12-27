import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';
import { Deadline } from '../src/host/deadline.ts';
import { startSmt } from '../src/smt/smt.ts';
import { Returned } from './census/ending.ts';
import { Judge } from './census/judge.ts';
import { integer } from './census/kinds.ts';
import { runAsRoute } from './census/route.ts';
import { bare } from './census/snippet.ts';
import { SnippetLoader } from './census/snippet-loader.ts';

const noModel = 'the checker has no model for it';
const unknownValue = 'with a value of the request or of a row';

void test.each(
  [
    { path: '/right/tasks', verdict: 'PROVED' },
    { path: '/right/listed', verdict: 'PROVED' },
    { path: '/bug/listed', verdict: 'VIOLATED' },
    { path: '/right/throws', verdict: 'PROVED' },
    { path: '/right/throws-of-hono', verdict: 'PROVED' },
    { path: '/bug/own-code', verdict: 'VIOLATED' },
    { path: '/bug/max', verdict: `the call of Math.max(…) ${unknownValue} (guarded-calls.ts:73): ${noModel}` },
    { path: '/bug/status', verdict: `the call of c.json(…) ${unknownValue} in its status or its headers (guarded-calls.ts:79): ${noModel}` },
    { path: '/bug/status-in-an-object', verdict: `the call of c.json(…) ${unknownValue} in its status or its headers (guarded-calls.ts:84): ${noModel}` },
    { path: '/bug/native-filter', verdict: `the call of c.env.tasks.some(…) with a function that is not code of the app (guarded-calls.ts:88): ${noModel}` },
    { path: '/bug/push-in-a-filter', verdict: 'a filter must only compute, because the check runs it once for all rows, but it calls seen.push(…), which changes its receiver (guarded-calls.ts:95)' },
    { path: '/bug/push-in-a-loop', verdict: 'a loop over rows must only compute, because the check runs it once for all rows, but it calls same.push(…), which changes its receiver (guarded-calls.ts:106)' },
    { path: '/bug/callback', verdict: 'VIOLATED' },
    { path: '/bug/rows', verdict: `the call of rows.slice(…) ${unknownValue} (guarded-calls.ts:121): ${noModel}` },
    // The line is the one of the method, not the one where the chain starts.
    { path: '/bug/chain-over-lines', verdict: `the call of [1, 2].concat([3]).includes(…) ${unknownValue} (guarded-calls.ts:130): ${noModel}` },
  ],
  ({ path, verdict }) =>
    test(`a call in a handler is followed, or refused by its name and its line: ${path}`, async () => {
      const check = new AppCheck(join(import.meta.dirname, 'apps/guarded-calls.ts'), 1);

      const result = await check.check();

      assert.ok(!(result instanceof InterruptedCheck));
      const verdicts = result.routes.find((route) => route.path === path)?.findings.map((finding) => (finding.label === 'UNKNOWN' ? finding.reason : finding.label));
      assert.deepEqual(verdicts, [verdict]);
    }),
);

const late = 'the handler went on working after it answered: it used update() of the table "tasks"';

void test.each(
  [
    { does: 'waits for a right handler', path: '/right', verdict: 'PROVED' },
    { does: 'waits for a wrong handler', path: '/bug', verdict: 'VIOLATED' },
    { does: 'waits for a handler that leaves a write behind', path: '/late/write', verdict: late },
    { does: 'waits for a handler that leaves a job to a worker of the module', path: '/late/job', verdict: late },
    { does: 'answers and leaves its handler behind', path: '/left/write', verdict: late },
    { does: 'writes after its handler answered', path: '/noted/right', verdict: 'PROVED' },
    { does: 'writes wrongly after its handler answered', path: '/wrongly-noted/bug', verdict: 'VIOLATED' },
  ],
  ({ does, path, verdict }) =>
    test(`next(): a middleware that ${does} makes the route ${verdict === late ? 'UNKNOWN' : verdict}`, async () => {
      const check = new AppCheck(join(import.meta.dirname, 'apps/middleware.ts'), 1);

      const result = await check.check();

      assert.ok(!(result instanceof InterruptedCheck));
      const verdicts = result.routes.find((route) => route.path === path)?.findings.map((finding) => (finding.label === 'UNKNOWN' ? finding.reason : finding.label));
      assert.deepEqual(verdicts, [verdict]);
    }),
);

void test('a request that a handler gives to an app below without the whole of c.env makes the route UNKNOWN, so the bug behind the body is not PROVED', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/middleware.ts'), 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.find((route) => route.path === '/below/bug')?.findings.map((finding) => (finding.label === 'UNKNOWN' ? finding.reason : finding.label));
  assert.deepEqual(verdicts, ['a request is given to a Hono app without the whole of c.env, so the checker cannot give it a body']);
});

const dropped = `an error that no "throw" of the app made reached a "catch" or a "finally" of the app, and the checker cannot tell whether a real request would fail the same way (TypeError: Cannot read properties of undefined (reading 'toFixed'))`;

void test.each(
  [
    { path: '/right/all', verdict: 'PROVED' },
    { path: '/bug/all', verdict: 'VIOLATED' },
    { path: '/bug/work-in-all', verdict: 'VIOLATED' },
    { path: '/right/then', verdict: 'PROVED' },
    { path: '/bug/then', verdict: 'VIOLATED' },
    { path: '/bug/finally', verdict: 'VIOLATED' },
    { path: '/bug/executor', verdict: 'VIOLATED' },
    { path: '/bug/with-resolvers', verdict: 'VIOLATED' },
    { path: '/bug/all-settled', verdict: 'VIOLATED' },
    { path: '/right/rejects', verdict: 'PROVED' },
    { path: '/right/rejects-by-hand', verdict: 'PROVED' },
    { path: '/bug/handles-its-own-error', verdict: 'VIOLATED' },
    { path: '/bug/second-failure-of-all', verdict: dropped },
    { path: '/bug/failure-after-the-result', verdict: dropped },
    { path: '/bug/race', verdict: `the call of Promise.race(…) with more than one promise, where the fastest one wins (promises.ts:105): ${noModel}` },
    { path: '/bug/native-callback', verdict: `the call of Promise.resolve(amount > 5).then(…) with a function that is not code of the app (promises.ts:109): ${noModel}` },
    { path: '/bug/then-in-a-filter', verdict: 'a filter must only compute, because the check runs it once for all rows, but it calls Promise.resolve(), which starts or ends work that can go on after it (promises.ts:114)' },
    { path: '/bug/class-of-the-app', verdict: `the call of super(…), which is Promise (promises.ts:119): ${noModel}` },
  ],
  ({ path, verdict }) =>
    test(`a promise carries an unknown value and drops no error: ${path}`, async () => {
      const check = new AppCheck(join(import.meta.dirname, 'apps/promises.ts'), 1);

      const result = await check.check();

      assert.ok(!(result instanceof InterruptedCheck));
      const verdicts = result.routes.find((route) => route.path === path)?.findings.map((finding) => (finding.label === 'UNKNOWN' ? finding.reason : finding.label));
      assert.deepEqual(verdicts, [verdict]);
    }),
);

void test('a callback of a list function is followed: the wrong write behind an unknown result is found, and a right route keeps its proof', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/lists.ts'), 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const functions = ['some', 'every', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'sort', 'toSorted', 'map', 'flatMap', 'reduce', 'reduceRight', 'forEach'];
  const verdicts = Object.fromEntries(result.routes.map((route) => [route.path, route.findings.map((finding) => finding.label).join()]));
  assert.deepEqual(functions.map((name) => [name, verdicts[`/bug/${name}`], verdicts[`/right/${name}`]]), functions.map((name) => [name, 'VIOLATED', 'PROVED']));
  assert.deepEqual(result.provedButBroken, []);
});

void test.each(
  [
    { path: '/paths/map', paths: 1 },
    { path: '/paths/some', paths: 4 },
    { path: '/paths/filter', paths: 8 },
  ],
  ({ path, paths }) =>
    test(`a list function that decides from three unknown results takes a path for each answer: ${path} takes ${paths}`, async () => {
      const check = new AppCheck(join(import.meta.dirname, 'apps/lists.ts'), 1);

      const result = await check.check();

      assert.ok(!(result instanceof InterruptedCheck));
      const route = result.routes.find((each) => each.path === path);
      assert.deepEqual([route?.paths, route?.findings.map((finding) => finding.label)], [paths, ['PROVED']]);
    }),
);

const hidden = (type: string, line: number): string => `the comparer of a sort must give a number, but it gives a value of the type "${type}" (lists.ts:${line})`;

void test.each(
  [
    { does: 'takes the rows of a table apart in flatMap()', path: '/bug/flatMap-over-rows', reason: 'flatMap() takes the rows of where() apart, and their number is not known' },
    { does: 'takes the rows of a table apart in concat()', path: '/bug/concat-of-rows', reason: `the call of ([] as unknown[]).concat(…) ${unknownValue} (lists.ts:87): ${noModel}` },
    { does: 'asks for the names of c.env, where the checker has one more', path: '/bug/keys-of-the-tables', reason: `the call of Object.keys(…) with a value that the checker cannot look into (lists.ts:91): ${noModel}` },
    { does: 'puts an unknown value into a list that is older than the request', path: '/bug/list-of-the-module', reason: `the call of log.push(…) with a value that is not plain, on something that this run did not make (lists.ts:96): ${noModel}` },
    { does: 'puts an unknown value into an object that is older than the request', path: '/bug/object-of-the-module', reason: `the call of Object.assign(…) with a value that is not plain, on something that this run did not make (lists.ts:103): ${noModel}` },
    { does: 'hides the order of sort() behind valueOf()', path: '/bug/sort-by-valueOf', reason: hidden('object', 118) },
    { does: 'hides the order of toSorted() behind valueOf()', path: '/bug/toSorted-by-valueOf', reason: hidden('object', 119) },
    { does: 'hides the order of sort() behind toString()', path: '/bug/sort-by-toString', reason: hidden('object', 120) },
    { does: 'hides the order of sort() behind Symbol.toPrimitive', path: '/bug/sort-by-toPrimitive', reason: hidden('object', 121) },
    { does: 'hides the order of sort() behind the valueOf() of a function', path: '/bug/sort-by-a-function', reason: hidden('function', 127) },
  ],
  ({ does, path, reason }) =>
    test(`a handler that ${does} is UNKNOWN`, async () => {
      const check = new AppCheck(join(import.meta.dirname, 'apps/lists.ts'), 1);

      const result = await check.check();

      assert.ok(!(result instanceof InterruptedCheck));
      const verdicts = result.routes.find((route) => route.path === path)?.findings.map((finding) => (finding.label === 'UNKNOWN' ? finding.reason : finding.label));
      assert.deepEqual(verdicts, [reason]);
    }),
);

void test.each(
  [
    { does: 'copies a plain value into an object of the module', path: '/right/object-of-the-module', verdict: 'PROVED' },
    { does: 'copies a plain value into an object of the module that has a function', path: '/right/object-with-a-function', verdict: 'PROVED' },
    { does: 'sorts with a comparer that gives nothing', path: '/bug/sort-by-nothing', verdict: 'VIOLATED' },
  ],
  ({ does, path, verdict }) =>
    test(`a handler that ${does} is ${verdict}`, async () => {
      const check = new AppCheck(join(import.meta.dirname, 'apps/lists.ts'), 1);

      const result = await check.check();

      assert.ok(!(result instanceof InterruptedCheck));
      assert.deepEqual(result.routes.find((route) => route.path === path)?.findings.map((finding) => finding.label), [verdict]);
    }),
);

const names = join(import.meta.dirname, 'apps/property-names.ts');

// The checker does not know which names a body has, nor the order of the names of a row. A real request breaks each of these routes.
void test('the names of a body and of a row are refused by the function and the line, and those of an object that the handler made are followed', async () => {
  const check = new AppCheck(names, 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const refused = (name: string, line: number): string => `the call of Object.${name}(…) ${unknownValue} (property-names.ts:${line}): ${noModel}`;
  const verdicts = result.routes.filter((route) => route.path !== '/bug/spread').map((route) => [route.path, ...route.findings.map((finding) => (finding.label === 'UNKNOWN' ? finding.reason : finding.label))]);
  assert.deepEqual(verdicts, [
    ['/bug/length', refused('keys', 27)],
    ['/bug/includes', refused('keys', 28)],
    ['/bug/own-names', refused('getOwnPropertyNames', 29)],
    ['/bug/entries', refused('entries', 30)],
    ['/bug/values', refused('values', 31)],
    ['/bug/assign', refused('assign', 32)],
    ['/bug/row-order', refused('keys', 34)],
    ['/bug/row-order-of-a-read', refused('keys', 38)],
    ['/bug/row-of-a-loop', refused('keys', 42)],
    ['/bug/own-object', 'VIOLATED'],
    ['/right/own-object', 'PROVED'],
  ]);
});

// The spread is syntax and no call, so the guard of calls does not see it.
void test('the spread of a body that can leave a field out is not PROVED', { todo: '#11519' }, async () => {
  const check = new AppCheck(names, 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const labels = result.routes.find((route) => route.path === '/bug/spread')?.findings.map((finding) => finding.label);
  assert.equal(labels?.length, 1);
  assert.notEqual(labels[0], 'PROVED');
});

void test('a call that the checker cannot follow makes only its own invariant UNKNOWN, and the replay still judges it', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/invariant-calls.ts'), 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.flatMap((route) => route.findings.map((finding) => [finding.invariant, finding.label === 'UNKNOWN' ? finding.reason : finding.label]));
  assert.deepEqual(verdicts, [
    ['calls Boolean', `the call of Boolean(…) ${unknownValue} (invariant-calls.ts:12): ${noModel}`],
    ['calls a function of the app', 'VIOLATED'],
    ['calls a listed function on plain values', 'PROVED'],
    ['adds to a list', 'an invariant must only compute, because the check runs it once for all rows, but it calls seen.push(…), which changes its receiver (invariant-calls.ts:18)'],
  ]);
  assert.deepEqual(result.notJudged, []);
});

void test.each(
  [
    // What a call receives, and in which order
    { code: 'the receiver of a method, also through parentheses and an element', body: "const o: any = { v: 3, m(a: any) { return [this.v, a]; } }; return [o.m(1), (o.m)(2), o['m'](3), (o as any).m(4), o!.m(5)];" },
    { code: 'a function without a receiver', body: 'function f(this: any) { return this; } const o = { m() { return this === undefined; } }; return [f(), (0, o.m)()];' },
    { code: 'the order of receiver, key, getter and arguments', body: "const log: any[] = []; const t = (n: any, x: any) => { log.push(n); return x; }; const o = { get m() { log.push('get'); return (a: any, b: any) => a + b; } }; return [(t('o', o) as any)[t('k', 'm')](t('a', 1), t('b', 2)), log];" },
    { code: 'a missing method, which fails after its arguments', body: 'const log: any[] = []; const o: any = {}; try { o.nope(log.push(1)); } catch (error: any) { return [error.name, error.message, log]; }' },
    { code: 'a missing receiver, which fails before the arguments', body: 'const log: any[] = []; const o: any = undefined; try { o.m(log.push(1)); } catch (error: any) { return [error.name, error.message, log]; }' },
    { code: 'a value that is no function and one that is no constructor', body: "const x: any = 5; const all: any[] = []; for (const f of [() => x(), () => new x()]) { try { f(); } catch (error: any) { all.push(error.message); } } return all;" },
    { code: 'the words of the error for a value that is no function, with types and parentheses around it', body: "const o: any = { a: { b: 5 } }; const all: any[] = []; for (const f of [() => (o as { a: any }).a.b(1), () => (o.a as any)!.c(), () => o.a?.b()]) { try { f(); } catch (error: any) { all.push(error.message); } } return all;" },
    { code: 'a method of a primitive', body: "return ['abc'.at(-1), (5).toFixed(1), true.toString()];" },
    { code: 'spread arguments', body: "const f = (...all: any[]) => all; class P { all: any[]; constructor(...all: any[]) { this.all = all; } } return [f(1, ...[2, 3], ...'ab'), new P(...[1, 2]).all, Math.max(...[1, 5])];" },
    { code: 'a call of a call, and of a function that is made there', body: 'const f = (a: any) => (b: any) => (c: any) => a + b + c; return [f(1)(2)(3), (function () { return 1; })(), (() => 2)()];' },
    { code: 'a function that a getter gives', body: "const o = { get json() { return (x: any) => ['j', x]; } }; const { json } = o; return [o.json(1), json(2)];" },
    { code: 'call, apply and bind', body: 'function f(this: any, a: any) { return [this.v, a]; } return [f.call({ v: 1 }, 2), f.apply({ v: 1 }, [2]), f.bind({ v: 1 })(2)];' },
    { code: 'the names of functions and classes', body: "const k = 'x'; const a = () => 1; const o: any = { c: () => 1, d() {}, [k]: () => 1 }; class K { static g = () => 1; } const L = class {}; return [a.name, o.c.name, o.d.name, o.x.name, K.g.name, K.name, L.name, a.length, L.length, (() => 1).name];" },
    { code: 'arguments and hoisting', body: 'function f(..._all: any[]) { return arguments.length; } return [f(1, 2), g(5)]; function g(n: number): number { return n < 2 ? 1 : n * g(n - 1); }' },

    // Optional calls
    { code: 'an optional call that is there, and its receiver', body: 'const f = (a: any) => a; const o: any = { v: 2, m() { return this?.v; } }; return [f?.(1), o?.m(), o.m?.(), o?.m?.(), (o?.m)(), (o?.m)?.(), o?.["m"]?.()];' },
    { code: 'an optional call that is not there, and its arguments', body: "const log: any[] = []; const f: any = undefined; const o: any = {}; return [f?.(log.push(1)), o.a?.b.c(log.push(2)).d(), o.a?.[log.push(3)](), o.m?.(log.push(4)).x, null!?.['a'](), log];" },
    { code: 'an optional chain that goes on after a call', body: 'const o: any = { m() { return { n: () => ({ k: 7 }), self: this === o }; } }; return [o.m()?.n().k, o?.m().self, o?.m().n?.().k, o?.m()!.n().k, o?.m().z?.()];' },
    { code: 'an optional chain in parentheses that is not there', body: 'const log: any[] = []; const o: any = null; try { (o?.m)(log.push(1)); } catch (error: any) { return [error.name, log]; }' },
    { code: 'an optional call of a value that is no function', body: 'const o: any = { f: 5 }; try { o.f?.(1); } catch (error: any) { return error.message; }' },
    { code: 'the delete of an optional chain with a call', body: 'const p: any = { a: 1, b: 2 }; const o: any = { m: () => p }; const n: any = null; return [delete o?.m().a, delete n?.m().a, delete o?.m(), p];' },
    { code: 'an await and a yield inside an optional call', body: 'const o: any = { m: async (a: any) => a * 2, n: (a: any) => a }; const g = function* (): any { return o?.n(yield 1); }; const it = g(); return [await o?.m(await Promise.resolve(4)), it.next(), it.next(8)];' },
    { code: 'optional calls that wait for each other', body: 'const o: any = { m: async (a: any) => { await null; return a; } }; const f = async (a: any) => o?.m(await o?.m?.(a)); return Promise.all([f(1), f(2), f(3)]);' },
    { code: 'an optional call of a private method', body: 'class K { #m() { return 1; } n(o: any) { return [o?.#m(), o?.#m?.()]; } } return [new K().n(new K()), new K().n(null)];' },

    // Classes
    { code: 'a private method and a private field that holds a function', body: 'class K { #v = 4; #f = (a: any) => a; #m(a: any) { return this.#v + a; } n() { return [this.#m(1), this.#f(6)]; } } return new K().n();' },
    { code: 'a method of super, also with a key and in an arrow', body: "class A { v: any; m(...all: any[]) { return [this.v, ...all]; } } class B extends A { override v = 9; override m() { return [super.m(1), super['m'](2), [1].map(() => super.m(3)), super.m?.(4)]; } } return new B().m();" },
    { code: 'super() with a call in it, and a field after it', body: 'const f = (x: any) => x + 1; class A { v: any; constructor(v: any) { this.v = v; } } class B extends A { w = this.v; constructor() { super(f(1)); } } return { ...new B() };' },
    { code: 'a class without a constructor under another class', body: "class A { all: any[]; constructor(...all: any[]) { this.all = all; } } class B extends A { x = this.all.length; } class M extends Map<any, any> {} class E extends Error {} return [{ ...new B(1, 2) }, B.length, new M([[1, 2]]).get(1), new E('off').message, new E('off') instanceof E];" },
    { code: 'new.target, and new with and without arguments', body: 'function F(this: any) { this.t = new.target === F; } class A { t = new.target; u: any; constructor() { this.u = new.target === B; } } class B extends A {} const ns = { K: class { v = 1; } }; return [new (F as any)().t, new B().u, new ns.K().v, (new ns.K).v];' },
    { code: 'a static block, a static field and the head of a class that call', body: 'const mix = (B: any) => class extends B { x: any = 1; }; class K extends mix(Object) { static make() { return 1; } static a = K.make(); static b: any; static { this.b = this.make() + 1; } } return [K.a, K.b, (new K() as any).x];' },
    { code: 'an object method with super', body: "const base = { m() { return 'base'; } }; const o: any = { __proto__: base, m() { return super.m() + '!'; } }; return o.m();" },

    // Other forms
    { code: 'a tagged template, with a receiver and with one strings object for each place', body: 'const o = { v: 1, t(s: any, ...x: any[]) { return [this?.v, s.raw.join("|"), s[0], x]; } }; const f = () => ((s: any) => s)`x`; return [o.t`a${1}\\n${2}`, f() === f(), String.raw`\\u00${3}`];' },
    { code: 'an await and a yield inside arguments', body: 'const f = (a: any, b: any) => [a, b]; const g = function* (): any { return f(yield 1, yield 2); }; const it = g(); return [f(await 1, await Promise.resolve(2)), it.next(), it.next(5), it.next(6)];' },
    { code: 'an import() while no run goes on', body: "return (await import('node:path')).posix.basename('/a/b');" },
    { code: 'the functions of a promise', body: "const p = Promise.resolve(1); const { promise, resolve } = Promise.withResolvers<any>(); resolve(p); return [await promise, await p.then((x) => x + 1), await p.then(5 as any), await Promise.reject(new Error('off')).catch((error) => error.message), await p.finally(() => 9), await Promise.all([p, 2]), await Promise.allSettled([p, Promise.reject(3)]), await Promise.race([p]), await new Promise((done) => done(4))];" },
    { code: 'the errors of a promise', body: "const all: any[] = []; for (const f of [() => new (Promise as any)(), () => new Promise(() => { throw new Error('off'); }), () => (Promise as any).all(5), () => Promise.all([Promise.reject(new Error('one')), Promise.reject(new Error('two'))])]) { try { await f(); } catch (error: any) { all.push(error.message); } } return all;" },
    { code: 'the order of promise jobs', body: "const log: any[] = []; const p = Promise.reject(new Error('off')); await Promise.all([p.catch(() => log.push('caught')), Promise.resolve().then(() => log.push('then')), (async () => { await null; log.push('await'); })()]); return log;" },
    { code: 'the functions that only move values', body: "const l = [3, undefined, 2]; const out = l.concat([4], 5, [[6]]); out.push(7, 8); out.unshift(0); return [out, out.pop(), out.shift(), out.reverse(), out.at(-1), out.slice(1, 3), out.splice(0, 2, 'x'), out.flat(), out.with(0, 'y'), out.toSpliced(1, 1), out.toReversed(), [1, 2, 3].fill(9, 1), [1, 2, 3].copyWithin(0, 1), [...l.entries()], Array.from('ab'), Array.from({ length: 2 }), Array.of(1, 2), Object.entries({ a: 1 }), Object.fromEntries([['b', 2]]), Object.assign({ a: 1 }, null, { a: 2 }), Object.keys('ab'), Object.values({ get c() { return 3; } })];" },
    { code: 'the callbacks of a list, with all their arguments and their this', body: "const seen: any[] = []; const o = { k: 1 }; const l = [3, 1, 2]; l.forEach(function (this: any, ...all) { seen.push([this, ...all]); }, o); return [seen, l.some((x) => (x > 2 ? 'yes' : 0) as any), l.every(() => ''), l.filter((_x, i) => i % 2 as any), l.find((x) => x < 3), l.findIndex((x) => x > 5), l.findLast((x) => x < 3), l.toSorted(), l.toSorted((a, b) => b - a), l.sort((a, b) => (a > b) as any), l.reduce((a, b) => a + b), l.flatMap((x) => [x, [x]])];" },
    { code: 'a missing callback', body: 'const all: any[] = []; for (const name of ["map", "filter", "sort", "reduce"]) { try { ([1] as any)[name](5); } catch (error: any) { all.push(error.message); } } return all;' },
    { code: 'a callback of a built-in', body: 'return [3, 1, 2].map((x) => x * 2).filter((x) => x > 2).sort((a, b) => a - b);' },
    { code: 'an error that is made without new', body: "const E = Error; try { throw E('off'); } catch (error: any) { return [error.message, error instanceof Error, TypeError('x').name]; }" },
  ],
  ({ code, ...snippet }) =>
    test(`a call on plain values behaves as in JavaScript: ${code}`, async () => {
      using loader = new SnippetLoader();
      const plain = await loader.plain({ ...bare, kinds: [integer], ...snippet }, integer);
      const rewritten = await loader.rewritten({ ...bare, kinds: [integer], ...snippet }, integer);

      const wanted = await runAsRoute(plain, 1, 2);
      const actual = await runAsRoute(rewritten, 1, 2);

      assert.ok(wanted instanceof Returned, wanted.describe());
      assert.deepEqual(actual, wanted);
    }),
);

void test.each(
  [
    // Functions that only move values
    { code: 'at', body: 'return [v, w].at(-1);' },
    { code: 'slice and concat', body: 'return [v].concat([w], v).slice(1);' },
    { code: 'push, unshift, pop and shift', body: 'const out: any[] = [1]; out.push(v, w); out.unshift(w); return [out.pop(), out.shift(), out];' },
    { code: 'splice and toSpliced', body: 'const out = [v, w, 1]; return [out.toSpliced(1, 1), out.splice(0, 1, w), out];' },
    { code: 'reverse, toReversed and with', body: 'return [[v, w].reverse(), [v, w].toReversed(), [v, 1].with(1, w)];' },
    { code: 'fill and copyWithin', body: 'return [[1, 2, 3].fill(v, 1), [v, w, 1].copyWithin(0, 1)];' },
    { code: 'flat', body: 'return [v, [w, [v]]].flat();' },
    { code: 'entries, keys and values of a list', body: 'return [[...[v].entries()], [...[v].keys()], [...[v].values()]];' },
    { code: 'Array.from and Array.of', body: 'return [Array.from([v, w]), Array.of(v, w)];' },
    { code: 'Object.entries, keys, values and getOwnPropertyNames', body: 'const o = { a: v, b: [w] }; return [Object.entries(o), Object.keys(o), Object.values(o), Object.getOwnPropertyNames(o)];' },
    { code: 'Object.fromEntries and Object.assign', body: "return [Object.fromEntries([['a', v]]), Object.assign({ a: 1 }, { b: w }, null)];" },
    // Functions that read each result of a callback. The plain inputs have both answers.
    { code: 'filter', body: 'return [v, w, 3].filter((x) => x > 1);' },
    { code: 'find and findLast', body: 'return [[v, w].find((x) => x > 1), [v, w].findLast((x) => x > 1)];' },
    { code: 'some and every', body: 'return [[v, w].some((x) => x > 1), [v, w].every((x) => x > 1)];' },
    { code: 'sort with a comparer', body: 'return [v, 2, w].sort((a, b) => b - a);' },
    { code: 'flatMap', body: 'return [v, w].flatMap((x) => (x > 1 ? [x, x] : x));' },
  ],
  ({ code, ...snippet }) =>
    test(`a function of a list or an object gives every result of JavaScript on unknown values: ${code}`, async () => {
      using loader = new SnippetLoader();
      const judge = new Judge(await startSmt(), loader, new Deadline(5_000));

      const outcome = await judge.judge({ ...bare, kinds: [integer], ...snippet }, integer);

      assert.equal(outcome.describe(), 'FOLLOWED');
    }),
);

void test.each(
  [
    // Here a moving function reads what it gets
    { code: 'a place that is not known', body: 'return [1, 2].at(v);', call: `[1, 2].at(…) ${unknownValue}` },
    { code: 'a count that is not known', body: 'return [1, 2].slice(0, v);', call: `[1, 2].slice(…) ${unknownValue}` },
    { code: 'the name of a property that is not known', body: 'return Object.fromEntries([[v, 1]]);', call: `Object.fromEntries(…) ${unknownValue}` },
    { code: 'the properties of an unknown value', body: 'return Object.keys(v);', call: `Object.keys(…) ${unknownValue}` },
    { code: 'an unknown value whose properties are copied', body: 'return Object.assign({}, v);', call: `Object.assign(…) ${unknownValue}` },
    { code: 'a sort without a comparer', body: 'return [v, w].sort();', call: `[v, w].sort() ${unknownValue}` },
    { code: 'a native function as the callback', body: 'return [v].map(Boolean);', call: '[v].map(…) with a function that is not code of the app' },
    { code: 'a source with a function for each element', body: 'return Array.from([v], (x) => x);', call: 'Array.from(…) with a function' },
    { code: 'an optional call', body: 'const f: any = Boolean; return f?.(v);', call: `f(…), which is Boolean, ${unknownValue}` },
    { code: 'a call behind an optional chain', body: "const o: any = { list: [1] }; return o?.list?.includes(v);", call: `o?.list?.includes(…) ${unknownValue}` },
    { code: 'a method that an unknown value does not have', body: 'return (v as any).trim();', call: `v.trim() ${unknownValue}` },
    { code: 'an optional call of a method that an unknown value does not have', body: "return (v as any).toFixed?.(1) ?? 'none';", call: `v.toFixed(…) ${unknownValue}` },
    { code: 'the same behind a chain in parentheses', body: "const o: any = { a: v }; return (o?.a.toFixed)?.(1) ?? 'none';", call: `o?.a.toFixed(…) ${unknownValue}` },
    { code: 'a tagged template', body: 'return String.raw`a${v}`;', call: `String.raw\`…\` ${unknownValue}` },
    { code: 'super() of a class that is not of the app', body: 'class S extends Set<any> { constructor(x: any) { super([x]); } } return new S(v).has(1);', call: `super(…), which is Set, ${unknownValue}` },
    { code: 'the hidden super() of a class without a constructor', body: 'class S extends Set<any> {} return new S([v]).has(1);', call: `super(…), which is Set, ${unknownValue}` },
    { code: 'a method of super', body: 'class S extends Set<any> { override has(x: any) { return super.has(x); } } return new S([1]).has(v);', call: `super.has(…) ${unknownValue}` },
    { code: 'another name for a built-in', body: 'const D = Date; return D.now() > v;', call: 'D.now(), which is Date.now,' },
    { code: 'a value deep inside an argument', body: 'return JSON.stringify([{ a: new Map([[1, 2]]) }, { b: [v] }]);', call: `JSON.stringify(…) ${unknownValue}` },
    { code: 'a function deep inside an argument', body: 'return JSON.stringify({ a: { toJSON: () => v } });', call: 'JSON.stringify(…) with a function' },
    { code: 'a getter in an argument', body: 'return JSON.stringify({ get a() { return v; } });', call: 'JSON.stringify(…) with a function' },
    { code: 'a generator in an argument', body: 'const g = function* () { yield v; }; return new Set(g()).size;', call: 'new Set(…) with a value that the checker cannot look into' },
    { code: 'an object with a private field in an argument', body: 'class P { #x: any; constructor(x: any) { this.#x = x; } toString() { return this.#x > 1; } } return String(new P(v));', call: 'String(…) with a value that the checker cannot look into' },
    { code: 'the call of a bound function', body: 'const f = (x: any) => x; return f.bind(null, v)();', call: 'f.bind(…)' },
    { code: 'a function from a module', setup: "import * as z from 'zod';", body: 'return z.number().safeParse(v).success;', call: 'z.number() of "zod"' },
  ],
  ({ code, call, ...snippet }) =>
    test(`a call on an unknown value is refused by its name: ${code}`, async () => {
      using loader = new SnippetLoader();
      const judge = new Judge(await startSmt(), loader, new Deadline(5_000));

      const outcome = await judge.judge({ ...bare, kinds: [integer], ...snippet }, integer);

      assert.equal(outcome.describe(), `REFUSED: the call of ${call}: ${noModel}`.replace(',: ', ': '));
    }),
);

void test('an import() in a handler is refused by its name', async () => {
  using loader = new SnippetLoader();
  const judge = new Judge(await startSmt(), loader, new Deadline(5_000));

  const outcome = await judge.judge({ ...bare, kinds: [integer], body: "return (await import('node:path')).posix.sep;" }, integer);

  assert.equal(outcome.describe(), `REFUSED: the call of import(…): ${noModel}`);
});
