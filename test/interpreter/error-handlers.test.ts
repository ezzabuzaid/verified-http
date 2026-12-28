import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import * as z from 'zod';
import { database, defineApp, input } from '../../src/index.ts';
import { EVERY_ROUTE, proofOf } from './text-apps.ts';

const IMPORT = "import { HTTPException } from 'hono/http-exception';";

/** A route that writes wrongly and then ends in this way. The code of the app beside it begins on line 3. */
function proofOfEnd(code: string, end: string, before = ''): ReturnType<typeof proofOf> {
  return proofOf(`${IMPORT} app.post('/a', ${before} async (c: any) => { await wrong(c); ${end} });\n${code}`);
}

const THROW = "throw new Error('no');";
const CONFLICT = 'app.onError((error, c) => c.json({}, 409));';

// The host undoes a request with 500 or more, so the status of the error handler decides.
void test.each(
  [
    { handler: '(error, c) => c.json({}, 409)', end: THROW, label: 'VIOLATED' },
    { handler: 'async (error, c) => c.json({}, 409)', end: THROW, label: 'VIOLATED' },
    { handler: '(error, c) => c.json({}, 500)', end: THROW, label: 'PROVED' },
    { handler: 'async (error, c) => c.json({}, 500)', end: THROW, label: 'PROVED' },
    { handler: '(error, c) => c.json({})', end: THROW, label: 'VIOLATED' },
    // The own handler takes the place of the one of `defineApp()`, which knows the status of an `HTTPException`.
    { handler: '(error, c) => c.json({}, 500)', end: 'throw new HTTPException(409);', label: 'PROVED' },
    { handler: '(error, c) => c.json({}, 409)', end: 'throw new HTTPException(500);', label: 'VIOLATED' },
    { handler: '(error, c) => c.json({}, 409)', end: 'await c.env.tasks.insert({ total: 5_000, done: 0 }); return c.json({}, 500);', label: 'VIOLATED' },
    // What it reads of the error. The store can reject each write, and nobody reads the words of a rejection, so the class comes first.
    { handler: "(error, c) => c.json({}, error instanceof TypeError && error.message === 'no' ? 500 : 409)", end: "throw new TypeError('no');", label: 'PROVED' },
    { handler: "(error, c) => c.json({}, error instanceof TypeError && error.message === 'no' ? 409 : 500)", end: "throw new TypeError('no');", label: 'VIOLATED' },
    { handler: '(error, c) => c.json({}, error instanceof HTTPException ? error.status : 500)', end: 'throw new HTTPException(409);', label: 'VIOLATED' },
    { handler: '(error, c) => c.json({}, error instanceof HTTPException ? error.status : 500)', end: 'throw new HTTPException(503);', label: 'PROVED' },
    { handler: '(error, c) => c.json({}, error instanceof HTTPException ? error.status : 500)', end: THROW, label: 'PROVED' },
    // It may read the tables, and it gets the context of the handler.
    { handler: 'async (error, c) => c.json({}, (await c.env.tasks.some((task) => task.done > task.total)) ? 500 : 409)', end: THROW, label: 'PROVED' },
    { handler: 'async (error, c) => c.json({}, (await c.env.tasks.some((task) => task.done > task.total)) ? 409 : 500)', end: THROW, label: 'VIOLATED' },
    { handler: '(error, c) => c.json({}, error instanceof TypeError && error.cause === c ? 409 : 500)', end: "throw new TypeError('no', { cause: c });", label: 'VIOLATED' },
    { handler: '(...values: any[]) => values[1].json({}, values.length === 2 ? 500 : 409)', end: THROW, label: 'PROVED' },
    { handler: '(error, c) => c.notFound()', end: THROW, label: 'VIOLATED' },
    // The answer of an `HTTPException`, as the documentation of Hono gives it.
    { handler: '(error, c) => { if (error instanceof HTTPException) return error.getResponse(); return c.json({}, 500); }', end: 'throw new HTTPException(409);', label: 'VIOLATED' },
    { handler: '(error, c) => { if (error instanceof HTTPException) return error.getResponse(); return c.json({}, 409); }', end: 'throw new HTTPException(500);', label: 'PROVED' },
    { handler: '(error, c) => { if (error instanceof HTTPException) return error.getResponse(); return c.json({}, 409); }', end: THROW, label: 'VIOLATED' },
    { handler: "async (error, c) => { const answer = (each: any) => each.getResponse(); return error instanceof HTTPException ? answer(error) : c.json({}, 500); }", end: 'throw new HTTPException(409);', label: 'VIOLATED' },
    // An error inside it is no answer, and the host undoes the request.
    { handler: '(error) => { throw error; }', end: THROW, label: 'PROVED' },
    { handler: "async (error) => { throw new Error('again'); }", end: THROW, label: 'PROVED' },
    { handler: '(error) => { throw new HTTPException(409); }', end: THROW, label: 'PROVED' },
  ],
  ({ handler, end, label }) =>
    test(`onError: ${handler} after a wrong write and ${end} is ${label}`, async () => {
      const proof = await proofOfEnd(`app.onError(${handler});`, end);

      assert.deepEqual(proof, { 'POST /a': label });
    }),
);

