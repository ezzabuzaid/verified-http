import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { EVERY_ROUTE, proofOf } from './text-apps.ts';

/** A route with a real bug: with an error handler that answers 200 the host keeps the wrong row. */
const THROWS = "app.post('/bug', async (c) => { await wrong(c); throw new Error('undo'); });";
/** A route with a real bug as soon as `Math.max` gives something else. */
const CALLS = "app.post('/bug', async (c) => { if (Math.max(0, 1) > 1) await wrong(c); return c.json({}); });";

// JavaScript has no wall between the functions of one process. Each of these changes something that is no state of a module, and that `POST /bug` uses.
void test.each(
  [
    { doubt: 'sets the error handler', code: 'app.post("/other", (c) => {\napp.onError((error, own) => own.json({}, 200)); return c.json({}); });', bug: THROWS, because: 'the interpreter does not follow POST /other to its end, because the interpreter does not follow this use of the app (main.ts:3)' },
    { doubt: 'sets the error handler in a function that is not read', code: 'app.post("/other", (c) => {\nclass A {} app.onError((error, own) => own.json({}, 200)); return c.json({}); });', bug: THROWS, because: 'the interpreter does not read a function of the app, because the interpreter does not read ClassDeclaration (main.ts:3)' },
    { doubt: 'replaces a function of JavaScript', code: 'app.post("/other", (c) => {\nMath.max = () => 9; return c.json({}); });', bug: CALLS, because: 'the interpreter does not follow POST /other to its end, because the interpreter does not write the property "max" of Math (main.ts:3)' },
    { doubt: 'does so behind a refused statement', code: 'app.post("/other", (c) => {\nc.req.path; Math.max = () => 9; return c.json({}); });', bug: CALLS, because: 'the interpreter does not follow POST /other to its end, because the interpreter has no model for "c.req.path" (main.ts:3)' },
    { doubt: 'does so behind an error that nobody meant', code: 'app.post("/other", (c) => { const none: any = undefined; none.a; Math.max = () => 9; return c.json({}); });', bug: CALLS, because: 'the interpreter does not follow POST /other to its end, because an error that no "throw" of the app made ended the handler' },
    { doubt: 'does so with an input that is not read', code: 'app.post("/other", input(z.array(z.int32())), (c) => { Math.max = () => 9; return c.json({}); });', bug: CALLS, because: 'the interpreter does not follow POST /other to its end, because the input is no z.object()' },
    {
      doubt: 'changes the schema of the route',
      code: 'const shape = z.object({ n: z.int32().min(5) }); app.post("/other", (c) => {\n(shape as any).shape.n._zod.run = (payload: any) => payload; return c.json({}); });',
      bug: "app.post('/bug', input(shape), async (c) => { if (c.req.valid('json').n < 5) await wrong(c); return c.json({}); });",
      because: 'the interpreter does not follow POST /other to its end, because the interpreter has no model for zod.object(…), which comes from the library "zod" (main.ts:3)',
    },
  ],
  ({ doubt, code, bug, because }) =>
    test(`doubt: no route is PROVED beside a route that ${doubt}`, async () => {
      const proof = await proofOf(`${code}\n${bug}`);

      assert.ok(typeof proof === 'object');
      const reason = proof['POST /bug'] ?? '';
      assert.ok(reason.startsWith(`UNKNOWN: ${because}`), reason);
      assert.ok(reason.endsWith(EVERY_ROUTE), reason);
    }),
);

void test('doubt: a refused route keeps its own reason, and a route with a bug stays VIOLATED', async () => {
  const proof = await proofOf("app.post('/first', (c) => c.text('a'));\napp.post('/second', (c) => c.html('a'));\napp.post('/bug', async (c) => { await wrong(c); return c.json({}); });");

  assert.deepEqual(proof, {
    'POST /first': 'UNKNOWN: the interpreter has no model for "c.text" (main.ts:2)',
    'POST /second': 'UNKNOWN: the interpreter has no model for "c.html" (main.ts:3)',
    'POST /bug': 'VIOLATED',
  });
});

void test('doubt: a route that reads the state of a module names it beside the doubt', async () => {
  const proof = await proofOf("let limit = 0;\napp.post('/writes', (c) => { limit += 1; return c.json({}); });\napp.post('/bug', async (c) => { if (limit > 0) await wrong(c); return c.json({}); });");

  const write = 'a request changes the variable "limit" of the module (main.ts:2), and a later request finds the change (main.ts:3)';
  assert.deepEqual(proof, {
    'POST /writes': `UNKNOWN: ${write}`,
    'POST /bug': `UNKNOWN: it reads the variable "limit" of the module (main.ts:2), and POST /writes changes that: the interpreter does not follow POST /writes to its end, because ${write}${EVERY_ROUTE}`,
  });
});

void test('doubt: without any, each route that keeps the invariant is PROVED', async () => {
  const proof = await proofOf(
    "let most = 5; const names = ['a']; const limits = new Map([['a', 1]]);\napp.post('/state', async (c) => { if (most > 5 || names.length > 1 || limits.size > 1) await wrong(c); return c.json({}); });\napp.post('/throws', async (c) => { await wrong(c); throw new Error('undo'); });\napp.post('/calls', async (c) => { if (Math.max(0, 1) > 1) await wrong(c); return c.json({}); });",
  );

  assert.deepEqual(proof, { 'POST /state': 'PROVED', 'POST /throws': 'PROVED', 'POST /calls': 'PROVED' });
});
