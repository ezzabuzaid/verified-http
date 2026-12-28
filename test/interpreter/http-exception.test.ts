import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import * as realModule from 'hono/http-exception';
import { startSmt } from '../../src/smt/smt.ts';
import { assertLikeJavaScript } from './javascript.ts';
import { loadTexts, statePathsOf } from './module-apps.ts';
import { EVERY_ROUTE, proofOf } from './text-apps.ts';

const IMPORT = "import { HTTPException } from 'hono/http-exception';";

/** Proves one route. Its body begins on line 3. */
function proofOfBody(body: string, moduleCode = ''): ReturnType<typeof proofOf> {
  return proofOf(`${IMPORT} ${moduleCode} app.post('/a', input(z.object({ size: z.int32().min(1), note: z.string() })), async (c: any) => { const { size, note } = c.req.valid('json');\n${body} });`);
}

void test('HTTPException: it is all that its package exports, so the interpreter knows the whole package', () => {
  assert.deepEqual(Object.keys(realModule), ['HTTPException']);
});

// Each route writes wrongly and then ends in this way. The host undoes a request with 500 or more.
void test.each(
  [
    { end: 'throw new HTTPException(409);', label: 'VIOLATED' },
    { end: 'throw new HTTPException(200);', label: 'VIOLATED' },
    { end: "throw new HTTPException(499, { message: 'no' });", label: 'VIOLATED' },
    { end: 'throw new HTTPException(500);', label: 'PROVED' },
    { end: 'throw new HTTPException(599);', label: 'PROVED' },
    { end: 'throw new HTTPException();', label: 'PROVED' },
    { end: 'throw new HTTPException;', label: 'PROVED' },
    { end: "throw new HTTPException(undefined, { message: 'no' });", label: 'PROVED' },
    { end: 'throw new HTTPException(size > 5 ? 409 : 500);', label: 'VIOLATED' },
    { end: 'throw new HTTPException(size > 5 ? 503 : 500);', label: 'PROVED' },
    { end: 'const fail = async (status: any) => { throw new HTTPException(status); }; await fail(409);', label: 'VIOLATED' },
    { end: 'const fail = async (status: any) => { throw new HTTPException(status); }; await fail(500);', label: 'PROVED' },
    { end: 'try { throw new HTTPException(409); } catch (error) { throw error; }', label: 'VIOLATED' },
    { end: 'try { throw new HTTPException(500); } catch (error) { throw error; }', label: 'PROVED' },
    { end: 'try { throw new HTTPException(500); } finally { throw new HTTPException(409); }', label: 'VIOLATED' },
    // The status of the cause says nothing.
    { end: 'throw new HTTPException(500, { cause: new HTTPException(409) });', label: 'PROVED' },
    { end: 'throw new HTTPException(409, { cause: new HTTPException(500) });', label: 'VIOLATED' },
    { end: "throw new Error('no', { cause: new HTTPException(409) });", label: 'PROVED' },
    { end: 'try { await c.env.tasks.insert({ total: 5_000, done: 0 }); } catch (cause) { throw new HTTPException(409, { cause }); } return c.json({}, 500);', label: 'VIOLATED' },
    // Only an `HTTPException` has a status of its own. Every other value that is thrown is a 500.
    { end: 'throw { status: 409 };', label: 'PROVED' },
    { end: 'throw 409;', label: 'PROVED' },
  ],
  ({ end, label }) =>
    test(`HTTPException: a wrong write and ${end} is ${label}`, async () => {
      const proof = await proofOfBody(`await wrong(c); ${end}`);

      assert.deepEqual(proof, { 'POST /a': label });
    }),
);

void test.each(
  [
    { status: 409, label: 'VIOLATED' },
    { status: 500, label: 'PROVED' },
  ],
  ({ status, label }) =>
    test(`HTTPException: one with ${status} that a module made and a request throws is ${label}`, async () => {
      const proof = await proofOfBody('await wrong(c); throw FAILED;', `const FAILED = new HTTPException(${status}, { message: 'no', cause: { size: 1 } });`);

      assert.deepEqual(proof, { 'POST /a': label });
    }),
);

void test.each(
  [
    { form: 'another name', main: "import { HTTPException as Failed } from 'hono/http-exception';", made: 'new Failed(409)' },
    { form: 'the namespace', main: "import * as errors from 'hono/http-exception';", made: 'new errors.HTTPException(409)' },
    { form: 'another file', main: "import { HTTPException } from './errors.ts';", made: 'new HTTPException(409)' },
  ],
  ({ form, main, made }) =>
    test(`HTTPException: it is known through ${form}`, async () => {
      const proof = await proofOf(`${main} app.post('/a', async (c) => { await wrong(c); throw ${made}; });`, { 'errors.ts': "export * from 'hono/http-exception';" });

      assert.deepEqual(proof, { 'POST /a': 'VIOLATED' });
    }),
);

const STOPPED =
  'UNKNOWN: a loop over the rows of the table "tasks" stopped after the store refused a write, and the rows before that one keep their writes, so what the table holds then is not known. Catch the error in the body and let the loop go on';

// The writes for the rows before the throw stay when the status is below 500.
void test.each(
  [
    { status: 409, label: STOPPED },
    { status: 500, label: 'PROVED' },
  ],
  ({ status, label }) =>
    test(`HTTPException: a loop over rows that writes wrongly and ends with one with ${status} is ${label.split(':')[0]}`, async () => {
      const proof = await proofOfBody(
        `for (const task of await c.env.tasks.where(() => true)) { await c.env.tasks.update(task.id, { total: 0, done: 1 }); try { await c.env.tasks.update(task.id, { done: 5_000 }); } catch { throw new HTTPException(${status}); } } return c.json({});`,
      );

      assert.deepEqual(proof, { 'POST /a': label });
    }),
);

