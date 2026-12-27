import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { replayClock } from '../src/check/manual-clock.ts';
import { Deadline } from '../src/host/deadline.ts';
import { startSmt } from '../src/smt/smt.ts';
import { Returned } from './census/ending.ts';
import { Judge } from './census/judge.ts';
import { decimal, integer } from './census/kinds.ts';
import { runAsRoute } from './census/route.ts';
import { bare } from './census/snippet.ts';
import { SnippetLoader } from './census/snippet-loader.ts';

void test.each(
  [
    // The target of a compound assignment
    { code: 'a call in the target of +=', body: 'let calls = 0; const o = { a: 1 }; const f = () => { calls += 1; return o; }; f().a += 1; return [calls, o];' },
    { code: 'a step in the key of -=, *= and /=', body: 'const a = [1, 2, 3]; let i = 0; a[i++] -= 5; a[i++] *= 5; a[i++] /= 2; return [a, i];' },
    { code: 'a getter and a setter', body: "const log: any[] = []; const o = { get a() { log.push('get'); return 1; }, set a(x) { log.push(x); } }; const result = (o.a += 1); return [log, result];" },
    { code: 'a target that is read before the right side runs', body: 'const o = { a: 1 }; const slow = async () => { o.a = 50; return 1; }; o.a += await slow(); return o;' },
    { code: 'a target on null', body: "const o: any = null; const log: any[] = []; try { o.a += log.push('ran'); } catch (error: any) { return [error.message, log]; }" },
    { code: 'a frozen target', body: 'const o: any = Object.freeze({ a: 1 }); try { o.a += 1; } catch (error: any) { return [error.message, o]; }' },
    { code: 'a target in parentheses and with a type', body: 'let calls = 0; const o: any = { a: 1 }; const f = () => { calls += 1; return o; }; (f().a as any) += 1; f().a! -= 5; let x: any = 1; (x as any) *= 3; return [calls, o, x];' },
    { code: 'a pattern with default values and a rest', body: 'let a = 0; let rest: any; const o: any = {}; const f = (x: any) => { [a = 5, o.b = (a = 9), { [`k${(a += 1)}`]: o.c, ...rest }] = x; return [a, rest]; }; return [f([1, undefined, { k10: 2, d: 3 }]), f([undefined, 1, {}]), o];' },
    { code: 'a loop that writes to an outer place', body: 'let last = 0; const o: any = {}; const f = () => { for (last of [1, 2]); for (o.a of [3, 4]); for (o.k in { p: 1 }); }; f(); return [last, o];' },
    { code: 'a body of a loop whose variables a function changes, with a var and without a block', body: "const all: any[] = []; for (let [x, y = x] of [[1], [2, 5]] as any[]) { var sum: any = (sum ?? 0) + x; const up = (n = 1, more = () => (n += 1)) => { more(); y += n; x = y; }; up(); [1].forEach((n) => { n += y; all.push(n); }); all.push(x, sum); } let last = 0; for (const n of [1, 2]) [n].forEach((m) => { last += m; }); return [all, last, sum];" },
    { code: 'the writes of a class to its own object and to another one', body: 'class A { n = 1; static all = 0; #m = 2; constructor(n: any) { this.n += n; A.all++; } up(o: any) { (o as A).#m += this.#m; [this.n, o.n] = [o.n, this.n]; delete o.none?.a; return [o.#m, this.n, o.n]; } } class B extends A { k: any; constructor() { super(5); this.k = this.n; } } return [new A(1).up(new B()), new B().k, A.all];' },
    { code: 'the result of a delete, of a step and of an assignment', body: 'let n = 1; let g: any; const o: any = { a: 1 }; const f = () => [delete o.a, n++, ++n, (g = () => 1).name, (n = 7), o]; return f();' },
    { code: 'a private member', body: 'let calls = 0; class A { #n = 1; self() { calls += 1; return this; } up() { this.self().#n += 2; return this.#n; } } return [new A().up(), calls];' },
    { code: 'a member of super', body: "let calls = 0; const key = () => { calls += 1; return 'v'; }; class A { w = 0; get v() { return 1; } set v(x) { this.w += x; } } class B extends A { up() { super.v += 5; (super[key() as 'v'] as any) += 10; return this.w; } } return [new B().up(), calls];" },

    // `await` and `yield` on the right of && and ||
    { code: 'an await on the right of && and ||', body: "const f = async (x: any) => x; return [1 && (await f('r')), 0 && (await f('r')), '' || (await f('r')), 2 || (await f('r')), null && (await f('r'))];" },
    { code: 'two at once that wait for each other', body: 'const twice = async (n: any): Promise<any> => { await null; return n && (await half(n)); }; const half = async (n: any) => (await null) || n * 2; return Promise.all([twice(0), twice(1), twice(2)]);' },
    { code: 'a promise on the left', body: 'const p = Promise.resolve(3); return (p || (await p)) === p;' },
    { code: 'a yield on the right of && and ||', body: 'const g = function* (): any { const a = 1 && (yield 1); const b = a || (yield 2); return [a, b]; }; const it = g(); return [it.next(), it.next(0), it.next(8)];' },
    { code: 'an await in the name of a method on the right', body: "const f = async () => 'k'; const o: any = 1 && { [await f()]() { return 5; } }; return o.k();" },
    { code: 'an await inside a function on the right', body: 'const f: any = 1 && (async () => await 5); return f();' },
    { code: 'an arguments list on the right', body: 'const f = function (..._all: any[]) { return 1 && arguments.length; }; return f(1, 2);' },

    // Names that the checker used
    { code: 'a parameter $ and a parameter $calls', body: 'const f = ($: any, $calls: any) => { const g = () => $ + $calls; return g() > 2; }; return f(1, 2);' },
    { code: 'variables $ and $calls of the file', setup: 'const $ = 3; const $calls = 4; const $_1 = 5;', body: 'return $ + $calls + $_1 === 12;' },
    { code: 'an import with the name $', setup: "import { inspect as $ } from './more.ts';", files: { 'more.ts': 'export const inspect = (x: any) => x > 1;' }, body: 'return [$(1), $(2)];' },
    { code: 'the name $ written with an escape', body: 'const \\u0024 = 3; return \\u0024 === 3;' },
    { code: 'a member, a label and a shorthand property $', body: '$: for (const x of [1, 2]) { if (x > 1) break $; } const $ = 1; const o = { $ }; return o.$ === 1;' },

    // Names of the app that are also names of globals
    { code: 'a variable Date', body: 'const Date = { now: () => 5 }; return Date.now();' },
    { code: 'a parameter Date', body: 'const f = (Date: any) => [Date.now(), new Date(1).at]; class D { static now() { return 5; } at: any; constructor(at: any) { this.at = at; } } return f(D);' },
    { code: 'a function Date that is declared later', body: 'return new (Date as any)(4).at + new Date(4).at; function Date(this: any, at: any) { this.at = at; }' },
    { code: 'an import Date', setup: "import { Date } from './more.ts';", files: { 'more.ts': 'export const Date = { now: () => 5 };' }, body: 'return Date.now();' },
    { code: 'a variable fetch and a variable Math', body: "const fetch = () => 'mine'; const Math = { random: () => 4 }; return [fetch(), Math.random()];" },

    // Errors that the app catches
    { code: 'a catch that takes the error apart', body: "try { throw Object.assign(new Error('off'), { code: 5 }); } catch ({ message, code = 1, more = message + '!' }: any) { const all = [message, code, more]; message = 'mine'; return [all, message]; }" },
    { code: 'a catch without a name, inside another', body: "const error = 'mine', error_1 = 'mine too'; try { throw new Error('off'); } catch { try { throw error; } catch { return [error, error_1]; } }" },
    { code: 'a catch that declares its name again', body: "try { throw 'off'; } catch (e) { var e: any = [e, 'again']; } return e;" },
    { code: 'an await in a catch and in a finally', body: "const log: any[] = []; const f = async (x: any) => { await null; log.push(x); }; try { await f('try'); throw 'off'; } catch (e) { await f(e); } finally { await f('finally'); } return log;" },
    { code: 'a finally that returns, breaks and throws', body: "const f = () => { try { throw 'lost'; } finally { return 'returned'; } }; const g = () => { for (const x of [1, 2]) { try { throw x; } finally { break; } } return 'left'; }; const h = () => { try { throw 'lost'; } finally { throw 'other'; } }; try { h(); } catch (e) { return [f(), g(), e]; }" },
    { code: 'a finally after a catch that fails', body: "const log: any[] = []; const f = () => { try { throw 'first'; } catch (e) { log.push(e); throw 'second'; } finally { log.push('finally'); } }; try { f(); } catch (e) { return [e, log]; }" },
    { code: 'a finally without an error', body: "const log: any[] = []; const f = () => { try { return log.push('try'); } finally { log.push('finally'); } }; return [f(), log];" },

    // The minus sign
    { code: 'minus zero', body: 'const zero = 0; return [-zero, 1 / -zero, -(-zero)];' },
    { code: 'minus a BigInt', body: 'const five = 5n; return [-five, -5n];' },
    { code: 'minus a text and minus nothing', body: "const all: any[] = ['3', 'x', null, undefined, true]; return all.map((each) => -each);" },
  ],
  ({ code, ...snippet }) =>
    test(`${code} behaves after the rewrite as in JavaScript`, async () => {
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
    { code: 'the global Date beside a block with its own', setup: '', body: '{ const Date = { now: () => -5 }; Date.now(); } return Date.now();' },
    { code: 'a Date that the app only declares', setup: 'declare const Date: DateConstructor;', body: 'return Date.now();' },
    { code: 'a Date that the app declares as a global', setup: 'declare global { var Date: DateConstructor; } export {};', body: 'return Date.now();' },
    { code: 'a Date that is only a type', setup: 'interface Date { readonly mine: true }', body: 'return Date.now();' },
    { code: 'a Date from an import of types', setup: "import type { Date } from './more.ts';", body: 'return Date.now();' },
    { code: 'a Date that is imported as a type beside a value', setup: "import { type Date, one } from './more.ts';", files: { 'more.ts': 'export const one = 1; export interface Date { readonly mine: true }' }, body: 'return one && Date.now();' },
    { code: 'a namespace Date of types', setup: "import type * as Date from './more.ts';", body: 'return Date.now();' },
    { code: 'a default import Date of types', setup: "import type Date from './more.ts';", body: 'return Date.now();' },
  ],
  ({ code, ...snippet }) =>
    test(`${code} is the clock of the checker`, async () => {
      using loader = new SnippetLoader();
      const rewritten = await loader.rewritten({ ...bare, kinds: [integer], ...snippet }, integer);

      const ending = await runAsRoute(rewritten, 1, 2);

      assert.deepEqual(ending, new Returned(replayClock.now()));
    }),
);

void test.each(
  [
    { code: 'an effect on the right of &&', kind: integer, body: 'let n = 0; TEST(v) && (n += 1); return n;', outcome: 'FOLLOWED' },
    { code: 'an effect on the right of ||', kind: integer, body: 'const seen: any[] = []; TEST(v) || seen.push(1); return seen;', outcome: 'FOLLOWED' },
    { code: 'an effect behind two conditions', kind: integer, body: 'let n = 0; (TEST(v) && TEST(w)) || (n += 1); return n;', outcome: 'FOLLOWED' },
    { code: 'a right side that is no condition', kind: integer, body: "return [TEST(v) && 'yes', TEST(v) || 'no'];", outcome: 'FOLLOWED' },
    { code: 'a name on the right that holds no condition', kind: integer, body: "const yes: any = 'yes'; const nothing: any = undefined; return [TEST(v) && yes, TEST(w) || nothing, TEST(v) && (TEST(w) && yes)];", outcome: 'FOLLOWED' },
    { code: 'an await on the right of a condition', kind: integer, body: 'let n = 0; const f = async () => (n += 1); return [TEST(v) && (await f()), TEST(w) || (await f()), n];', outcome: 'FOLLOWED' },
    // A path that no request takes could reach a refusal, so the side that is decided is not asked again.
    { code: 'a condition that is decided once', kind: integer, body: "let x: any = 'text'; if (TEST(v) && (x = 5)) return v - x; return 'end';", outcome: 'FOLLOWED' },
    { code: 'an await on the right of a value that is no condition', kind: integer, body: 'const f = async () => 1; return v && (await f());', outcome: 'REFUSED: "&&" on a value that is not a condition' },
    { code: 'the sign of a decimal zero', kind: decimal, body: 'return 1 / -v;', outcome: 'FOLLOWED' },
    { code: 'a compound assignment of an unknown value', kind: integer, body: 'let calls = 0; const o: any = { a: v }; const f = () => { calls += 1; return o; }; f().a -= w; return [calls, o.a];', outcome: 'FOLLOWED' },
  ],
  ({ code, kind, body, outcome }) =>
    test(`on symbolic values: ${code} is ${outcome.split(':')[0]}`, async () => {
      using loader = new SnippetLoader();
      const judge = new Judge(await startSmt(), loader, new Deadline(5_000));

      const answer = await judge.judge({ ...bare, kinds: [kind], body }, kind);

      assert.equal(answer.describe(), outcome);
    }),
);