// A real store always answers a count, so no code of the app ever handles an error of it. It does refuse a total that is too large to be exact.
void test.each(
  [
    { code: CONFLICT, end: 'await c.env.tasks.count(); return c.json({}, 500);', label: 'PROVED' },
    { code: CONFLICT, end: 'return c.json(await c.env.tasks.count(), 500);', label: 'PROVED' },
    { code: '', end: 'try { await c.env.tasks.count(); } catch { return c.json({}, 409); } return c.json({}, 500);', label: 'PROVED' },
    { code: CONFLICT, end: 'await c.env.tasks.count(); return c.json({}, 409);', label: 'VIOLATED' },
    { code: CONFLICT, end: "await c.env.tasks.sum('total'); return c.json({}, 500);", label: 'VIOLATED' },
  ],
  ({ code, end, label }) =>
    test(`a total of the store: "${code}" after a wrong write and ${end} is ${label}`, async () => {
      assert.deepEqual(await proofOfEnd(code, end), { 'POST /a': label });
    }),
);

// Hono makes an error of every other value that is thrown. A wrong error gets no answer, and that is refused.
void test.each(
  [
    { end: "throw 'text';", check: "error.message === 'text' && error.cause === 'text'" },
    { end: "throw '';", check: "error.message === '' && error.cause === ''" },
    { end: 'throw 409;', check: "error.message === '' && error.cause === 409" },
    { end: 'throw { size: 1 };', check: "error.message === '' && error.cause.size === 1" },
    { end: 'throw undefined;', check: "error.message === '' && error.cause === undefined" },
  ],
  ({ end, check }) =>
    test(`onError: for ${end} it gets an error with ${check}`, async () => {
      const proof = await proofOf(`app.onError((error: any, c) => (error instanceof Error && ${check} ? c.json({}) : undefined) as any); app.post('/a', () => { ${end} });`);

      assert.ok(typeof proof === 'object');
      // The other requests get no such error, so only the route itself has its verdict.
      assert.match(proof['POST /a'] ?? '', /^UNKNOWN: the interpreter does not follow a request whose body is no JSON to its end, because the error handler gives something else than an answer/);
    }),
);

const AGAIN = 'app.onError((error, c) => { if (error instanceof TypeError) throw new RangeError(); if (error instanceof RangeError) throw new SyntaxError(); return c.json({}, 200); });';
const ONCE = 'app.onError((error, c) => { if (error instanceof TypeError) throw new RangeError(); return c.json({}, 200); });';
const INPUT = 'input(z.object({ size: z.int32() })),';

// A route with an `input()` has two functions for Hono. An error that leaves the error handler passes the `input()` and then the request as a whole, and each of them asks the error handler again.
void test.each(
  [
    { route: 'without an input()', before: '', code: ONCE, label: 'PROVED' },
    { route: 'with an input()', before: INPUT, code: ONCE, label: 'VIOLATED' },
    { route: 'with an input()', before: INPUT, code: AGAIN, label: 'VIOLATED' },
    { route: 'with an input()', before: INPUT, code: 'app.onError((error) => { throw error; });', label: 'PROVED' },
  ],
  ({ route, before, code, label }) =>
    test(`onError: in a route ${route}, ${code} is ${label}`, async () => {
      const proof = await proofOfEnd(code, "throw new TypeError('no');", before);

      assert.deepEqual(proof, { 'POST /a': label });
    }),
);

