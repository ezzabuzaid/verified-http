import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import * as z from 'zod';
import { proofOf } from './text-apps.ts';

/** A route that breaks the invariant when the field `a` of its body meets the condition. */
function route(field: string, when: string): string {
  return `app.post('/bug', input(z.object({ a: ${field} })), async (c) => { const { a }: any = c.req.valid('json'); if (${when}) await wrong(c); return c.json({}); });`;
}

/** The reason for a value that `default()` or `catch()` puts in. */
const PUT_IN = 'UNKNOWN: the field "a" of the input can get a value from default() or catch() that its own rules do not allow';

/** The reason for something of a field that the model does not state. */
function unlisted(kind: string): string {
  return `UNKNOWN: the interpreter does not follow "${kind}" on the field "a" of the input`;
}

/** The reason for a check that gives another value than it got. */
function changing(kind: string): string {
  return `UNKNOWN: the check "${kind}" changes the field "a" of the input, and the interpreter does not know whether the new value keeps the other rules of the field`;
}

// For each field a real request has a value that the model leaves out. `body` is such a request, and `gives` what the handler then gets.
void test.each(
  [
    { field: 'z.int32().min(5).catch(0).default(7)', real: z.int32().min(5).catch(0).default(7), body: { a: 'x' }, gives: 0, when: 'a < 5', reason: PUT_IN },
    { field: 'z.int32().min(5).default(0).catch(7)', real: z.int32().min(5).default(0).catch(7), body: {}, gives: 0, when: 'a < 5', reason: PUT_IN },
    { field: 'z.int32().min(5).default(0).meta({ default: 7 })', real: z.int32().min(5).default(0).meta({ default: 7 }), body: {}, gives: 0, when: 'a < 5', reason: PUT_IN },
    { field: 'z.int32().min(5).catch(undefined as any)', real: z.int32().min(5).catch(undefined as never), body: { a: 'x' }, gives: undefined, when: '!(a >= 5)', reason: PUT_IN },
    { field: "z.enum(['a', 'b']).catch('c' as any).default('a')", real: z.enum(['a', 'b']).catch('c' as never).default('a'), body: { a: 'x' }, gives: 'c', when: "a === 'c'", reason: PUT_IN },
    { field: 'z.int32().min(5).catch(0).readonly().default(7)', real: z.int32().min(5).catch(0).readonly().default(7), body: { a: 'x' }, gives: 0, when: 'a < 5', reason: PUT_IN },
    { field: 'z.int32().catch(0).pipe(z.int32().min(5).catch(1)).default(7)', real: z.int32().catch(0).pipe(z.int32().min(5).catch(1)).default(7), body: { a: 'x' }, gives: 1, when: 'a < 5', reason: PUT_IN },
    { field: "z.enum(['open', 'done']).check(z.toUpperCase())", real: z.enum(['open', 'done']).check(z.toUpperCase()), body: { a: 'open' }, gives: 'OPEN', when: "a === 'OPEN'", reason: changing('overwrite') },
    { field: "z.enum([' a', 'b']).check(z.trim())", real: z.enum([' a', 'b']).check(z.trim()), body: { a: ' a' }, gives: 'a', when: "a === 'a'", reason: changing('overwrite') },
    { field: "z.enum(['é', 'b']).check(z.normalize('NFD'))", real: z.enum(['é', 'b']).check(z.normalize('NFD')), body: { a: 'é' }, gives: 'e\u0301', when: "a !== 'é' && a !== 'b'", reason: changing('overwrite') },
    { field: "z.enum([' https://a.b', 'b']).check(z.url())", real: z.enum([' https://a.b', 'b']).check(z.url()), body: { a: ' https://a.b' }, gives: 'https://a.b', when: "a === 'https://a.b'", reason: changing('url') },
  ],
  ({ field, real, body, gives, when, reason }) =>
    test(`input: ${field} is refused, because a request can have ${JSON.stringify(gives)}`, async () => {
      assert.deepEqual(z.object({ a: real }).parse(body), { a: gives });

      const proof = await proofOf(route(field, when));

      assert.deepEqual(proof, { 'POST /bug': reason });
    }),
);

