import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { Deadline } from '../../src/host/deadline.ts';
import { TransactionalHost } from '../../src/host/transactional-host.ts';
import { database, defineApp, integer, table } from '../../src/index.ts';
import { startSmt } from '../../src/smt/smt.ts';
import { SqliteDatabase } from '../../src/store/sqlite-database.ts';
import { assertNeverAnother } from './async-javascript.ts';
import type { AsyncOutcome } from './async-javascript.ts';
import { EVERY_ROUTE, proofOf } from './text-apps.ts';

// The values that the functions of one request hand on: `c.set(name, value)`, `c.get(name)` and `c.var.name`.

/** Adds the routes of a small app. The real host runs it on SQLite, and the interpreter reads its text. */
type Register = (app: any, wrong: (c: any) => Promise<void>) => void;

/** The schema of text-apps.ts. */
const schema = database({ tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }) });

/** What the table holds before the request. Each world keeps the invariant. */
const WORLDS = [[], [{ total: 5, done: 1 }], [{ total: 5, done: 5 }], [{ total: 1, done: 0 }, { total: 2, done: 2 }, { total: 3, done: 0 }, { total: 4, done: 4 }]];

/** What a proof must say of `POST /a`: whether two real requests, one after the other, break the invariant in one of the worlds. */
async function realLabel(register: Register): Promise<'PROVED' | 'VIOLATED'> {
  for (const tasks of WORLDS) {
    const app = defineApp(schema);
    register(app, async (c) => c.env.tasks.insert({ total: 0, done: 1 }));
    const store = new SqliteDatabase(schema);
    const before = store.begin();
    for (const task of tasks) await before.tables['tasks']?.insert(task);
    before.commit();
    const host = new TransactionalHost(app, store, new Deadline(5_000));
    for (let count = 0; count < 2; count += 1) await host.request('/a', { method: 'POST' });
    if (!store.view()['tasks']?.every((task) => Number(task['done']) <= Number(task['total']))) return 'VIOLATED';
  }
  return 'PROVED';
}

interface FollowedApp {
  readonly what: string;
  readonly register: Register;
  readonly label: 'PROVED' | 'VIOLATED';
}