const MISTAKE = 'an error that no "throw" of the app made ended the handler, and the checker cannot tell whether a real request would fail the same way';

void test.each([200, 500], (status) =>
  test(`onError: one that answers ${status} for a mistake of JavaScript in the handler is UNKNOWN`, async () => {
    const proof = await proofOfEnd(`app.onError((error, c) => c.json({}, ${status}));`, 'const none: any = undefined; none.a; return c.json({});');

    assert.deepEqual(proof, { 'POST /a': `UNKNOWN: ${MISTAKE} (TypeError: Cannot read properties of undefined (reading 'a'))` });
  }),
);

void test('onError: a mistake of JavaScript inside it is UNKNOWN', async () => {
  const proof = await proofOfEnd('app.onError(() => { const none: any = undefined; return none.a; });', THROW);

  assert.deepEqual(proof, { 'POST /a': `UNKNOWN: ${MISTAKE} (TypeError: Cannot read properties of undefined (reading 'a'))` });
});

const NO_JSON = `UNKNOWN: ${MISTAKE} (TypeError: Value is not JSON serializable)`;
const BUT_RANGE = 'app.onError((error, c) => error instanceof RangeError ? c.json(undefined as any, 500) : c.json({}, 409));';

// Hono throws for a body without a text in JSON, so the status beside it is not the one of the answer. A real request keeps the wrong write in each of these.
void test.each(
  [
    { code: CONFLICT, before: '', end: 'return c.json(undefined, 500);', label: NO_JSON },
    { code: CONFLICT, before: '', end: 'return c.json();', label: NO_JSON },
    { code: CONFLICT, before: '', end: 'return c.json(({} as any).none, 500);', label: NO_JSON },
    { code: CONFLICT, before: '', end: 'return c.json([1].find((x) => x > 5), 500);', label: NO_JSON },
    { code: CONFLICT, before: '', end: 'return c.json(await c.env.tasks.get(999), 500);', label: NO_JSON },
    { code: CONFLICT, before: '', end: 'return c.json((await c.env.tasks.get(999))?.total, 500);', label: NO_JSON },
    { code: '', before: '', end: 'try { return c.json(undefined, 500); } catch { return c.json({}, 200); }', label: 'VIOLATED' },
    { code: `app.notFound((c) => c.json(undefined as any, 500)); ${CONFLICT}`, before: '', end: 'return c.notFound();', label: NO_JSON },
    { code: BUT_RANGE, before: INPUT, end: "throw new RangeError('no');", label: NO_JSON },
  ],
  ({ code, before, end, label }) =>
    test(`c.json: ${code} a wrong write and ${end} is ${label}`, async () => {
      const proof = await proofOfEnd(code, end, before);

      assert.deepEqual(proof, { 'POST /a': label });
    }),
);

void test('onError: a refusal in the handler never reaches it', async () => {
  const proof = await proofOf("app.onError((error, c) => c.json({}, 500));\napp.post('/a', async (c: any) => { await wrong(c); c.req.path; return c.json({}); });");

  assert.deepEqual(proof, { 'POST /a': 'UNKNOWN: the interpreter has no model for "c.req.path" (main.ts:3)' });
});

// Each reason has the line of the error handler.
void test.each(
  [
    { handler: '() => undefined as any', reason: 'the error handler gives something else than an answer' },
    { handler: '() => ({ status: 500 }) as any', reason: 'the error handler gives something else than an answer' },
    { handler: "(error, c) => c.json(c.req.valid('json' as never), 500)", reason: 'the interpreter does not follow c.req.valid() in the error handler of the app' },
    { handler: '(error: any, c) => c.json({}, error.getResponse().status)', reason: 'the interpreter has no model for "the answer of the request.status"' },
    { handler: '(error: any) => { const { getResponse } = error; return getResponse(); }', reason: 'the interpreter has no model for the property "getResponse" of an error' },
    { handler: '(error: any, c) => c.json(error.getResponse(), 500)', reason: 'the interpreter does not give an object that it cannot look into to c.json()' },
    { handler: '(error: any) => error.res', reason: 'the interpreter has no model for the property "res" of an error' },
    { handler: '(error, c) => { app.onError((_error, own) => own.json({}, 500)); return c.json({}, 500); }', reason: 'the interpreter does not follow this use of the app' },
  ],
  ({ handler, reason }) =>
    test(`onError: ${handler} is refused`, async () => {
      const proof = await proofOfEnd(`app.onError(${handler});`, 'throw new HTTPException(500);', INPUT);

      assert.deepEqual(proof, { 'POST /a': `UNKNOWN: ${reason} (main.ts:3)` });
    }),
);

