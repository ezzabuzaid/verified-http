import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { proveApp } from '../../src/interpreter/prove-app.ts';
import type { ProvedApp } from '../../src/interpreter/prove-app.ts';
import { mainOf } from './module-apps.ts';
import { describeProof, EVERY_ROUTE, HEAD, proofOf } from './text-apps.ts';
import { TextFiles } from './text-files.ts';

const root = join(import.meta.dirname, '../..');

void test('state rule: a route is UNKNOWN when it reads a variable that another route writes behind a refused write', async () => {
  const proof = describeProof(await proveApp(mainOf('two-variables')));

  const write = 'a request changes the variable "first" of the module (main.ts:14), and a later request finds the change (main.ts:18)';
  const doubt = `the interpreter does not follow POST /writes to its end, because ${write}${EVERY_ROUTE}`;
  assert.deepEqual(proof, {
    'POST /writes': `UNKNOWN: ${write}`,
    'POST /bug/reads': `UNKNOWN: it reads the variable "second" of the module (main.ts:15), and nothing shows that no request changes that: ${doubt}`,
    'POST /right': `UNKNOWN: ${doubt}`,
  });
});

// Each route has a real bug that only a second request reaches.
void test.each(
  [
    { file: 'test/apps/lists.ts', routes: ['POST /bug/list-of-the-module', 'POST /bug/object-of-the-module'] },
    { file: 'examples/gaps.ts', routes: ['POST /behind-module-state'] },
  ],
  ({ file, routes }) =>
    test(`state rule: ${file}: ${routes.join(' and ')} are UNKNOWN`, async () => {
      const proof = await proveApp(join(root, file));

      assert.equal(proof.kind, 'proved app');
      const { reports } = proof as ProvedApp;
      const labels = reports.filter(({ route }) => routes.includes(`${route.method} ${route.path}`)).map(({ verdicts }) => [...verdicts.values()].map(({ label }) => label));
      assert.deepEqual(labels, routes.map(() => ['UNKNOWN']));
    }),
);

const FLAGS = 'abcdefghi'.split('');

/** A route that reads `state` and breaks the invariant when it is above 3. */
const READER = "app.post('/bug/reads', async (c) => { if (state > 3) await wrong(c); return c.json({}); });";

// Each writer can change `state`, and the interpreter does not see that.
void test.each(
  [
    { writer: 'a function that is not read', code: "let state = 0;\nconst raise = () => { class A {} state += 1; };", because: 'the interpreter does not read a function of the app, because the interpreter does not read ClassDeclaration (main.ts:3)' },
    { writer: 'a handler behind a name that has no model', code: "let state = 0;\napp.post('/writes', (c) => { c.req.path; state += 1; return c.json({}); });", because: 'the interpreter does not follow POST /writes to its end, because the interpreter has no model for "c.req.path" (main.ts:3)' },
    { writer: 'a GET route with an input', code: "let state = 0;\napp.get('/writes', input(z.object({})), (c) => { state += 1; return c.json({}); });", because: 'the interpreter does not follow a GET route with an input()' },
    { writer: 'one of two routes with one path', code: "let state = 0;\napp.post('/writes', (_c, next) => next()); app.post('/writes', (c) => { state += 1; return c.json({}); });", because: 'a request can match' },
    { writer: 'a route whose input is not read', code: "let state = 0;\napp.post('/writes', input(z.array(z.int32())), (c) => { state += 1; return c.json({}); });", because: 'the input is no z.object()' },
    { writer: 'code behind an error that nobody meant', code: "let state = 0;\napp.post('/writes', (c) => { const none: any = undefined; none.a; state += 1; return c.json({}); });", because: 'an error that no "throw" of the app made ended the handler' },
    // Only the last one of 512 paths writes.
    { writer: 'the last path of a route with too many', code: `let state = 0;\napp.post('/writes', input(z.object({ ${FLAGS.map((name) => `${name}: z.boolean()`).join(', ')} })), (c) => { const body = c.req.valid('json'); let hits = 0; ${FLAGS.map((name) => `if (body.${name}) hits += 1;`).join(' ')} if (hits === 0) state += 1; return c.json({}); });`, because: 'the handler has more than 256 paths' },
  ],
  ({ writer, code, because }) =>
    test(`state rule: a reader is UNKNOWN beside ${writer}`, async () => {
      const proof = await proofOf(`${code}\n${READER}`);

      assert.ok(typeof proof === 'object');
      const reason = proof['POST /bug/reads'] ?? '';
      assert.match(reason, /^UNKNOWN: it reads the variable "state" of the module \(main\.ts:2\), and nothing shows that no request changes that: /);
      assert.ok(reason.includes(because), reason);
    }),
);

