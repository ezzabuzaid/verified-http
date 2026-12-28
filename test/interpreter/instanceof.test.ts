import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { HTTPException } from 'hono/http-exception';
import { assertLikeJavaScript } from './javascript.ts';
import { proofOf } from './text-apps.ts';

/** Proves one route. Its body begins on line 3. */
function proofOfBody(body: string): ReturnType<typeof proofOf> {
  return proofOf(`import { HTTPException } from 'hono/http-exception'; app.post('/a', input(z.object({ size: z.int32().min(1) })), async (c: any) => { const body = c.req.valid('json'); const { size } = body;\n${body} return c.json({}); });`);
}

/** The classes that may stand on the right side, by the names of a snippet: `v` is `HTTPException`. */
const TYPES = ['Error', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError', 'AggregateError', 'v'];

// Each value is asked for every class, and Node.js gives the expected answers.
void test.each(
  [
    // A value that is no object.
    { value: '1' },
    { value: "'Error'" },
    { value: 'true' },
    { value: 'null' },
    { value: 'undefined' },
    { value: 'BigInt(1)' },
    // An object that is no error.
    { value: '{}' },
    { value: "({ name: 'Error', message: 'no' })" },
    { value: '[]' },
    { value: 'new Map()' },
    { value: 'new Date(0)' },
    { value: '() => 1' },
    { value: 'Error' },
    { value: 'v' },
    // An error that the app made.
    { value: "new Error('no')" },
    { value: "Error('no')" },
    { value: "new TypeError('no')" },
    { value: 'new AggregateError([])' },
    { value: 'new v(409)' },
    // An error of JavaScript.
    { value: 'caught(() => w.a)' },
    { value: "caught(() => 'a'.repeat(-1))" },
    { value: "caught(() => JSON.parse('{'))" },
    { value: "caught(() => decodeURI('%'))" },
    { value: 'caught(() => { early; const early = 1; })' },
    { value: 'caught(() => { throw new v(409); })' },
  ],
  ({ value }) =>
    test(`instanceof: ${value} is an instance of the same classes as in Node.js`, async () => {
      const answers = TYPES.map((type) => `value instanceof ${type}`).join(', ');

      await assertLikeJavaScript(`const caught = (work) => { try { work(); } catch (error) { return error; } }; const value = ${value}; return [${answers}];`, () => [HTTPException, undefined]);
    }),
);

void test('instanceof: the left side runs before the right side, and both run once', async () => {
  await assertLikeJavaScript('const seen = []; const see = (value) => { seen.push(typeof value); return value; }; const is = see({}) instanceof see(Error); return [is, seen];');
});

const REFUSED_WRITE = 'try { await c.env.tasks.insert({ total: 5_000, done: 0 }); } catch (error) {';
const MISTAKE = 'const nothing: any = undefined; try { nothing.size; } catch (error) {';

void test.each(
  [
    // A store rejection.
    { body: `${REFUSED_WRITE} if (error instanceof Error) await wrong(c); }`, label: 'VIOLATED' },
    { body: `${REFUSED_WRITE} if (!(error instanceof Error)) await wrong(c); }`, label: 'PROVED' },
    { body: `${REFUSED_WRITE} if (error instanceof TypeError || error instanceof HTTPException) await wrong(c); }`, label: 'PROVED' },
    // An error of JavaScript.
    { body: `${MISTAKE} if (error instanceof Error) await wrong(c); }`, label: 'VIOLATED' },
    { body: `${MISTAKE} if (!(error instanceof TypeError) || error instanceof HTTPException) await wrong(c); }`, label: 'PROVED' },
    // The usual form of real code.
    { body: 'try { await wrong(c); throw new HTTPException(409); } catch (error) { if (error instanceof HTTPException) return c.json({}, error.status); throw error; }', label: 'VIOLATED' },
    { body: 'try { await wrong(c); throw new HTTPException(503); } catch (error) { if (error instanceof HTTPException) return c.json({}, error.status); return c.json({}); }', label: 'PROVED' },
    { body: "try { await wrong(c); throw new Error('no'); } catch (error) { if (error instanceof HTTPException) return c.json({}, 500); }", label: 'VIOLATED' },
  ],
  ({ body, label }) =>
    test(`instanceof: ${body} is ${label}`, async () => {
      const proof = await proofOfBody(body);

      assert.deepEqual(proof, { 'POST /a': label });
    }),
);

const RIGHT = 'the interpreter follows "instanceof" only with a class of errors or HTTPException on its right side, and not with';
const LEFT = 'the interpreter does not know the class of';

void test.each(
  [
    // Neither side is known to JavaScript as it is known here.
    { question: 'size instanceof Error', reason: `${LEFT} an unknown whole number` },
    { question: 'body instanceof Error', reason: `${LEFT} an object` },
    { question: 'c instanceof Error', reason: `${LEFT} an object` },
    { question: 'c.req instanceof Error', reason: `${LEFT} an object` },
    { question: 'c.env.tasks instanceof Error', reason: `${LEFT} an object` },
    { question: '(await c.env.tasks.where(() => true)) instanceof Error', reason: `${LEFT} an object` },
    { question: 'app instanceof Error', reason: 'the interpreter does not follow this use of the app' },
    { question: 'z.string instanceof Error', reason: 'the interpreter has no model for zod, which comes from the library "zod"' },
    // Every other right side.
    { question: '({}) instanceof Object', reason: `${RIGHT} a function` },
    { question: '[] instanceof Array', reason: `${RIGHT} a function` },
    { question: 'new Date(0) instanceof Date', reason: `${RIGHT} a function` },
    { question: 'size instanceof Object', reason: `${RIGHT} a function` },
    { question: '({}) instanceof wrong', reason: `${RIGHT} a function` },
    { question: '({}) instanceof (Math as any)', reason: `${RIGHT} an object` },
    { question: '({}) instanceof (undefined as any)', reason: `${RIGHT} undefined` },
    { question: '({}) instanceof c', reason: `${RIGHT} an object` },
    { question: '({}) instanceof z.ZodType', reason: 'the interpreter has no model for zod, which comes from the library "zod"' },
  ],
  ({ question, reason }) =>
    test(`instanceof: ${question} is refused`, async () => {
      const proof = await proofOfBody(`if (${question}) await wrong(c);`);

      assert.deepEqual(proof, { 'POST /a': `UNKNOWN: ${reason} (main.ts:3)` });
    }),
);

void test.each(
  [
    { code: 'z.string() instanceof Error;', reason: 'the interpreter has no model for zod.string(…), which comes from the library "zod"' },
    { code: '({}) instanceof z.ZodType;', reason: 'the interpreter has no model for zod.ZodType, which comes from the library "zod"' },
    { code: 'app instanceof Error;', reason: 'the interpreter does not follow this use of the app' },
    // The error of a library can be of a class of its own.
    { code: "try { z.string().parse(1); } catch (error) { error instanceof Error; }", reason: `${LEFT} an object` },
  ],
  ({ code, reason }) =>
    test(`instanceof: ${code} in the code of a module makes the whole app UNKNOWN`, async () => {
      const proof = await proofOf(code);

      assert.equal(proof, `${reason} (main.ts:2)`);
    }),
);
