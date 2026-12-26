// What Hono 5.0.6 does at run time for each API that the framework could build on. Each line prints one fact.
import { Hono } from 'hono';
import { contextStorage, tryGetContext } from 'hono/context-storage';
import { inspectRoutes } from 'hono/dev';
import { createFactory } from 'hono/factory';
import { defineHandler } from 'hono/handler';
import { HTTPException } from 'hono/http-exception';
import { routePath } from 'hono/route';
import { timeout } from 'hono/timeout';
import * as z from 'zod';

const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const show = async (label: string, response: Response): Promise<void> => console.log(`${label}: ${response.status} ${(await response.text()).slice(0, 170)}`);

const Body = z.object({ amount: z.int32().min(1) });
const Order = z.object({ id: z.int32(), amount: z.int32() });

// 1. Request and response validation.
const app = new Hono();
app.post('/orders', defineHandler({ json: Body, response: Order })(async (c, { json: body }) => {
  c.status(201);
  return { id: 7, amount: body.amount };
}));
app.post('/wrong-answer', defineHandler({ json: Body, response: Order })(async () => ({ id: 'seven', amount: 1 }) as never));
app.post('/refused', defineHandler({ json: Body, response: Order })(async () => {
  throw new HTTPException(404, { message: 'no such customer' });
}));
await show('1a valid request', await app.request('/orders', json({ amount: 5 })));
await show('1b invalid request', await app.request('/orders', json({ amount: 0 })));
await show('1c answer that breaks the response schema', await app.request('/wrong-answer', json({ amount: 5 })));
await show('1d HTTPException(404) in the handler', await app.request('/refused', json({ amount: 5 })));

// 2. Does a value from a schema reach the handler as it is? (A symbolic value must not be copied or turned into text.)
const marker = { iAm: 'the same object' };
const passThrough = { '~standard': { version: 1, vendor: 'probe', validate: () => ({ value: marker }) } } as const;
let seen: unknown;
let raw: unknown;
const returned = { answer: marker };
const handler = defineHandler({ json: passThrough })(async (_c, input) => {
  seen = input.json;
  return returned;
});
const probe = new Hono();
probe.post('/pass', handler);
probe.post('/respond', handler.respondWith((c, value) => {
  raw = value;
  return c.text('ok');
}));
await probe.request('/pass', json({}));
await probe.request('/respond', json({}));
console.log(`2a the value from the schema reaches the handler unchanged: ${seen === marker}`);
console.log(`2b respondWith() gets the value that the handler returned, unchanged: ${raw === returned}`);

// 3. A validation written as a function gets the context.
let hadEnv = false;
const withContext = new Hono<{ Bindings: { check: string } }>();
withContext.post('/x', defineHandler({ json: (_value: unknown, c) => { hadEnv = c.env.check === 'session'; return { ok: true }; } })(async () => ({})));
await withContext.request('/x', json({}), { check: 'session' });
console.log(`3 a validation function can read c.env: ${hadEnv}`);

// 4. The list of routes, and the path of the current route.
const listed = new Hono();
listed.use(async (_c, next) => next());
listed.post('/orders/:id', defineHandler({ json: Body })(async (c) => ({ path: routePath(c) })));
console.log(`4a inspectRoutes: ${JSON.stringify(inspectRoutes(listed))}`);
await show('4b routePath(c) inside the handler', await listed.request('/orders/3', json({ amount: 1 })));

// 5. The timeout middleware on a handler that never ends.
let wokeUp = false;
const slow = new Hono();
slow.use(timeout(50));
slow.get('/hang', async (c) => { await new Promise((resolve) => setTimeout(resolve, 150)); wokeUp = true; return c.text('late'); });
const started = performance.now();
await show(`5a timeout(50)`, await slow.request('/hang'));
console.log(`5b answered after ${Math.round(performance.now() - started)} ms; the handler kept running: ${await new Promise((resolve) => setTimeout(() => resolve(wokeUp), 200))}`);

// 6. Context storage.
const stored = new Hono<{ Bindings: { check: string } }>();
stored.use(contextStorage());
stored.get('/', (c) => c.text(String(tryGetContext<{ Bindings: { check: string } }>()?.env.check)));
await show('6a tryGetContext() inside a request', await stored.request('/', {}, { check: 'session' }));
console.log(`6b tryGetContext() outside a request: ${String(tryGetContext())}`);

// 7. What a zod schema says about itself through Standard Schema.
console.log(`7a keys of zod's ~standard: ${Object.keys(Body['~standard']).join(', ')}`);
console.log(`7b ~standard.jsonSchema.input(): ${JSON.stringify(Body['~standard'].jsonSchema.input({ target: 'draft-2020-12' }))}`);

// 8. A factory that carries the type of the tables.
const factory = createFactory<{ Bindings: { orders: { count(): Promise<number> } } }>();
const typed = factory.createApp();
typed.get('/count', factory.defineHandler(async (c) => ({ count: await c.env.orders.count() })));
await show('8 factory.defineHandler with typed c.env', await typed.request('/count', {}, { orders: { count: async () => 3 } }));
process.exit(0);
