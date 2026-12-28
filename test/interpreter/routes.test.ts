import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import * as framework from '../../src/index.ts';
import { frameworkExports } from '../../src/interpreter/framework.ts';
import { proveApp } from '../../src/interpreter/prove-app.ts';
import { describeProof, EVERY_ROUTE, HEAD, proofOf } from './text-apps.ts';
import { TextFiles } from './text-files.ts';

void test('framework: the interpreter knows each export of the framework, and no other name', () => {
  assert.deepEqual(frameworkExports.keys().toArray().toSorted(), Object.keys(framework).toSorted());
});

// The app is known as a whole, or not at all: each of these can change what the routes do.
void test.each(
  [
    { form: "app.route('/more', app);", reason: 'the interpreter does not follow "route" of the app' },
    { form: "app.all('/all', (c) => c.json({}));", reason: 'the interpreter does not follow "all" of the app' },
    { form: "app.on('PURGE', '/on', (c) => c.json({}));", reason: 'the interpreter does not follow "on" of the app' },
    { form: "app.basePath('/base');", reason: 'the interpreter does not follow "basePath" of the app' },
    { form: "app.mount('/other', (request: Request) => new Response());", reason: 'the interpreter does not follow "mount" of the app' },
    { form: 'const { fetch: answer } = app;', reason: 'the interpreter does not follow "fetch" of the app' },
    { form: "app.request('/right');", reason: 'the interpreter does not follow "request" of the app' },
    { form: 'const { post } = app;', reason: 'the interpreter does not follow "post" of the app' },
    { form: "app['ba' + 'sePath']('/base');", reason: 'the interpreter does not follow "basePath" of the app' },
    { form: 'const box = { app }; box.app.routes;', reason: 'the interpreter does not follow "routes" of the app' },
    { form: 'if (app) {}', reason: 'the interpreter does not follow this use of the app' },
    { form: 'new (app as any)();', reason: 'the interpreter does not follow this use of the app' },
    { form: '(app as any).handler = 1;', reason: 'the interpreter does not follow this use of the app' },
    { form: 'z.literal(app as any);', reason: 'the interpreter does not give the app to zod.literal' },
    ...[
      { path: '/inputs', parts: ', input(z.object({})), input(z.object({})), (c) => c.json({})' },
      { path: '/late', parts: ', (c) => c.json({}), input(z.object({})) as any' },
      { path: '/none', parts: '' },
      { path: '/list', parts: ', [(c: any) => c.json({})] as any' },
    ].map(({ path, parts }) => ({ form: `app.post('${path}'${parts});`, reason: `the interpreter follows a route only with functions of the app and at most one input() in front of the last one, and POST ${path} has something else` })),
    { form: "app.post(['/a', '/b'] as any, (c) => c.json({}));", reason: 'the interpreter follows app.post() only with a path that is a text and starts with "/"' },
    { form: 'app.post((c: any) => c.json({}));', reason: 'the interpreter follows app.post() only with a path that is a text and starts with "/"' },
    { form: "app.post('tasks', (c) => c.json({}));", reason: 'the interpreter follows app.post() only with a path that is a text and starts with "/"' },
    { form: 'input({} as any);', reason: 'the interpreter follows input() only with a schema of zod' },
    { form: 'database({ tasks: 1 } as any);', reason: 'the interpreter follows database() only with an object of tables' },
    { form: 'defineApp({} as any);', reason: 'the interpreter follows defineApp() only with what database() gives' },
    { form: 'schema.table;', reason: 'the interpreter does not follow "table" of the schema of the app' },
    { form: 'schema.invariants({ a: 1 } as any);', reason: 'the interpreter follows schema.invariants() only with one object whose values are functions of the app' },
    { form: 'if (true) { class A {} }', reason: 'the interpreter does not read ClassDeclaration' },
  ],
  ({ form, reason }) =>
    test(`routes: ${form} makes the whole app UNKNOWN`, async () => {
      const proof = await proofOf(`${form}\napp.post('/bug', async (c) => { await wrong(c); return c.json({}); });`);

      assert.equal(proof, `${reason} (main.ts:2)`);
    }),
);