const followedApps: readonly FollowedApp[] = [
  // A middleware reads, and the handler decides.
  {
    what: 'a row from a middleware, and a handler that writes the right number',
    register: (app) => {
      app.use(async (c: any, next: any) => {
        const task = await c.env.tasks.get(1);
        if (!task) return c.json({}, 404);
        c.set('task', task);
        await next();
      });
      app.post('/a', async (c: any) => {
        const task = c.get('task');
        await c.env.tasks.update(1, { done: task.total });
        return c.json({});
      });
    },
    label: 'PROVED',
  },
  {
    what: 'a row from a middleware, and a handler that writes one too many',
    register: (app) => {
      app.use(async (c: any, next: any) => {
        const task = await c.env.tasks.get(1);
        if (!task) return c.json({}, 404);
        c.set('task', task);
        await next();
      });
      app.post('/a', async (c: any) => {
        await c.env.tasks.update(1, { done: c.get('task').total + 1 });
        return c.json({});
      });
    },
    label: 'VIOLATED',
  },
  {
    what: 'the same row by c.var, and a handler that writes the right number',
    register: (app) => {
      app.use(async (c: any, next: any) => {
        const task = await c.env.tasks.get(1);
        if (!task) return c.json({}, 404);
        c.set('task', task);
        await next();
      });
      app.post('/a', async (c: any) => {
        const { task } = c.var;
        if (c.get('task').total === c.var.task.total) await c.env.tasks.update(1, { done: task.total });
        return c.json({});
      });
    },
    label: 'PROVED',
  },
  {
    what: 'the same row by c.var, and a handler that writes one too many',
    register: (app) => {
      app.use(async (c: any, next: any) => {
        const task = await c.env.tasks.get(1);
        if (!task) return c.json({}, 404);
        c.set('task', task);
        await next();
      });
      app.post('/a', async (c: any) => {
        await c.env.tasks.update(1, { done: c.var.task.total + 1 });
        return c.json({});
      });
    },
    label: 'VIOLATED',
  },
  {
    what: 'a guard that sets a value on one path, and a handler that is wrong on that one',
    register: (app, wrong) => {
      app.use(async (c: any, next: any) => {
        if ((await c.env.tasks.count()) > 3) c.set('isFull', true);
        await next();
      });
      app.post('/a', async (c: any) => {
        if (c.get('isFull')) await wrong(c);
        return c.json({});
      });
    },
    label: 'VIOLATED',
  },
  {
    what: 'a guard that sets a value on one path, and a handler that is wrong only without the value on that path',
    register: (app, wrong) => {
      app.use(async (c: any, next: any) => {
        if ((await c.env.tasks.count()) > 3) c.set('isFull', true);
        await next();
      });
      app.post('/a', async (c: any) => {
        if ((await c.env.tasks.count()) > 3 && c.var.isFull !== true) await wrong(c);
        if ((await c.env.tasks.count()) <= 3 && c.var.isFull !== undefined) await wrong(c);
        return c.json({});
      });
    },
    label: 'PROVED',
  },
  // Which value the handler sees.
  {
    what: 'a name that nobody set, which is undefined',
    register: (app, wrong) => {
      app.use(async (c: any, next: any) => {
        c.set('other', 1);
        await next();
      });
      app.post('/a', async (c: any) => {
        if (c.get('none') !== undefined || c.var.none !== undefined) await wrong(c);
        return c.json({});
      });
    },
    label: 'PROVED',
  },
  {
    what: 'a write behind the question whether a name that nobody set is undefined',
    register: (app, wrong) => {
      app.post('/a', async (c: any) => {
        if (c.get('none') === undefined && c.var.none === undefined) await wrong(c);
        return c.json({});
      });
    },
    label: 'VIOLATED',
  },
  {
    what: 'a value that is set behind next(), which the handler does not see and a middleware in front does',
    register: (app, wrong) => {
      app.use(async (c: any, next: any) => {
        await next();
        if (c.get('late') !== 1) await c.none.none;
      });
      app.use(async (c: any, next: any) => {
        await next();
        c.set('late', 1);
      });
      app.post('/a', async (c: any) => {
        if (c.get('late') !== undefined) await wrong(c);
        return c.json({});
      });
    },
    label: 'PROVED',
  },
  {
    what: 'two middleware that set one name, where the last one wins',
    register: (app, wrong) => {
      app.use(async (c: any, next: any) => {
        c.set('by', 'first');
        await next();
      });
      app.use(async (c: any, next: any) => {
        c.set('by', 'last');
        await next();
      });
      app.post('/a', async (c: any) => {
        if (c.get('by') !== 'last' || c.var.by !== 'last') await wrong(c);
        return c.json({});
      });
    },
    label: 'PROVED',
  },
  {
    what: 'a value of the request before, which the next request does not see',
    register: (app, wrong) => {
      app.post('/a', async (c: any) => {
        if (c.get('seen')) await wrong(c);
        // More than one path, and each of them starts with an empty map.
        if ((await c.env.tasks.count()) > 1) c.set('seen', 1);
        c.set('seen', 2);
        return c.json({});
      });
    },
    label: 'PROVED',
  },
  // The error handler and the notFound handler see the map of the request.
  {
    what: 'a value that is set before the only function of a request throws, and an error handler that reads it',
    register: (app, wrong) => {
      app.onError((_error: any, c: any) => c.json({}, c.get('status') ?? 500));
      app.post('/a', async (c: any) => {
        await wrong(c);
        c.set('status', 409);
        throw new Error('no');
      });
    },
    label: 'VIOLATED',
  },
  {
    what: 'a value that a middleware set before the handler throws, and an error handler that reads it',
    register: (app, wrong) => {
      app.onError((_error: any, c: any) => c.json({}, c.var.status ?? 500));
      app.use(async (c: any, next: any) => {
        c.set('status', 409);
        await next();
      });
      app.post('/a', async (c: any) => {
        await wrong(c);
        throw new Error('no');
      });
    },
    label: 'VIOLATED',
  },
  {
    what: 'an error handler that sets a value, which a middleware reads behind next()',
    register: (app, wrong) => {
      app.onError((_error: any, c: any) => {
        const isAgain = c.get('hasFailed') === true;
        c.set('hasFailed', true);
        return c.json({}, isAgain ? 500 : 409);
      });
      app.use(async (c: any, next: any) => {
        await next();
        if (c.get('hasFailed')) throw new Error('again');
      });
      app.post('/a', async (c: any) => {
        await wrong(c);
        throw new Error('no');
      });
    },
    label: 'PROVED',
  },
  {
    what: 'a notFound handler that reads a value and sets one',
    register: (app, wrong) => {
      app.notFound((c: any) => {
        c.set('isMissing', true);
        return c.json({}, c.get('status'));
      });
      app.post('/a', async (c: any) => {
        await wrong(c);
        c.set('status', 500);
        const answer = await c.notFound();
        return c.get('isMissing') ? answer : c.json({});
      });
    },
    label: 'PROVED',
  },
  {
    what: 'a chain that ends in notFound, which reads a value and hands it back to the middleware',
    register: (app) => {
      app.notFound((c: any) => {
        c.set('seen', c.get('status'));
        return c.json({}, 404);
      });
      app.use(async (c: any, next: any) => {
        c.set('status', 404);
        await next();
        if (c.get('seen') !== 404) await c.none.none;
      });
      app.post('/a', async (_c: any, next: any) => {
        await next();
      });
    },
    label: 'PROVED',
  },
  // A function in the map works for the one that calls it.
  {
    what: 'a function from a middleware that writes, and a handler that calls it by c.get()',
    register: (app) => {
      app.use(async (c: any, next: any) => {
        c.set('add', async (done: number) => c.env.tasks.insert({ total: 3, done }));
        await next();
      });
      app.post('/a', async (c: any) => {
        await c.get('add')(3);
        return c.json({});
      });
    },
    label: 'PROVED',
  },
  {
    what: 'a function from a middleware that writes one too many, and a handler that calls it by c.var',
    register: (app) => {
      app.use(async (c: any, next: any) => {
        c.set('add', async (done: number) => c.env.tasks.insert({ total: 3, done }));
        await next();
      });
      app.post('/a', async (c: any) => {
        await c.var.add(4);
        return c.json({});
      });
    },
    label: 'VIOLATED',
  },
];

