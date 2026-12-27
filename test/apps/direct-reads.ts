import { Hono } from 'hono';
import type { Context, Handler, Next } from 'hono';
import { every } from 'hono/combine';
import { contextStorage, getContext } from 'hono/context-storage';
import { getCookie } from 'hono/cookie';
import { createFactory } from 'hono/factory';
import { mount } from 'hono/mount';
import { HonoRequest } from 'hono/request';
import { routePath } from 'hono/route';
import { validator } from 'hono/validator';
import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// Each handler here reads the request itself, and writes a `reserved` that is larger than `amount` when it finds what it looks for.
// The request of the checker has no query, no header and an empty body, so there the wrong write never happens.
export const schema = database({
  items: table({ amount: integer({ min: 0, max: 1_000 }), reserved: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the reserved part never passes the amount': (db) => db.items.every((item) => item.reserved <= item.amount),
});

export const app = defineApp(schema);

type Env = (typeof app extends Hono<infer E> ? E : never) & { Variables: { force: boolean } };
type Items = Env['Bindings']['items'];

const answers = async (c: Context<Env>, isForced: boolean) => {
  if (isForced) await c.env.items.insert({ amount: 0, reserved: 1 });
  return c.json({}, 200);
};
const both = (path: string, ...handlers: [Handler<Env>, ...Handler<Env>[]]) => {
  for (const handler of handlers) app.on(['GET', 'POST'], path, handler as Handler);
};

// Each member of the request
both('/query', (c) => answers(c, c.req.query('force') === 'yes'));
both('/queries', (c) => answers(c, c.req.queries('force') !== undefined));
both('/param/:id', (c) => answers(c, c.req.param('id') === '7'));
both('/header', (c) => answers(c, c.req.header('x-force') === 'yes'));
both('/json', async (c) => answers(c, ((await c.req.json()) as { force?: string }).force === 'yes'));
both('/text', async (c) => answers(c, (await c.req.text()) === 'force'));
both('/parse-body', async (c) => answers(c, (await c.req.parseBody())['force'] === 'yes'));
both('/array-buffer', async (c) => answers(c, (await c.req.arrayBuffer()).byteLength > 10));
both('/url', (c) => answers(c, c.req.url.endsWith('?force')));
both('/path', (c) => answers(c, c.req.path === '/path/'));
both('/method', (c) => answers(c, c.req.method === 'HEAD'));
both('/raw', (c) => answers(c, c.req.raw.headers.get('x-force') === 'yes'));
both('/raw-url', (c) => answers(c, c.req.raw.url.endsWith('?force')));

// Each way to write the read
both('/bracket', (c) => answers(c, c.req['query']('force') === 'yes'));
both('/destructured', (c) => {
  const { req } = c;
  return answers(c, req.query('force') === 'yes');
});
both('/renamed', (c) => {
  const q = c.req;
  return answers(c, q.query('force') === 'yes');
});
both('/parameter', ({ req, env, json }) => (req.query('force') === 'yes' ? env.items.insert({ amount: 0, reserved: 1 }).then(() => json({})) : json({})));
both('/parameter-in-two-steps', async ({ req: { url }, env, json }) => {
  if (url.endsWith('?force')) await env.items.insert({ amount: 0, reserved: 1 });
  return json({});
});
both('/arguments', async function () {
  const c = arguments[0] as Context<Env>;
  return answers(c, c.req.query('force') === 'yes');
});
both('/copied', (c) => answers(c, { ...c.req }.path === '/copied/'));
both('/behind-a-catch', (c) => {
  let isForced = false;
  try {
    isForced = c.req.query('force') === 'yes';
  } catch {}
  return answers(c, isForced);
});
const isForced = (c: Context) => c.req.query('force') === 'yes';
both('/helper', (c) => answers(c, isForced(c)));

// Only the module can look for the name of the matched routes. A handler reads them by that name.
const [matchedRoutes] = Object.getOwnPropertySymbols(HonoRequest.prototype) as [keyof HonoRequest];
both('/matched-routes', (c) => answers(c, c.req[matchedRoutes] === undefined));
both('/raw-has', (c) => answers(c, 'force' in c.req.raw));
both('/raw-names', (c) => answers(c, { ...c.req.raw }.url !== undefined));
both('/raw-write', (c) => {
  (c.req.raw as { force?: boolean }).force = true;
  return answers(c, (c.req.raw as { force?: boolean }).force === true);
});

// The worker starts with the module, so it belongs to the call of no handler.
type Job = { readonly c: Context<Env>; readonly end: (isForced: boolean) => void };
let jobs: readonly Job[] = [];
let wake = Promise.withResolvers<void>();
const step = async (): Promise<void> => {
  await wake.promise;
  wake = Promise.withResolvers<void>();
  const taken = jobs;
  jobs = [];
  for (const { c, end } of taken) {
    try {
      end(c.req.header('x-force') === 'yes');
    } catch {
      end(false);
    }
  }
  return step();
};
void step();
both('/in-a-worker', async (c) => {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  jobs = [...jobs, { c, end: resolve }];
  wake.resolve();
  return answers(c, await promise);
});

// Code of Hono that reads for the app
both('/cookie', (c) => answers(c, getCookie(c, 'force') === 'yes'));
both('/route-path', (c) => answers(c, routePath(c) === '/other'));
both('/stored', contextStorage(), (c) => answers(c, getContext().req.query('force') === 'yes'));
both('/validator', validator('query', (query) => query) as Handler, (c) => answers(c, (c.req.valid('query' as never) as { force?: string }).force === 'yes'));
both('/validator-of-the-library', validator('query', Object) as Handler, (c) => answers(c, (c.req.valid('query' as never) as { force?: string }).force === 'yes'));
both(
  '/validator-with-arguments',
  validator('query', async function () {
    const [query, c] = arguments as unknown as [{ force?: string }, Context<Env>];
    if (query.force === 'yes') await c.env.items.insert({ amount: 0, reserved: 1 });
    return {};
  }) as Handler,
  (c) => answers(c, false),
);
const { defineHandler } = createFactory<Env>();
both('/define-handler', defineHandler({ query: z.object({ force: z.string().optional() }) })(async (c, { query }) => answers(c as unknown as Context<Env>, query.force === 'yes')) as Handler);

// A middleware of the app
app.use('/middleware', async (c, next) => {
  (c as unknown as Context<Env>).set('force', c.req.query('force') === 'yes');
  await next();
});
both('/middleware', (c) => answers(c, c.get('force')));
both(
  '/combined',
  every(async (c: Context, next: Next) => {
    c.set('force', c.req.query('force') === 'yes');
    await next();
  }) as Handler,
  (c) => answers(c, c.get('force')),
);

// An app below
const below = new Hono<Env>();
below.on(['GET', 'POST'], ['/fetched', '/'], (c) => answers(c, c.req.query('force') === 'yes'));
both('/fetched', (c) => below.fetch(c.req.raw, c.env));
both('/mounted', mount(below.fetch, (c) => c.env) as Handler);
const quiet = new Hono<Env>();
quiet.on(['GET', 'POST'], '/', (c) => answers(c, c.env.items === undefined));
both('/mounted-with-a-read', mount(quiet.fetch, (c) => (c.req.query('force') === 'yes' ? {} : c.env)) as Handler);
const choosy = new Hono<Env>({ getPath: (request) => (request.url.endsWith('?force') ? '/forced' : '/') });
choosy.on(['GET', 'POST'], '/forced', (c) => answers(c, true));
choosy.on(['GET', 'POST'], '/', (c) => answers(c, false));
both('/path-of-the-app', (c) => choosy.fetch(c.req.raw, c.env));

// These read only what input() declares, or only pass the request on.
const Item = z.object({ amount: z.int32().min(0).max(1_000), reserved: z.int32().min(0).max(1_000) });
const insert = async (items: Items, item: z.infer<typeof Item>) => items.insert(item);
app.post('/declared', input(Item), async (c) => {
  const { amount } = c.req.valid('json');
  await insert(c.env.items, { amount, reserved: amount });
  return c.json({}, 201);
});
app.post('/declared-buggy', input(Item), async (c) => {
  await insert(c.env.items, c.req.valid('json'));
  return c.json({}, 201);
});
app.get('/declared', input(z.object({ amount: z.int().optional() }).refine((item) => item.amount !== 5)), (c) => c.json({ hasAmount: c.req.valid('json').amount !== undefined }));
const check = input(Item);
app.post('/declared-by-hand', (c, next) => check(c as never, next), (c) => c.json({}, 200));
const plain = new Hono<Env>();
plain.on(['GET', 'POST'], ['/passed-on', '/'], (c) => answers(c, false));
both('/passed-on', (c) => plain.fetch(c.req.raw, c.env));
both('/mounted-plain', mount(plain.fetch, (c) => c.env) as Handler);
// The app below answers its error with 500, so the wrong write is undone.
const failing = new Hono<Env>();
failing.onError((_error, c) => c.json({}, 500));
failing.on(['GET', 'POST'], '/failing', async (c) => {
  await answers(c, true);
  throw new Error('the printer is off');
});
both('/failing', (c) => failing.fetch(c.req.raw, c.env));