void test.each(
  [
    { exports: "import { database, defineApp } from '../../../../src/index.ts'; export const schema = database({}); defineApp(schema);", reason: 'the app has no export "app"' },
    { exports: "import { Hono } from 'hono'; import { database } from '../../../../src/index.ts'; export const schema = database({}); export const app = new Hono(); export const invariants = {};", reason: 'the export "app" is not what defineApp() gives' },
    { exports: "import { database, defineApp } from '../../../../src/index.ts'; export const schema = database({}); export const app = defineApp(database({})); export const invariants = {};", reason: 'the export "schema" is not the one that defineApp() got' },
    { exports: "import { database, defineApp } from '../../../../src/index.ts'; export const schema = database({}); export const app = defineApp(schema); export const invariants = { a: 1 };", reason: 'the export "invariants" is no object whose values are functions of the app' },
  ],
  ({ exports, reason }) =>
    test(`routes: an app is UNKNOWN as a whole: ${reason}`, async () => {
      const files = new TextFiles({ 'main.ts': exports });

      const proof = await proveApp(files.main, files);

      assert.deepEqual(proof, { kind: 'unknown app', reason });
    }),
);

void test('routes: each method is followed, in the order of the file, also behind another route and in a helper with its own variables', async () => {
  const proof = await proofOf(`app.get('/a', (c) => c.json({})).put('/b', async (c) => { await wrong(c); return c.json({}); });
    const add = (path: string, isWrong: boolean) => app.patch(path, async (c) => { if (isWrong) await wrong(c); return c.json({}); });
    for (const [path, isWrong] of [['/c', true], ['/d', false]] as const) add(path, isWrong);
    app.delete('/e', function (c) { return c.json({}, 404); });
    app.options('/f', (c) => c.json({}));`);

  assert.deepEqual(Object.entries(proof), [
    ['GET /a', 'PROVED'],
    ['PUT /b', 'VIOLATED'],
    ['PATCH /c', 'VIOLATED'],
    ['PATCH /d', 'PROVED'],
    ['DELETE /e', 'PROVED'],
    ['OPTIONS /f', 'PROVED'],
  ]);
});

void test('routes: a handler that gives the tables is refused', async () => {
  const proof = await proofOf("app.options('/f', async ({ env }: any) => env);");

  assert.deepEqual(proof, { 'OPTIONS /f': 'UNKNOWN: the handler gives something else than the answer of c.json() (main.ts:2)' });
});

void test('routes: a route and its handler can stand in another file', async () => {
  const proof = await proofOf("import { breaks } from './tasks.ts';\napp.post('/bug', breaks(true)); app.post('/right', breaks(false));", {
    'tasks.ts': 'export const breaks = (isWrong: boolean) => async (c: any) => { if (isWrong) await c.env.tasks.insert({ total: 0, done: 1 }); return c.json({}); };',
  });

  assert.deepEqual(proof, { 'POST /bug': 'VIOLATED', 'POST /right': 'PROVED' });
});

const SHARED = ['shared', 'shared', 'beside one that is not followed'];
const SEPARATE = ['PROVED', 'PROVED', 'PROVED'];
/** Nobody knows whether a request comes past the first route, so only the second one is refused. */
const UNCLEAR = ['beside one that is not followed', 'shared', 'beside one that is not followed'];