void test.each(followedApps, ({ what, register, label }) =>
  test(`values: with ${what} the route is ${label}, as in the real Hono`, async () => {
    const real = await realLabel(register);
    const proof = await proofOf(`(${register})(app, wrong);`);

    assert.equal(real, label);
    assert.deepEqual(proof, { 'POST /a': label });
  }),
);

interface Program {
  readonly body: string;
  readonly returned: unknown;
}

// Each program runs on the context of the real Hono too.
void test.each(
  [
    { body: "c.set('a', 1); return [c.get('a'), c.var.a, c.var['a'], c.get('b'), c.var.b, c.set('a', 2), c.get('a')];", returned: [1, 1, 1, undefined, undefined, undefined, 2] },
    { body: "c.set('a', 1); c.set('a'); return c.get('a', 5);", returned: undefined },
    { body: "const name = 'a' + 1; c.set(name, 2); return [c.get('a1'), c.var[name]];", returned: [2, 2] },
    { body: "c.set('1', 2); return [c.var[1], c.var['1']];", returned: [2, 2] },
    { body: "c.set('a', 1); const { a, b = 3, a: { d } = {} } = c.var; return [a, b, d];", returned: [1, 3, undefined] },
    // `c.var` is a new object at each read.
    { body: "c.set('a', 1); const before = c.var; c.set('a', 2); return [before.a, c.var.a];", returned: [1, 2] },
    { body: "const before = c.var; c.set('a', 2); return before.a;", returned: undefined },
    // The value is the very one that was put in.
    { body: "const o = { n: 1 }; c.set('o', o); c.get('o').n = 5; o.n += 1; return [c.var.o.n, c.get('o') === o];", returned: [6, true] },
    // The names of `Object.prototype`. A map has none of them.
    { body: "return ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'].map((name) => c.get(name));", returned: [undefined, undefined, undefined, undefined, undefined] },
    { body: "c.set('constructor', 1); c.set('__proto__', 2); return [c.get('constructor'), c.get('__proto__')];", returned: [1, 2] },
    { body: "c.set('toString', 1); c.set('valueOf', undefined); return [c.var.toString, c.var.valueOf];", returned: [1, undefined] },
    // The function is read before the values of its call run.
    { body: "c.set('f', () => 1); return [c.var.f(c.set('f', () => 2)), c.var.f()];", returned: [1, 2] },
    { body: "c.set('f', Math.max); return [c.var.f(1, 2), c.get('f')(3, 4), c.var.g?.(1)];", returned: [2, 4, undefined] },
    // After an `await`
    { body: "const f = async () => { await 0; c.set('a', 1); }; await f(); return c.get('a');", returned: 1 },
    { body: "await 0; c.set('a', 1); await 0; c.set('a', c.get('a') + 1); return c.var.a;", returned: 2 },
    { body: "const f = async (x) => { await 0; c.set('a', x); return c.get('a'); }; return [await f(1), await f(2), c.get('a')];", returned: [1, 2, 2] },
    { body: "await Promise.all([(async () => { await 0; c.set('a', 1); })()]); return c.get('a');", returned: 1 },
    { body: "c.set('a', 1); const read = async () => { await 0; return c.get('a'); }; return await Promise.all([read(), read()]);", returned: [1, 1] },
    { body: "try { c.set('a', 1); throw 'no'; } catch { c.set('b', c.get('a')); } return c.var.b;", returned: 1 },
  ] satisfies readonly Program[],
  ({ body, returned }: Program) =>
    test(`values: ${body} gives what the real Hono gives`, async () => {
      const smt = await startSmt();

      const { real, refusal } = await assertNeverAnother(smt, body);

      assert.deepEqual(real, { returned });
      assert.equal(refusal, undefined);
    }),
);