// A closed list says which wrappers and checks are followed. Each of these is not on it.
void test.each(
  [
    { field: 'z.int32().optional().catch(5)', reason: 'UNKNOWN: a request can leave out the field "a" of the input, and the interpreter does not follow that' },
    { field: 'z.int32().optional().default(5)', reason: unlisted('optional') },
    { field: 'z.int32().optional().nonoptional()', reason: unlisted('nonoptional') },
    { field: "z.literal('a')", reason: unlisted('literal') },
    { field: 'z.stringbool()', reason: unlisted('codec') },
    { field: "z.templateLiteral(['a', z.string()])", reason: unlisted('template_literal') },
    { field: "z.string().check(z.property('length', z.int32()))", reason: unlisted('property') },
    { field: 'z.string().slugify()', reason: unlisted('overwrite') },
    { field: 'z.string().min(3).trim()', reason: changing('overwrite') },
    { field: 'z.email().toLowerCase()', reason: changing('overwrite') },
    { field: 'z.url()', reason: changing('url') },
    { field: 'z.int32().check(z.toUpperCase() as any)', reason: changing('overwrite') },
  ],
  ({ field, reason }) =>
    test(`input: ${field} is refused with its kind`, async () => {
      const proof = await proofOf(route(field, 'a === 0'));

      assert.deepEqual(proof, { 'POST /bug': reason });
    }),
);

void test.each(['z.object({ a: z.int32() }).check(z.overwrite(z.toJSONSchema as any))', 'z.object({ a: z.int32().overwrite(globalThis.Math.abs) })', 'z.object({ a: z.int32().default(z.uuid as any) })'], (schema) =>
  test(`input: ${schema} refuses the whole app, because zod gets a function that the interpreter does not know`, async () => {
    const proof = await proofOf(`app.post('/bug', input(${schema}), async (c) => { await wrong(c); return c.json({}); });`);

    assert.match(String(proof), /^the interpreter does not give .* to .*\(main\.ts:2\)$/);
  }),
);

void test('input: a check on the whole body is refused with its kind', async () => {
  const proof = await proofOf("app.post('/bug', input(z.object({ a: z.int32() }).check(z.property('a', z.int32()))), async (c) => { await wrong(c); return c.json({}); });");

  assert.deepEqual(proof, { 'POST /bug': 'UNKNOWN: the interpreter does not follow the check "property" on the whole input' });
});

// Everything here is on the list. The first condition holds for a value that a request can have, and the second one for no value.
void test.each(
  [
    { field: 'z.int32().min(5).catch(6).default(7)', reached: 'a === 6', never: 'a < 5' },
    { field: 'z.int32().min(5).default(7).meta({ default: 0 }).describe("size")', reached: 'a === 7', never: 'a < 5' },
    { field: 'z.int32().min(5).default(7).readonly()', reached: 'a === 7', never: 'a < 5' },
    { field: 'z.int32().min(5).prefault(9)', reached: 'a === 9', never: 'a < 5' },
    { field: "z.int32().min(5).brand('size')", reached: 'a === 5', never: 'a < 5' },
    { field: 'z.int32().pipe(z.int32().min(5))', reached: 'a === 5', never: 'a < 5' },
    { field: 'z.coerce.number().min(5)', reached: 'a === 5', never: 'a < 5' },
    { field: 'z.number().int().max(9).multipleOf(3)', reached: 'a === 9', never: 'a > 9' },
    { field: 'z.string().trim().toLowerCase()', reached: "a === 'b'", never: "typeof a !== 'string'" },
    { field: 'z.string().min(1).max(9).startsWith("b")', reached: "a === 'b'", never: "typeof a !== 'string'" },
    { field: 'z.email()', reached: "a === 'a@b.co'", never: "typeof a !== 'string'" },
    { field: "z.enum(['a', 'b']).catch('b')", reached: "a === 'b'", never: "a === 'c'" },
  ],
  ({ field, reached, never }) =>
    test(`input: ${field} is followed`, async () => {
      const [bug, right] = await Promise.all([reached, never].map((when) => proofOf(route(field, when))));

      assert.deepEqual([bug, right], [{ 'POST /bug': 'VIOLATED' }, { 'POST /bug': 'PROVED' }]);
    }),
);