// Hono gives a request to the first route that matches it. That route ends the request when its function cannot get `next`.
void test.each(
  [
    { first: '/a', second: '/a', ends: SEPARATE, goesOn: SHARED },
    { first: '/a/:id', second: '/a/b', ends: SEPARATE, goesOn: SHARED },
    { first: '/a/b', second: '/a/:id', ends: SEPARATE, goesOn: SHARED },
    { first: '/a/:id', second: '/:name/b', ends: SEPARATE, goesOn: SHARED },
    { first: '/a/*', second: '/a', ends: SEPARATE, goesOn: SHARED },
    { first: '/a', second: '/a/*', ends: SEPARATE, goesOn: SHARED },
    { first: '/*', second: '/a/b/c', ends: SEPARATE, goesOn: SHARED },
    { first: '/a/:id?', second: '/a', ends: UNCLEAR, goesOn: SHARED },
    { first: '/a/:id{[0-9]+}', second: '/a/b', ends: UNCLEAR, goesOn: SHARED },
    { first: '/a/7', second: '/a/:id{7}', ends: UNCLEAR, goesOn: SHARED },
    { first: '/a/:id/*', second: '/a/*', ends: UNCLEAR, goesOn: SHARED },
    { first: '/a/:id', second: '/a', ends: SEPARATE, goesOn: SEPARATE },
    { first: '/a/:id', second: '/b/:id', ends: SEPARATE, goesOn: SEPARATE },
    { first: '/a', second: '/a/', ends: SEPARATE, goesOn: SEPARATE },
  ].flatMap(({ first, second, ends, goesOn }) => [
    { first, second, parameters: 'c', expected: ends },
    { first, second, parameters: 'c, _next', expected: goesOn },
  ]),
  ({ first, second, parameters, expected }) =>
    test(`routes: ${first} in front of ${second}, when the first function gets (${parameters}): ${expected.join(', ')}`, async () => {
      const proof = await proofOf(`app.post('${first}', (${parameters}) => c.json({}));\napp.post('${second}', (c) => c.json({}));\napp.get('${second}', (c) => c.json({}));`);

      assert.ok(typeof proof === 'object');
      const kindOf = (verdict = ''): string => (verdict.startsWith('UNKNOWN: a request can match') ? 'shared' : verdict.endsWith(EVERY_ROUTE) ? 'beside one that is not followed' : verdict);
      const kinds = [`POST ${first}`, `POST ${second}`, `GET ${second}`].map((route) => kindOf(proof[route]));
      assert.deepEqual(kinds, expected);
    }),
);

// The body of a handler that gets the context `c`. Each one is refused with the name that it uses.
void test.each(
  [
    { body: 'if (c.var) await wrong(c);', reason: 'the interpreter follows c.var only where the code reads a name of it, such as c.var.user' },
    ...['req.path', 'req.raw', 'req.method', 'req.url', 'res', 'error', 'event', 'json', 'req.valid'].map((name) => ({ body: `if (c.${name}) await wrong(c);`, reason: `the interpreter has no model for "c.${name}"` })),
    ...["req.param('id')", "req.query('id')", "req.header('id')", 'req.json()', 'req.text()', "text('a')", "html('a')", 'body(null)', "redirect('/')", 'status(500)', "header('a', 'b')"].map((call) => ({ body: `c.${call};`, reason: `the interpreter has no model for "c.${call.split('(')[0]}"` })),
    { body: 'const { json } = c;', reason: 'the interpreter has no model for "c.json"' },
    { body: 'const { env, ...others } = c;', reason: 'the interpreter does not spread an object of a class into an object' },
    { body: "if ('user' in c) await wrong(c);", reason: 'the interpreter does not ask which names an object of a class has' },
    { body: 'c.user = 1;', reason: 'the interpreter does not write the property "user" of an object of a class' },
    { body: 'c.env.extra = 1;', reason: 'the interpreter does not change an object that the handler did not make' },
    { body: 'await c.executionCtx;', reason: 'the interpreter has no model for "c.executionCtx"' },
    { body: "c.req.valid('json');", reason: "the handler asks for c.req.valid('json'), and its route has no input()" },
    { body: "c.req.valid('query');", reason: "the interpreter follows only c.req.valid('json')" },
    { body: 'if (next === undefined) await wrong(c);', reason: 'the interpreter does not follow this use of the second value of a handler, which leads to the next handler' },
    { body: 'app.post;', reason: 'the interpreter does not follow this use of the app' },
    { body: "import('node:os');", reason: 'the interpreter does not read ImportKeyword' },
    { body: 'throw new HTTPException(204);', reason: 'the interpreter follows new HTTPException() only with a known status from 200 to 599 that has a body, and it gets the number 204' },
  ],
  ({ body, reason }) =>
    test(`context: ${body} is refused`, async () => {
      // A function that takes `next` is a middleware.
      const parameters = body.includes('next') ? 'c: any, next: any' : 'c: any';
      const proof = await proofOf(`import { HTTPException } from 'hono/http-exception'; app.post('/bug', async (${parameters}) => {\n${body} return c.json({}); });`);

      assert.deepEqual(proof, { 'POST /bug': `UNKNOWN: ${reason} (main.ts:3)` });
    }),
);