interface SharedProgram {
  readonly body: string;
  /** What the real Hono gives, in the order of the promise jobs of Node.js. */
  readonly real: AsyncOutcome;
  /** The start of the reason. */
  readonly why: string;
}

const SHARED = 'one element of "Promise.all" changes something that is older than itself, and another element can see that';
const WAITING = 'while a promise is not awaited yet, the code changes the values of the context, which is older than the promise';

// The interpreter runs the calls one after the other, and that would give another result here.
void test.each(
  [
    { body: "const set = async () => { await 0; c.set('a', 1); }; const read = async () => c.get('a'); return await Promise.all([set(), read()]);", real: { returned: [undefined, undefined] }, why: SHARED },
    { body: "const set = async () => { c.set('a', 1); }; const read = async () => c.get('a'); return await Promise.all([set(), read()]);", real: { returned: [undefined, 1] }, why: SHARED },
    { body: "const set = () => c.set('a', 1); const f = async () => { await 0; set(); }; return await Promise.all([f(), c.get('a')]);", real: { returned: [undefined, undefined] }, why: SHARED },
    { body: "c.set('n', 0); const add = async () => { const n = c.get('n'); await 0; c.set('n', n + 1); }; await Promise.all([add(), add()]); return c.get('n');", real: { returned: 1 }, why: WAITING },
    { body: "const set = async () => { c.set('a', 1); }; const read = async () => { await 0; return c.get('a'); }; return await Promise.all([read(), set()]);", real: { returned: [1, undefined] }, why: WAITING },
    { body: "const read = async () => { await 0; return c.var.a; }; return await Promise.all([read(), (c.set('a', 1), 2)]);", real: { returned: [1, 2] }, why: WAITING },
    { body: "const set = async () => { await 0; c.set('a', 1); }; const f = async () => { try { return set(); } finally { c.set('b', c.get('a')); } }; await f(); return c.get('b');", real: { returned: undefined }, why: 'a "finally" runs before the promise that is returned' },
    // JavaScript calls a `then` that it finds.
    { body: "c.set('then', (go) => go(7)); return await c.var;", real: { returned: 7 }, why: 'an object with a function "then" stands where JavaScript calls that function' },
    { body: "c.set('then', (go) => go(7)); const f = async () => c.var; return await f();", real: { returned: 7 }, why: 'an object with a function "then" stands where JavaScript calls that function' },
  ] satisfies readonly SharedProgram[],
  ({ body, real, why }: SharedProgram) =>
    test(`values: ${body} is refused: ${why}`, async () => {
      const smt = await startSmt();

      const found = await assertNeverAnother(smt, body);

      assert.deepEqual(found.real, real);
      assert.equal(found.refusal?.slice(0, why.length), why);
    }),
);

const WRONG_ROUTE = "app.post('/a', async (c) => { await wrong(c); return c.json({}); });";
const ROWS = 'const task: any = await c.env.tasks.get(1); if (!task) return c.json({}, 404);';
const CLASS_NAME = 'which leads to a class';