// What a route can find changed: a variable, and each object that the code of a module made.
void test.each(
  [
    { state: 'let count = 0;', read: 'count > 3', what: 'the variable "count"' },
    { state: 'const list = [1];', read: 'list.length > 3', what: 'the object in "list"' },
    { state: 'const box = { count: 0 };', read: 'box.count > 3', what: 'the object in "box"' },
    { state: 'const map = new Map([[1, 1]]);', read: 'map.size > 3', what: 'the object in "map"' },
    { state: 'const set = new Set([1]);', read: 'set.has(4)', what: 'the object in "set"' },
    { state: 'const next = (() => { let count = 0; return () => count; })();', read: 'next() > 3', what: 'the variable "count"' },
    { state: 'const make = (size: number) => { const bump = () => { size += 1; }; return () => size; }; const read = make(0);', read: 'read() > 3', what: 'the variable "size"' },
    { state: 'function limit() { return 0; } const swap = () => { (limit as any) = () => 4; };', read: 'limit() > 3', what: 'the variable "limit"' },
  ],
  ({ state, read, what }) =>
    test(`state rule: ${state} counts as state when a route is refused`, async () => {
      const proof = await proofOf(`${state}\napp.post('/refused', (c) => c.text('a')); app.post('/bug', async (c) => { if (${read}) await wrong(c); return c.json({}); });`);

      assert.ok(typeof proof === 'object');
      assert.match(proof['POST /bug'] ?? '', new RegExp(`^UNKNOWN: it reads ${what} of the module \\(main\\.ts:2\\), and nothing shows that no request changes that: `));
    }),
);

const REFUSED = "app.post('/refused', (c) => c.text('a'));";
const BESIDE_REFUSED = `UNKNOWN: the interpreter does not follow POST /refused to its end, because the interpreter has no model for "c.text" (main.ts:2)${EVERY_ROUTE}`;

// The reads keep their verdict when each route is followed to its end. Nothing of the last three can be assigned at all, so beside a refused route no reason names it.
void test.each(
  [
    { state: 'let count = 0;', read: 'count > 3', others: '', right: 'PROVED' },
    { state: 'const list = [1];', read: 'list.length > 3', others: '', right: 'PROVED' },
    ...[
      { state: 'const LIMIT = 0;', read: 'LIMIT > 3' },
      { state: 'function limit() { return 0; }', read: 'limit() > 3' },
      { state: 'const make = (size: number) => () => size; const read = make(0);', read: 'read() > 3' },
    ].flatMap((each) => [{ ...each, others: '', right: 'PROVED' }, { ...each, others: REFUSED, right: BESIDE_REFUSED }]),
  ],
  ({ state, read, others, right }) =>
    test(`state rule: ${state} ${others} leaves a route that reads it ${right.slice(0, 7)}`, async () => {
      const proof = await proofOf(`${state} ${others}\napp.post('/right', async (c) => { if (${read}) await wrong(c); return c.json({}); }); app.post('/bug', async (c) => { if (!(${read})) await wrong(c); return c.json({}); });`);

      assert.ok(typeof proof === 'object');
      assert.deepEqual([proof['POST /right'], proof['POST /bug']], [right, 'VIOLATED']);
    }),
);

void test('state rule: a route in another file reads the variable of that file', async () => {
  const proof = await proofOf(`import { read, raise } from './state.ts';\napp.post('/writes', (c) => { c.text('a'); raise(); return c.json({}); });\napp.post('/bug', async (c) => { if (read() > 3) await wrong(c); return c.json({}); });`, {
    'state.ts': 'let count = 0;\nexport const read = () => count;\nexport const raise = () => { count += 1; };',
  });

  assert.ok(typeof proof === 'object');
  assert.match(proof['POST /bug'] ?? '', /^UNKNOWN: it reads the variable "count" of the module \(state\.ts:1\), /);
});

/** An app with one invariant that reads `most`. */
function withInvariant(routes: string): TextFiles {
  const head = HEAD.replace('task.done <= task.total', 'task.done <= most').replace('export const schema', 'let most = 1_000; export const schema');
  return new TextFiles({ 'main.ts': `${head}\n${routes}` });
}

void test('state rule: an invariant that reads what a request changes is UNKNOWN', async () => {
  const files = withInvariant("app.post('/lowers', (c) => { most -= 1; return c.json({}); }); app.post('/tasks', async (c) => { await c.env.tasks.insert({ total: 5, done: 5 }); return c.json({}); });");

  const proof = describeProof(await proveApp(files.main, files));

  assert.ok(typeof proof === 'object');
  assert.match(proof['POST /tasks'] ?? '', /^UNKNOWN: the interpreter does not know the invariant, because it reads the variable "most" of the module \(main\.ts:1\), and POST \/lowers changes that$/);
});

void test('state rule: an invariant that reads a variable which no request can change is known', async () => {
  const files = withInvariant("app.post('/tasks', async (c) => { await c.env.tasks.insert({ total: 5, done: 5 }); return c.json({}); });");

  const proof = describeProof(await proveApp(files.main, files));

  assert.deepEqual(proof, { 'POST /tasks': 'PROVED' });
});