void test('context: a handler can take its values apart, hand them on and ask for the names of the tables', async () => {
  const proof = await proofOf(`const answer = (context: any, status: number) => context.json({ status }, status);
    app.post('/right', async (c) => { const { env, req } = c; const { tasks } = env; if (Object.keys(env).join() !== 'tasks' || req !== c.req) await tasks.insert({ total: 0, done: 1 }); return answer(c, 201); });
    app.post('/rest', async (...values: any[]) => { if (values.length !== 2) await wrong(values[0]); return values[0].json({}); });`);

  assert.deepEqual(proof, { 'POST /right': 'PROVED', 'POST /rest': 'PROVED' });
});

void test('context: a handler that takes a table out of the context and gives it is refused', async () => {
  const proof = await proofOf("app.post('/bug', async ({ env: { tasks } }: any) => tasks);");

  assert.deepEqual(proof, { 'POST /bug': 'UNKNOWN: the interpreter does not know whether a table is a promise (main.ts:2)' });
});

// Each route writes wrongly and then gives this answer. The host undoes a request with 500 or more.
void test.each(
  [
    { answer: 'c.json({})', label: 'VIOLATED' },
    { answer: 'c.json({}, undefined)', label: 'VIOLATED' },
    // Hono throws, and the host undoes the request.
    { answer: 'c.json(undefined, 200)', label: 'UNKNOWN: an error that no "throw" of the app made ended the handler, and the checker cannot tell whether a real request would fail the same way (TypeError: Value is not JSON serializable)' },
    { answer: 'c.json([1, null, { a: new Date(0) }], 499)', label: 'VIOLATED' },
    { answer: 'c.json({ size, list: [size] }, 409)', label: 'VIOLATED' },
    { answer: 'c.json(await c.env.tasks.get(size), 400)', label: 'VIOLATED' },
    { answer: 'c.json({}, 500)', label: 'PROVED' },
    { answer: 'c.json({}, 599)', label: 'PROVED' },
    { answer: "(() => { throw new Error('no'); })()", label: 'PROVED' },
  ],
  ({ answer, label }) =>
    test(`c.json: a wrong write and ${answer} is ${label}`, async () => {
      const proof = await proofOf(`app.post('/a', input(z.object({ size: z.int32().min(1) })), async (c) => { const { size } = c.req.valid('json'); await wrong(c); return ${answer}; });`);

      assert.deepEqual(proof, { 'POST /a': label });
    }),
);

const STATUS = 'the interpreter follows c.json() only with a known status from 200 to 599 that has a body, and it gets';

void test.each(
  [
    ...['101', '199', '204', '205', '304', '600', '200.5', 'NaN'].map((status) => ({ answer: `c.json({}, ${status})`, reason: `${STATUS} the number ${status}` })),
    { answer: "c.json({}, '200')", reason: `${STATUS} a text` },
    { answer: 'c.json({}, { status: 201 })', reason: `${STATUS} an object` },
    { answer: 'c.json({}, size)', reason: `${STATUS} an unknown whole number` },
    { answer: "c.json({}, 200, { a: 'b' })", reason: 'the interpreter does not follow the headers of c.json()' },
    { answer: 'c.json(() => 1)', reason: 'the interpreter does not give a function to c.json()' },
    { answer: 'c.json({ a: () => 1 })', reason: 'the interpreter does not give a function to c.json()' },
    { answer: 'c.json({ a: { toJSON: () => 1 } })', reason: 'the interpreter does not give a function to c.json()' },
    { answer: 'c.json([[Math.max]])', reason: 'the interpreter does not give a function to c.json()' },
    { answer: 'c.json(c.env)', reason: 'the interpreter does not give a table to c.json()' },
    { answer: 'c.json([await c.env.tasks.where(() => true)])', reason: 'the interpreter does not give the rows of where() to c.json()' },
    { answer: 'c.json({ BOX })', reason: 'the interpreter does not give zod.string(…) to c.json()' },
    { answer: 'c.json({ c })', reason: 'the interpreter does not give an object that it cannot look into to c.json()' },
    { answer: 'c.json(BigInt(1))', reason: 'the interpreter does not give a bigint to c.json()' },
    { answer: '(() => { const a: any = {}; a.a = [a]; return c.json(a); })()', reason: 'the interpreter does not give an object that holds itself to c.json()' },
    { answer: 'c.json({ a: c.env.tasks.get(1) })', reason: 'the interpreter follows a promise only in "await", in the "return" of an async function and in "await Promise.all(list)"' },
  ],
  ({ answer, reason }) =>
    test(`c.json: ${answer} is refused, also in a try`, async () => {
      const proof = await proofOf(`const BOX = [z.string()]; app.post('/bug', input(z.object({ size: z.int32().min(1) })), async (c: any) => { const { size } = c.req.valid('json');\ntry { ${answer}; } catch { await wrong(c); } return c.json({}); });`);

      assert.deepEqual(proof, { 'POST /bug': `UNKNOWN: ${reason} (main.ts:3)` });
    }),
);