// The body of a middleware. Each refusal stands on line 3.
void test.each(
  [
    // The name
    { body: 'c.set(1, 1);', reason: 'the interpreter follows c.set() only with a known text as the name, and it gets the number 1' },
    { body: 'c.set();', reason: 'the interpreter follows c.set() only with a known text as the name, and it gets undefined' },
    { body: 'c.set({}, 1);', reason: 'the interpreter follows c.set() only with a known text as the name, and it gets an object' },
    { body: 'c.get(null);', reason: 'the interpreter follows c.get() only with a known text as the name, and it gets null' },
    { body: 'c.set(crypto.randomUUID(), 1);', reason: 'the interpreter follows c.set() only with a known text as the name, and it gets an unknown text' },
    { body: 'c.get(crypto.randomUUID());', reason: 'the interpreter follows c.get() only with a known text as the name, and it gets an unknown text' },
    { body: `${ROWS} c.get(task.done);`, reason: 'the interpreter follows c.get() only with a known text as the name, and it gets an unknown whole number' },
    { body: 'c.var[crypto.randomUUID()];', reason: 'the interpreter has no model for a property whose name is an unknown text' },
    // What every object has from its class
    { body: 'c.var.toString;', reason: 'the interpreter has no model for "c.var.toString"' },
    { body: "c.var.hasOwnProperty('a');", reason: 'the interpreter has no model for "c.var.hasOwnProperty"' },
    { body: 'c.var.constructor;', reason: `the interpreter does not follow the property "constructor", ${CLASS_NAME}` },
    { body: "c.set('constructor', 1); c.var.constructor;", reason: `the interpreter does not follow the property "constructor", ${CLASS_NAME}` },
    { body: 'c.var.__proto__;', reason: `the interpreter does not follow the property "__proto__", ${CLASS_NAME}` },
    // `c.var` only reads a name
    { body: 'c.var = {};', reason: 'the interpreter does not write the property "var" of an object of a class' },
    ...[
      'c.var.x = 1;',
      'c.var.x += 1;',
      'delete c.var.x;',
      '({ ...c.var });',
      'const { x, ...rest } = c.var;',
      'const [x] = c.var;',
      "'x' in c.var;",
      'for (const name in c.var) name;',
      'if (c.var) await wrong(c);',
      'if (!c.var) await wrong(c);',
      'if (c.var === c.var) await wrong(c);',
      'typeof c.var;',
      '`${c.var}`;',
      'c.var instanceof Error;',
      'c.var?.x;',
      `${ROWS} const held = c.var; if (task.done > 1 && held === 1) await wrong(c);`,
    ].map((body) => ({ body, reason: 'the interpreter follows c.var only where the code reads a name of it, such as c.var.user' })),
    { body: 'Object.keys(c.var);', reason: 'the interpreter does not call Object.keys with an object that it cannot look into' },
    { body: 'Object.assign({}, c.var);', reason: 'the interpreter does not call Object.assign with an object that it cannot look into' },
    { body: 'JSON.stringify(c.var);', reason: 'the interpreter does not call JSON.stringify with an object that it cannot look into' },
    { body: 'return c.json(c.var);', reason: 'the interpreter does not give an object that it cannot look into to c.json()' },
    // Both functions are no values.
    { body: 'const { set } = c;', reason: 'the interpreter has no model for "c.set"' },
    { body: 'const { get } = c;', reason: 'the interpreter has no model for "c.get"' },
    // The check runs this code once for all rows.
    {
      body: "for (const each of await c.env.tasks.where(() => true)) c.set('id', each.id);",
      reason: 'a loop over rows may change only its row and what the body itself made, because the check runs the body once for all rows, but it changes the values of the context',
      end: '. Use sum() or count() for a total',
    },
    { body: "await c.env.tasks.where((each: any) => { c.set('id', 1); return true; });", reason: 'a filter must only compute, because the check runs it once for all rows, but it changes the values of the context' },
    // What the map may not hold
    { body: "c.set('app', app);", reason: 'the interpreter does not follow this use of the app' },
    { body: "c.set('next', next);", reason: 'the interpreter does not follow this use of the second value of a handler, which leads to the next handler' },
    { body: "c.set('p', c.env.tasks.count());", reason: 'the interpreter follows a promise only in "await", in the "return" of an async function and in "await Promise.all(list)"' },
  ],
  ({ body, reason, end = '' }: { readonly body: string; readonly reason: string; readonly end?: string }) =>
    test(`values: ${body} in a middleware is refused`, async () => {
      const proof = await proofOf(`app.use(async (c: any, next: any) => {\n${body} await next(); });\n${WRONG_ROUTE}`);

      assert.deepEqual(proof, { 'POST /a': `UNKNOWN: ${reason} (main.ts:3)${end}` });
    }),
);

void test('values: a loop over rows and a filter may read a value', async () => {
  const proof = await proofOf(`app.use(async (c: any, next: any) => { c.set('least', 1); await next(); });
    const body = (most: number) => async (c: any) => { for (const task of await c.env.tasks.where((each: any) => each.total >= c.get('least'))) if (task.total === c.var.least) await c.env.tasks.update(task.id, { done: most }); return c.json({}); };
    app.post('/right', body(1)); app.post('/bug', body(2));`);

  assert.deepEqual(proof, { 'POST /right': 'PROVED', 'POST /bug': 'VIOLATED' });
});