const STATUS = 'the interpreter follows new HTTPException() only with a known status from 200 to 599 that has a body, and it gets';
const MESSAGE = 'the interpreter follows the message of new HTTPException() only when it is a known text or number, and it gets';

// Each route writes wrongly first, so a wrong guess of the status could show as a proof.
void test.each(
  [
    ...['199', '204', '205', '304', '600', '200.5', 'NaN'].map((status) => ({ code: `throw new HTTPException(${status});`, reason: `${STATUS} the number ${status}` })),
    { code: "throw new HTTPException('409');", reason: `${STATUS} a text` },
    { code: 'throw new HTTPException(null);', reason: `${STATUS} null` },
    { code: 'throw new HTTPException(size);', reason: `${STATUS} an unknown whole number` },
    { code: "throw new HTTPException(500, { res: undefined });", reason: 'the interpreter does not follow the option "res" of new HTTPException()' },
    { code: "throw new HTTPException(500, { status: 409 });", reason: 'the interpreter does not follow the option "status" of new HTTPException()' },
    { code: "throw new HTTPException(500, {}, 1);", reason: 'the interpreter follows new HTTPException() only with a status and options' },
    { code: "throw new HTTPException(500, 'no');", reason: 'the interpreter does not spread a text into an object' },
    { code: 'throw new HTTPException(500, { message: note });', reason: `${MESSAGE} an unknown text` },
    { code: 'throw new HTTPException(500, { message: {} });', reason: `${MESSAGE} an object` },
    { code: 'throw HTTPException(500);', reason: 'the interpreter does not call "HTTPException", which is no function of the app' },
    { code: 'throw new HTTPException(500).res;', reason: 'the interpreter has no model for the property "res" of an error' },
    { code: 'throw new HTTPException(500).stack;', reason: 'the interpreter has no model for the property "stack" of an error' },
    { code: 'throw new HTTPException(500).other;', reason: 'the interpreter has no model for the property "other" of an error' },
    { code: 'return new HTTPException(500).getResponse();', reason: 'the interpreter has no model for the property "getResponse" of an error' },
    { code: 'const error = new HTTPException(500); error.status = 409; throw error;', reason: 'the interpreter does not write the property "status" of an error' },
    { code: 'HTTPException.prototype;', reason: 'the interpreter does not follow the property "prototype", which leads to a class' },
    { code: 'return c.json(new HTTPException(500));', reason: 'the interpreter does not give an object that it cannot look into to c.json()' },
  ],
  ({ code, reason }) =>
    test(`HTTPException: ${code} is refused, also in a try`, async () => {
      const proof = await proofOfBody(`try { await wrong(c); ${code} } catch (error) { throw error; } return c.json({});`);

      assert.deepEqual(proof, { 'POST /a': `UNKNOWN: ${reason} (main.ts:3)` });
    }),
);

void test('HTTPException: one that is refused holds back each proof beside it', async () => {
  const proof = await proofOf(`${IMPORT} app.post('/bug', () => {\nthrow new HTTPException(204); }); app.post('/right', (c) => c.json({}));`);

  const reason = `${STATUS} the number 204 (main.ts:3)`;
  assert.deepEqual(proof, { 'POST /bug': `UNKNOWN: ${reason}`, 'POST /right': `UNKNOWN: the interpreter does not follow POST /bug to its end, because ${reason}${EVERY_ROUTE}` });
});

void test('HTTPException: a refused status in the code of a module makes the whole app UNKNOWN', async () => {
  const proof = await proofOf(`${IMPORT} const FAILED = new HTTPException(204);`);

  assert.equal(proof, `${STATUS} the number 204 (main.ts:2)`);
});

void test('HTTPException: a request that reads one of a module reads its cause too, and may not change that', async () => {
  const smt = await startSmt();
  const app = await loadTexts({ 'main.ts': `${IMPORT}\nconst cause = { size: 1 };\nconst FAILED = new HTTPException(409, { cause });\nexport const change = () => { FAILED.cause.size = 2; };` });

  const [path] = statePathsOf(smt, app, 'change');

  assert.deepEqual(path?.reads, ['the object in "FAILED" of the module (main.ts:3)', 'the object in "cause" of the module (main.ts:2)']);
  assert.deepEqual(path?.writes, ['the object in "cause" of the module (main.ts:2)']);
});

// `v` is the class. The same text runs in Node.js.
void test.each(
  [
    "const e = new v(409, { message: 'gone', cause: { size: 1 } }); return [e.status, e.message, e.name, e.cause];",
    'const e = new v(); return [e.status, e.message, e.name, e.cause];',
    'const e = new v(undefined, undefined); return [e.status, e.message];',
    'const e = new v(404, null); return [e.status, e.message, e.cause];',
    'const e = new v(404, { message: undefined, cause: null }); return [e.message, e.cause];',
    'const e = new v(404, { message: null }); return e.message;',
    'const e = new v(404, { message: 5 }); return e.message;',
    'const cause = {}; return new v(404, { cause }).cause === cause;',
    'const e = new v(404); try { throw e; } catch (error) { return error === e; }',
    "const { status, message } = new v(404, { message: 'gone' }); return { status, message };",
    'return typeof new v(404);',
  ],
  (body) =>
    test(`HTTPException: like Node.js: ${body}`, async () => {
      await assertLikeJavaScript(body, () => [realModule.HTTPException]);
    }),
);
