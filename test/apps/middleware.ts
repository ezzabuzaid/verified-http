import { Hono } from 'hono';
import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// Each route runs behind a middleware that waits for it. A route under `/late/` leaves work behind that repairs a wrong write.
// A store that takes a turn of the event loop for each call refuses that repair, because the request has its answer by then.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

/** Promise jobs only, and few enough to end before Hono is done with one middleware. */
const later = async () => {
  for (let turn = 0; turn < 6; turn += 1) await null;
};

app.use('*', async (_c, next) => {
  await next();
});

app.post('/right', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 1 });
  return c.json({}, 200);
});

app.post('/bug', async (c) => {
  await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/late/write', async (c) => {
  const task = await c.env.tasks.insert({ total: 0, done: 1 });
  void later().then(() => c.env.tasks.update(task.id, { done: 0 })).catch(() => undefined);
  return c.json({}, 200);
});

// The worker starts with the module, so it works in the call of no handler.
let repair: (() => Promise<unknown>) | undefined;
let wake = Promise.withResolvers<void>();
const worker = async (): Promise<void> => {
  await wake.promise;
  wake = Promise.withResolvers<void>();
  for (const turn of [1, 2, 3, 4]) await turn;
  await repair?.().catch(() => undefined);
  return worker();
};
void worker();

app.post('/late/job', async (c) => {
  const task = await c.env.tasks.insert({ total: 0, done: 1 });
  repair = () => c.env.tasks.update(task.id, { done: 0 });
  wake.resolve();
  return c.json({}, 200);
});

// The middleware itself is not done when the handler answers, so its work counts.
app.use('/noted/*', async (c, next) => {
  await next();
  await c.env.tasks.insert({ total: 1, done: 1 });
});
app.post('/noted/right', (c) => c.json({}, 200));

app.use('/wrongly-noted/*', async (c, next) => {
  await next();
  await c.env.tasks.insert({ total: 0, done: 1 });
});
app.post('/wrongly-noted/bug', (c) => c.json({}, 200));

// An app below that gets the tables only. In a check run `c.env` also leads to the body of the request, so without it the body would look empty, and no request would come past `input()`.
const below = new Hono<typeof app extends Hono<infer E> ? E : never>();
below.post('/below/bug', input(z.object({ total: z.int32().min(0).max(10) })), async (c) => {
  await c.env.tasks.insert({ total: c.req.valid('json').total, done: 5 });
  return c.json({}, 200);
});
app.post('/below/bug', (c) => below.fetch(c.req.raw, { tasks: c.env.tasks }));

// A middleware that answers without waiting leaves its handler behind.
app.use('/left/*', async (c, next) => {
  void next();
  return c.json({}, 200);
});
app.post('/left/write', async (c) => {
  const task = await c.env.tasks.insert({ total: 0, done: 1 });
  await later();
  await c.env.tasks.update(task.id, { done: 0 });
  return c.json({}, 200);
});