const RIGHT = "app.post('/right', (c) => c.json({}));";

void test('values: a function that writes is refused when a middleware calls it out of the map', async () => {
  const proof = await proofOf(`const add = async (c: any) => {\nawait c.env.tasks.insert({ total: 1, done: 1 }); };
    app.use(async (c: any, next: any) => { c.set('add', add); await next(); }); app.use('/bug', async (c: any, next: any) => { await c.var.add(c); await next(); });
    app.post('/bug', (c) => c.json({}));`);

  assert.deepEqual(proof, {
    'POST /bug': 'UNKNOWN: a middleware calls insert() of the table "tasks", and a middleware reads and decides: only the last function of a route writes, and only when it takes no next() (main.ts:3)',
  });
});

// The map holds the very object of the module.
void test.each(["c.get('limits').most = 1;", 'c.var.limits.most = 1;', 'const { limits } = c.var; limits.most = 1;', "c.get('list').push(1);", 'c.var.list.sort();'], (write) =>
  test(`values: ${write} changes an object of the module that a middleware put into the map`, async () => {
    const name = write.includes('list') ? 'list' : 'limits';
    const proof = await proofOf(`const limits = { most: 3 }; const list = [1];
app.use(async (c: any, next: any) => { c.set('limits', limits); c.set('list', list); await next(); }); app.post('/writes', (c: any) => {\n${write} return c.json({}); });
app.post('/reads', async (c) => { if (${name === 'list' ? 'list.length' : 'limits.most'} !== ${name === 'list' ? 1 : 3}) await wrong(c); return c.json({}); }); ${RIGHT}`);

    const reason = `a request changes the object in "${name}" of the module (main.ts:2), and a later request finds the change (main.ts:4)`;
    const doubt = `the interpreter does not follow POST /writes to its end, because ${reason}${EVERY_ROUTE}`;
    assert.ok(typeof proof === 'object', String(proof));
    assert.equal(proof['POST /writes'], `UNKNOWN: ${reason}`);
    // The middleware reads the object for this route too.
    assert.equal(proof['POST /right'], `UNKNOWN: it reads the object in "${name}" of the module (main.ts:2), and POST /writes changes that: ${doubt}`);
  }),
);

void test('values: an app object and a value of a package stay refused when they come out of the map inside an object', async () => {
  const proof = await proofOf(`import * as zod from 'zod'; const box: any = { app, text: zod.string() }; app.use(async (c: any, next: any) => { c.set('box', box); await next(); });
app.post('/app', (c: any) => {\nconst held = c.get('box').app; return c.json({}); }); app.post('/package', (c: any) => { c.var.box.text.parse('a'); return c.json({}); });`);

  assert.deepEqual(proof, {
    'POST /app': 'UNKNOWN: the interpreter does not follow this use of the app (main.ts:4)',
    'POST /package': 'UNKNOWN: the interpreter has no model for zod.string(…), which comes from the library "zod" (main.ts:4)',
  });
});

// The requests that reach no handler run the chain too, and each run starts with an empty map.
void test('values: a request without a route starts with an empty map', async () => {
  const chain = (question: string): string => `app.use(async (c: any, next: any) => { if (c.get('seen') ${question} undefined)\nc.req.path; c.set('seen', 1); await next(); }); ${RIGHT}`;

  assert.deepEqual(await proofOf(chain('!==')), { 'POST /right': 'PROVED' });
  assert.deepEqual(await proofOf(chain('===')), { 'POST /right': 'UNKNOWN: the interpreter has no model for "c.req.path" (main.ts:3)' });
});

void test('values: a refusal behind a value leaves no route of the app PROVED', async () => {
  const proof = await proofOf(`app.use('/a', async (c: any, next: any) => { c.set('user', 1); await next(); }); app.post('/a', (c: any) => { if (c.get('user') === 1)\nc.req.path; return c.json({}); }); ${RIGHT}`);

  const reason = 'the interpreter has no model for "c.req.path" (main.ts:3)';
  assert.deepEqual(proof, { 'POST /a': `UNKNOWN: ${reason}`, 'POST /right': `UNKNOWN: the interpreter does not follow POST /a to its end, because ${reason}${EVERY_ROUTE}` });
});