void test.each(
  [
    { gives: 'nothing', body: '' },
    { gives: 'a plain object', body: 'return { status: 200 };' },
    { gives: 'the context', body: 'return c;' },
  ],
  ({ gives, body }) =>
    test(`routes: a handler that gives ${gives} is refused`, async () => {
      const proof = await proofOf(`app.post('/a', async (c) => { ${body} });`);

      assert.deepEqual(proof, { 'POST /a': 'UNKNOWN: the handler gives something else than the answer of c.json() (main.ts:2)' });
    }),
);

const FIELD = 'no whole number, number, text or boolean';

// A body that the checker would leave out of its proof. Most of these routes have a bug for exactly that body.
void test.each(
  [
    { schema: 'z.array(z.int32())', reason: 'the input is no z.object(), and the interpreter reads no other body' },
    { schema: 'z.record(z.string(), z.int32())', reason: 'the input is no z.object(), and the interpreter reads no other body' },
    { schema: 'z.string()', reason: 'the input is no z.object(), and the interpreter reads no other body' },
    { schema: 'z.union([z.object({ a: z.int32() }), z.object({ b: z.int32() })])', reason: 'the input is no z.object(), and the interpreter reads no other body' },
    { schema: 'z.object({ a: z.int32() }).optional()', reason: 'the input is no z.object(), and the interpreter reads no other body' },
    { schema: 'z.object({ b: z.int32(), a: z.int32().optional() })', reason: 'a request can leave out the field "a" of the input, and the interpreter does not follow that' },
    { schema: 'z.object({ a: z.int32().nullable() })', reason: `the interpreter does not read the field "a" of the input, which is ${FIELD}` },
    { schema: 'z.object({ b: z.string(), a: z.any() })', reason: `the interpreter does not read the field "a" of the input, which is ${FIELD}` },
    { schema: 'z.object({ a: z.int32().meta({ id: "size" }) })', reason: 'the meta() of the input says something else about the body than its schema does' },
    { schema: 'z.object({ a: z.int32().min(0).meta({ minimum: 5 }) })', reason: 'the meta() of the input says something else about the body than its schema does' },
    { schema: 'z.object({ a: z.array(z.int32()) })', reason: 'the interpreter does not read the input (TypeError: the input "a" has the type "array", which the checker cannot make symbolic)' },
    { schema: 'z.object({ a: z.object({ b: z.int32() }) })', reason: 'the interpreter does not read the input (TypeError: the input "a" has the type "object", which the checker cannot make symbolic)' },
    { schema: 'z.object({ a: z.date() })', reason: 'the interpreter does not read the field "a" of the input (Error: Date cannot be represented in JSON Schema)' },
    { schema: 'z.object({ a: z.int32().min(5).default(0) })', reason: 'the field "a" of the input can get a value from default() or catch() that its own rules do not allow' },
    { schema: 'z.object({ a: z.int32().min(5).catch(0) })', reason: 'the field "a" of the input can get a value from default() or catch() that its own rules do not allow' },
    { schema: "z.object({ a: z.enum(['open']).catch('closed' as any) })", reason: 'the field "a" of the input can get a value from default() or catch() that its own rules do not allow' },
  ],
  ({ schema, reason }) =>
    test(`input: ${schema} is refused with its reason`, async () => {
      const proof = await proofOf(`app.post('/bug', input(${schema}), async (c: any) => { const body = c.req.valid('json'); if (body.a === undefined || body.a === 0) await wrong(c); return c.json({}); }); app.post('/right', (c) => c.json({}));`);

      assert.deepEqual(proof, { 'POST /bug': `UNKNOWN: ${reason}`, 'POST /right': `UNKNOWN: the interpreter does not follow POST /bug to its end, because ${reason}${EVERY_ROUTE}` });
    }),
);