// The words of these errors are other ones in a real store and in another version of JavaScript.
void test.each(
  [
    { error: 'a rejection of the store', end: 'await c.env.tasks.insert({ total: 5_000, done: 0 });' },
    { error: 'an error of JavaScript', end: "JSON.parse('no JSON');" },
  ],
  ({ error, end }) =>
    test(`onError: the message of ${error} is not read`, async () => {
      const proof = await proofOf(`app.onError((error, c) => c.json({}, error.message === 'no' ? 409 : 500));\napp.post('/a', async (c) => { ${end} return c.json({}); }); app.post('/right', (c) => c.json({}));`);

      assert.ok(typeof proof === 'object');
      assert.match(proof['POST /right'] ?? '', /^UNKNOWN: the interpreter does not follow POST \/a to its end, because /);
    }),
);

void test('onError: an unknown text that is thrown is refused, because Hono makes the message of it', async () => {
  const proof = await proofOf("app.onError((error, c) => c.json({}, 500)); app.post('/a', input(z.object({ note: z.string() })), async (c) => { await wrong(c); throw c.req.valid('json').note; });");

  assert.deepEqual(proof, { 'POST /a': 'UNKNOWN: the interpreter does not make an error of an unknown text for the error handler (main.ts:2)' });
});

// The place in the file does not matter, and the last call wins.
void test.each(
  [
    { statuses: [409, 500], label: 'PROVED' },
    { statuses: [500, 409], label: 'VIOLATED' },
  ],
  ({ statuses: [first, last], label }) =>
    test(`onError: ${first} in front of the route and ${last} behind it is ${label}`, async () => {
      const proof = await proofOf(`app.onError((error, c) => c.json({}, ${first} as any)).post('/a', async (c) => { await wrong(c); ${THROW} }).onError((error, c) => c.json({}, ${last} as any));`);

      assert.deepEqual(proof, { 'POST /a': label });
    }),
);

void test('onError: a computed name sets it too', async () => {
  const proof = await proofOfEnd("app['on' + 'Error' as 'onError']((error, c) => c.json({}, 409));", THROW);

  assert.deepEqual(proof, { 'POST /a': 'VIOLATED' });
});

void test('onError: a function that gets the app can set it, in another file too', async () => {
  const proof = await proofOf(`import { answers } from './errors.ts';\nanswers(app); app.post('/a', async (c) => { await wrong(c); ${THROW} });`, {
    'errors.ts': 'export const answers = (app: any) => { app.onError((error: unknown, c: any) => c.json({}, 409)); };',
  });

  assert.deepEqual(proof, { 'POST /a': 'VIOLATED' });
});

void test.each(['onError', 'notFound'], (name) =>
  test(`${name}: a request that sets it is refused, and no other route is PROVED`, async () => {
    const proof = await proofOf(`app.post('/a', (c) => {\napp.${name}((...values: any[]) => values.at(-1).json({}, 200)); return c.json({}); }); app.post('/right', (c) => c.json({}));`);

    const reason = 'the interpreter does not follow this use of the app (main.ts:3)';
    assert.deepEqual(proof, { 'POST /a': `UNKNOWN: ${reason}`, 'POST /right': `UNKNOWN: the interpreter does not follow POST /a to its end, because ${reason}${EVERY_ROUTE}` });
  }),
);

void test.each(
  [
    ...['undefined as any', '(c: any) => c.json({}), 1', '', 'Math.max as any', 'app as any'].flatMap((values) => ['onError', 'notFound'].map((name) => ({ form: `(app as any).${name}(${values});`, reason: `the interpreter follows app.${name}() only with one function of the app` }))),
    { form: 'const { onError } = app;', reason: 'the interpreter does not follow "onError" of the app' },
    { form: 'const { notFound } = app;', reason: 'the interpreter does not follow "notFound" of the app' },
    { form: 'app.onError;', reason: 'the interpreter does not follow "onError" of the app' },
  ],
  ({ form, reason }) =>
    test(`routes: ${form} makes the app UNKNOWN as a whole`, async () => {
      const proof = await proofOf(form);

      assert.equal(proof, `${reason} (main.ts:2)`);
    }),
);

const WRITE = "await c.env.tasks.insert({ total: 1, done: 0 });";
const MALFORMED = "error.message === 'Malformed JSON in request body'";

// No proof looks at these writes: a request that reaches no handler can make them too. The write stands on line 3. `asks` is the request that shows it.
void test.each(
  [
    { form: 'in onError', code: `app.onError(async (error, c) => {\n${WRITE} return c.json({}, 500); });`, writer: 'error handler', asks: 'a request whose body is no JSON' },
    { form: 'in a helper of onError', code: `const note = async (c: any) => {\n${WRITE} }; app.onError(async (error, c) => { await note(c); return c.json({}, 500); });`, writer: 'error handler', asks: 'a request whose body is no JSON' },
    { form: 'in onError behind the message of a malformed body', code: `app.onError(async (error, c) => { if (${MALFORMED})\n${WRITE} return c.json({}, 500); });`, writer: 'error handler', asks: 'a request whose body is no JSON' },
    { form: 'in onError behind the message of a wrong content type', code: `app.onError(async (error, c) => { if (error.message === 'Invalid Content-Type')\n${WRITE} return c.json({}, 500); });`, writer: 'error handler', asks: 'a request with a content type that is no single one' },
    { form: 'in onError behind its second call', code: `app.onError(async (error, c) => { if (${MALFORMED}) throw new Error('again'); if (error.message === 'again')\n${WRITE} return c.json({}, 500); });`, writer: 'error handler', asks: 'a request whose body is no JSON' },
    { form: 'in onError behind a status', code: `app.onError(async (error, c) => { if ((error as any).status === 400)\n${WRITE} return c.json({}, 500); });`, writer: 'error handler', asks: 'a request whose body is no JSON' },
    { form: 'in notFound', code: `app.notFound(async (c) => {\n${WRITE} return c.json({}, 404); });`, writer: 'notFound handler', asks: 'a request to a path without a route' },
    { form: 'in a helper of notFound', code: `const note = async (c: any) => {\n${WRITE} }; app.notFound(async (c) => { await note(c); return c.json({}, 404); });`, writer: 'notFound handler', asks: 'a request to a path without a route' },
    { form: 'in onError after a throw in notFound', code: `app.notFound(() => { throw new Error('lost'); }); app.onError(async (error, c) => { if (error.message === 'lost')\n${WRITE} return c.json({}, 500); });`, writer: 'error handler', asks: 'a request to a path without a route' },
  ],
  ({ form, code, writer, asks }) =>
    test(`doubt: a write to a table ${form} leaves no route PROVED`, async () => {
      const proof = await proofOf(`${code}\napp.post('/right', (c) => c.json({}));`);

      const reason = `the ${writer} of the app calls insert() of a table, and it may only read (main.ts:3)`;
      assert.deepEqual(proof, { 'POST /right': `UNKNOWN: the interpreter does not follow ${asks} to its end, because ${reason}${EVERY_ROUTE}` });
    }),
);

// Hono asks twice for a body that `input()` cannot read, and once for `notFound`, so no request comes to these writes.
void test.each(
  [
    { form: 'a third call for an unreadable body', code: `app.onError(async (error, c) => { if (error instanceof RangeError) ${WRITE} throw error instanceof TypeError ? new RangeError() : new TypeError(); });` },
    { form: 'a second call for an error of notFound', code: `app.notFound(() => { throw new SyntaxError(); }); app.onError(async (error, c) => { if (error instanceof RangeError) ${WRITE} if (error instanceof SyntaxError) throw new RangeError(); return c.json({}, 500); });` },
  ],
  ({ form, code }) =>
    test(`doubt: a write that only ${form} makes holds back no proof`, async () => {
      const proof = await proofOf(`${code}\napp.post('/right', (c) => c.json({}));`);

      assert.deepEqual(proof, { 'POST /right': 'PROVED' });
    }),
);