// A route that breaks the invariant when the field has the value, and another one when it has a value that the schema refuses.
void test.each(
  [
    { field: 'z.int32().min(0).max(10)', reached: 'a === 10', never: 'a === 11' },
    { field: 'z.number().min(0).max(1)', reached: 'a > 0.5', never: 'a > 1' },
    { field: "z.enum(['open', 'closed'])", reached: "a === 'open'", never: "a === 'other'" },
    { field: 'z.boolean()', reached: 'a', never: "typeof a === 'string'" },
    { field: 'z.int32().min(0).max(10).default(3)', reached: 'a === 3', never: 'a === 11' },
    { field: 'z.int32().min(0).max(10).catch(1)', reached: 'a === 1', never: 'a === 11' },
  ],
  ({ field, reached, never }) =>
    test(`input: ${field} stands for each value that it allows and for no other one`, async () => {
      const route = (path: string, when: string) => `app.post('${path}', input(z.object({ a: ${field} })), async (c) => { const { a } = c.req.valid('json'); if (${when}) await wrong(c); return c.json({}); });`;

      const proof = await proofOf(`${route('/bug', reached)}\n${route('/right', never)}`);

      assert.deepEqual(proof, { 'POST /bug': 'VIOLATED', 'POST /right': 'PROVED' });
    }),
);

void test('input: a GET route with an input is UNKNOWN', async () => {
  const proof = await proofOf("app.get('/a', input(z.object({})), (c) => c.json({}));");

  assert.deepEqual(proof, { 'GET /a': 'UNKNOWN: the interpreter does not follow a GET route with an input() (main.ts:2)' });
});

void test('routes: a function that is not read is the reason of the routes that call it, and it holds back each proof beside them', async () => {
  const proof = await proofOf("app.post('/bug', async (c) => {\nclass A {} await wrong(c); return c.json({}); }); app.post('/right', (c) => c.json({}));");

  const reason = 'the interpreter does not read ClassDeclaration (main.ts:3)';
  assert.deepEqual(proof, { 'POST /bug': `UNKNOWN: ${reason}`, 'POST /right': `UNKNOWN: the interpreter does not read a function of the app, because ${reason}${EVERY_ROUTE}` });
});

// `limits.daily` is missing, so the second invariant says of each row that it breaks it. As an assumption that means "no row exists", and then no route has a bug.
void test.each(['catch { return false; }', 'finally { return false; }'], (end) =>
  test(`invariants: one whose own error reaches "${end}" is UNKNOWN and hides no bug from the other one`, async () => {
    const other = `const limits: any = {}; export const invariants = schema.invariants({ other: (db) => db.tasks.every((task) => { try { return task.done <= limits.daily.most; } ${end} }),`;
    const files = new TextFiles({
      'main.ts': `${HEAD.replace('export const invariants = schema.invariants({', other)}\napp.post('/bug', input(z.object({ id: z.int32().min(1) })), async (c) => { const task = await c.env.tasks.get(c.req.valid('json').id); if (task) await c.env.tasks.update(task.id, { done: task.total + 1 }); return c.json({}); });`,
    });

    const proof = await proveApp(files.main, files);

    assert.deepEqual(describeProof(proof), { 'POST /bug': 'VIOLATED' });
    assert.deepEqual(describeProof(proof, 'other'), { 'POST /bug': "UNKNOWN: an error reached a \"catch\" or a \"finally\" of the invariant (TypeError: Cannot read properties of undefined (reading 'most')) (main.ts:1)" });
  }),
);

// A handler can call an invariant too, so a function that is not read counts wherever it stands.
void test('invariants: one that is not read is UNKNOWN by itself, and it holds back the proof of the other one', async () => {
  const files = new TextFiles({ 'main.ts': `${HEAD.replace('invariants({', 'invariants({ other: (db) => { class A {} return true; },')}\napp.post('/right', async (c) => { await c.env.tasks.insert({ total: 1, done: 1 }); return c.json({}); });` });

  const proof = await proveApp(files.main, files);

  const reason = 'the interpreter does not read ClassDeclaration (main.ts:1)';
  assert.deepEqual(describeProof(proof), { 'POST /right': `UNKNOWN: the interpreter does not read a function of the app, because ${reason}${EVERY_ROUTE}` });
  assert.deepEqual(describeProof(proof, 'other'), { 'POST /right': `UNKNOWN: ${reason}` });
});