void test.each(['insert({ total: 1, done: 0 })', 'update(1, { done: 0 })', 'delete(1)'], (call) =>
  test(`doubt: ${call} is a write in onError`, async () => {
    const proof = await proofOf(`app.onError(async (error, c) => {\nawait c.env.tasks.${call}; return c.json({}, 500); }); app.post('/right', (c) => c.json({}));`);

    assert.ok(typeof proof === 'object');
    assert.ok(proof['POST /right']?.includes(`the error handler of the app calls ${call.split('(')[0]}() of a table, and it may only read (main.ts:3)`), proof['POST /right']);
  }),
);

// The handler of a route can call `notFound` too, and the write is not its own then.
void test('c.notFound(): a write in the handler that it calls is refused, and one behind it is a write of the route', async () => {
  const own = await proofOf(`app.notFound(async (c) => {\n${WRITE} return c.json({}, 404); }); app.post('/a', (c) => c.notFound());`);
  const behind = await proofOf(`app.notFound((c) => c.json({}, 404)); app.post('/a', async (c) => { c.notFound(); await wrong(c); return c.json({}); });`);

  assert.deepEqual(own, { 'POST /a': 'UNKNOWN: the notFound handler of the app calls insert() of a table, and it may only read (main.ts:3)' });
  assert.deepEqual(behind, { 'POST /a': 'VIOLATED' });
});

// What else the two handlers can do to every later request.
void test.each(
  [
    { code: 'let count = 0; app.notFound((c) => {\ncount += 1; return c.json({}, 404); });', asks: 'a request to a path without a route', writes: true },
    { code: `let count = 0; app.onError((error, c) => { if (${MALFORMED})\ncount += 1; return c.json({}, 400); });`, asks: 'a request whose body is no JSON', writes: true },
    { code: 'let count = 0; app.notFound((c) => {\nMath.max = () => 9; return c.json({}, 404); });', asks: 'a request to a path without a route', writes: false },
  ],
  ({ code, asks, writes }) =>
    test(`doubt: ${code} leaves no route PROVED`, async () => {
      const proof = await proofOf(`${code}\napp.post('/right', (c) => c.json({})); app.post('/reads', async (c) => { if (count > 3) await wrong(c); return c.json({}); });`);

      assert.ok(typeof proof === 'object');
      assert.ok(proof['POST /right']?.startsWith(`UNKNOWN: the interpreter does not follow ${asks} to its end, because `), proof['POST /right']);
      const reads = 'UNKNOWN: it reads the variable "count" of the module (main.ts:2), and ';
      assert.ok(proof['POST /reads']?.startsWith(writes ? `${reads}${asks} changes that` : reads), proof['POST /reads']);
    }),
);

void test('doubt: handlers that are followed to their end leave each route its verdict', async () => {
  const proof = await proofOf(
    `${IMPORT} let most = 5; app.onError(async (error, c) => { if (error instanceof HTTPException) return error.getResponse(); return c.json({ count: await c.env.tasks.count() }, 500); }); app.notFound(async (c) => c.json({ most, count: await c.env.tasks.count() }, 404));\napp.post('/right', ${INPUT} async (c) => { if (most > 5) await wrong(c); return c.json({}); }); app.post('/bug', async (c) => { await wrong(c); return c.json({}); });`,
  );

  assert.deepEqual(proof, { 'POST /right': 'PROVED', 'POST /bug': 'VIOLATED' });
});

void test.each(
  [
    { code: '', end: 'return c.notFound();', label: 'VIOLATED' },
    { code: 'app.notFound((c) => c.json({}, 500));', end: 'return c.notFound();', label: 'PROVED' },
    { code: 'app.notFound(async (c) => c.json({}, 500));', end: 'return c.notFound();', label: 'PROVED' },
    { code: 'app.notFound(async (c) => c.json({}, 500));', end: 'return await c.notFound();', label: 'PROVED' },
    { code: 'app.notFound((c) => c.json({}, 500)); app.notFound((c) => c.json({}, 404));', end: 'return c.notFound();', label: 'VIOLATED' },
    { code: 'app.notFound(async (c) => c.json({}, (await c.env.tasks.some((task) => task.done > task.total)) ? 500 : 404));', end: 'return c.notFound();', label: 'PROVED' },
    // It runs inside the handler, so the handler can catch its error. An error that nobody catches goes to the error handler.
    { code: 'app.notFound(() => { throw new HTTPException(500); });', end: 'return c.notFound();', label: 'PROVED' },
    { code: 'app.notFound(() => { throw new HTTPException(409); });', end: 'return c.notFound();', label: 'VIOLATED' },
    { code: 'app.notFound(async () => { throw new HTTPException(500); });', end: 'try { return await c.notFound(); } catch { return c.json({}, 409); }', label: 'VIOLATED' },
    { code: 'app.notFound(() => { throw new TypeError(); }); app.onError((error, c) => c.json({}, error instanceof TypeError ? 409 : 500));', end: 'return c.notFound();', label: 'VIOLATED' },
    { code: '', end: 'c.notFound(); return c.json({}, 500);', label: 'PROVED' },
  ],
  ({ code, end, label }) =>
    test(`c.notFound(): ${code} a wrong write and ${end} is ${label}`, async () => {
      const proof = await proofOfEnd(code, end);

      assert.deepEqual(proof, { 'POST /a': label });
    }),
);

void test.each(
  [
    { code: 'app.notFound(async (c) =>\nc.json({}, 404));', end: 'c.notFound(); return c.json({});', reason: 'a promise is neither awaited nor returned when its statement ends (main.ts:2)' },
    { code: 'app.notFound(() =>\nundefined as any);', end: 'return c.notFound();', reason: 'the handler gives something else than the answer of c.json() (main.ts:2)' },
    { code: "app.notFound((c) =>\nc.json(c.req.valid('json' as never)));", end: 'return c.notFound();', reason: 'the interpreter does not follow c.req.valid() in the notFound handler of the app (main.ts:4)' },
    { code: 'app.notFound((c) =>\nc.notFound());', end: 'return c.notFound();', reason: 'the app called its functions more than 50 deep, as an endless recursion does' },
  ],
  ({ code, end, reason }) =>
    test(`c.notFound(): ${code.replace('\n', ' ')} and ${end} is refused`, async () => {
      const proof = await proofOfEnd(code, end, INPUT);

      assert.deepEqual(proof, { 'POST /a': `UNKNOWN: ${reason}` });
    }),
);

void test('notFound: one that gives no answer leaves no route PROVED', async () => {
  const proof = await proofOf("app.notFound(() => undefined as any); app.post('/right', (c) => c.json({}));");

  assert.deepEqual(proof, { 'POST /right': `UNKNOWN: the interpreter does not follow a request to a path without a route to its end, because the notFound handler gives something else than an answer (main.ts:2)${EVERY_ROUTE}` });
});

const JSON_BODY = 'application/json';

// The interpreter holds a model of these facts, and it never runs Hono. So here the real one says how often it asks the error handler when each call throws, and with which errors.
void test.each(
  [
    { request: 'a throw of a route without an input()', path: '/plain', body: '{}', type: JSON_BODY, errors: ['no'] },
    { request: 'a throw of a route with an input()', path: '/input', body: '{"size":1}', type: JSON_BODY, errors: ['no', 'again 1', 'again 2'] },
    { request: 'a body that is no JSON', path: '/input', body: '{', type: JSON_BODY, errors: ['Malformed JSON in request body', 'again 1'] },
    { request: 'a content type that is no single one', path: '/input', body: '{}', type: 'application/json, text/plain', errors: ['Invalid Content-Type', 'again 1'] },
    { request: 'a throw of the notFound handler', path: '/none', body: '{}', type: JSON_BODY, errors: ['lost'] },
    { request: 'a throw of the notFound handler that a route calls', path: '/calls', body: '{}', type: JSON_BODY, errors: ['lost'] },
  ],
  ({ request, path, body, type, errors }) =>
    test(`Hono: the errors that the error handler gets for ${request}`, async () => {
      const seen: string[] = [];
      const app = realApp(seen);

      await assert.rejects(async () => app.request(path, { method: 'POST', body, headers: { 'Content-Type': type } }, {}));

      assert.deepEqual(seen, errors);
    }),
);

void test.each(
  [
    { body: '{"size":"x"}', type: JSON_BODY },
    { body: '{"size":1}', type: 'text/plain' },
  ],
  ({ body, type }) =>
    test(`Hono: a body that input() refuses is a 400, and no function of the app runs: ${body} as ${type}`, async () => {
      const seen: string[] = [];
      const app = realApp(seen);

      const { status } = await app.request('/input', { method: 'POST', body, headers: { 'Content-Type': type } }, {});

      assert.deepEqual({ status, seen }, { status: 400, seen: [] });
    }),
);

const NOT_SERIALIZABLE = '409 TypeError: Value is not JSON serializable';

// One function for both: the real Hono runs it, and the interpreter reads its text. A 409 is the answer of the error handler, so there `c.json()` threw.
void test.each(
  [
    { answer: (c: any) => c.json(undefined, 500), ends: NOT_SERIALIZABLE },
    { answer: (c: any) => c.json(), ends: NOT_SERIALIZABLE },
    // The body comes before the status.
    { answer: (c: any) => c.json(undefined, 204), ends: NOT_SERIALIZABLE },
    { answer: (c: any) => c.json(null, 500), ends: '500 null' },
    { answer: (c: any) => c.json(7, 500), ends: '500 7' },
    { answer: (c: any) => c.json(NaN, 500), ends: '500 null' },
    { answer: (c: any) => c.json('x', 500), ends: '500 "x"' },
    { answer: (c: any) => c.json('', 500), ends: '500 ""' },
    { answer: (c: any) => c.json(false, 500), ends: '500 false' },
    { answer: (c: any) => c.json(new Date(0), 500), ends: '500 "1970-01-01T00:00:00.000Z"' },
    { answer: (c: any) => c.json(new Date(NaN), 500), ends: '500 null' },
    { answer: (c: any) => c.json({ a: 1 }, 500), ends: '500 {"a":1}' },
    { answer: (c: any) => c.json([1], 500), ends: '500 [1]' },
    { answer: (c: any) => c.json({ a: undefined }, 500), ends: '500 {}' },
    { answer: (c: any) => c.json([undefined], 500), ends: '500 [null]' },
    { answer: (c: any) => c.json({ toJSON: undefined }, 500), ends: '500 {}' },
    { answer: (c: any) => c.json(new Map([[1, 2]]), 500), ends: '500 {}' },
    { answer: (c: any) => c.json(new Set([1]), 500), ends: '500 {}' },
    { answer: (c: any) => c.json(new Error('x'), 500), ends: '500 {}' },
  ],
  ({ answer, ends }) =>
    test(`Hono and the interpreter: ${answer} ends as ${ends}`, async () => {
      const app = defineApp(database({}));
      app.onError((error, c) => c.text(`${error.name}: ${error.message}`, 409));
      app.get('/', answer);

      const response = await app.request('/', {}, {});
      const proof = await proofOfEnd('', `try { (${answer})(c); } catch { return c.json({}, 409); } return c.json({}, 500);`);

      assert.equal(`${response.status} ${await response.text()}`, ends);
      assert.deepEqual(proof, { 'POST /a': ends === NOT_SERIALIZABLE ? 'VIOLATED' : 'PROVED' });
    }),
);

/** An app of the real framework whose functions all throw. @param seen gets the message of each error that the error handler gets */
function realApp(seen: string[]): ReturnType<typeof defineApp> {
  const app = defineApp(database({}));
  app.onError((error) => {
    seen.push(error.message);
    throw new Error(`again ${seen.length}`);
  });
  app.notFound(() => {
    throw new Error('lost');
  });
  app.post('/plain', async () => {
    throw new Error('no');
  });
  app.post('/input', input(z.object({ size: z.int32() })), async () => {
    throw new Error('no');
  });
  app.post('/calls', (c) => c.notFound());
  return app;
}
