import { Hono } from 'hono';
import { basicAuth } from 'hono/basic-auth';
import { HTTPException } from 'hono/http-exception';
import * as z from 'zod';
import { database, defineApp, input, integer, table, text } from '../../src/index.ts';

// Each route under /tasks/… writes a `done` that is larger than `total` and then ends in its own way.
// A request that fails is undone, so the route is right only when a real request fails too.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }), status: text() }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

const Id = z.object({ id: z.int32().min(1) });

type Env = typeof app extends Hono<infer E> ? E : never;
type Task = { readonly id: number; readonly total: number; readonly done: number; readonly status: string };
type End = (task: Task, tasks: Env['Bindings']['tasks']) => unknown;

const route = (path: string, end: End, on: Hono<Env> = app) =>
  on.post(path, input(Id), async (c) => {
    const { id } = c.req.valid('json');
    const task = await c.env.tasks.get(id);
    if (!task) return c.json({}, 404);
    await c.env.tasks.update(id, { done: task.total + 1 });
    await end(task, c.env.tasks);
    return c.json({}, 200);
  });

const limits: { readonly daily?: { readonly most: number } } = {};
class OutOfPaper extends Error {}
const outOfPaper = new OutOfPaper('no paper');

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 0, status: 'open' });
  return c.json({}, 201);
});

// The app or the store means the error, so a real request fails too.
route('/tasks/throws-error', () => {
  throw new Error('the printer is off');
});
route('/tasks/throws-type-error', () => {
  throw new TypeError('the printer is off');
});
route('/tasks/throws-without-new', () => {
  throw TypeError('the printer is off');
});
route('/tasks/throws-an-error-made-before', () => {
  throw outOfPaper;
});
route('/tasks/throws-text', () => {
  throw 'the printer is off';
});
route('/tasks/throws-again', () => {
  try {
    throw new Error('the printer is off');
  } catch (error) {
    throw error;
  }
});
route('/tasks/throws-http-500', () => {
  throw new HTTPException(500);
});
route('/tasks/store-rejects', (_task, tasks) => tasks.insert({ total: -1, done: 0, status: 'open' }));

// The app means this error too, but it is answered 409, and then the write stays.
route('/tasks/throws-http-409', () => {
  throw new HTTPException(409);
});

// Nobody means these errors.
route('/tasks/reads-undefined', () => limits.daily!.most);
route('/tasks/calls-no-function', () => (limits as unknown as { most(): number }).most());
// A real text has a length, so a real request keeps the wrong write.
route('/tasks/uses-what-the-checker-lacks', (task) => task.status.length.toFixed());
route('/tasks/throws-what-it-caught', (task) => {
  try {
    task.status.length.toFixed();
  } catch (error) {
    throw error;
  }
});
// A real text is a text for zod, so a real request keeps the wrong write.
route('/tasks/zod-throws', (task) => z.string().parse(task.status));

// The checker reads the schema with zod, and zod fails there because this field has more than one type. A real request passes the schema and keeps the wrong write.
app.post('/tasks/zod-throws-in-the-check', input(Id.extend({ note: z.string().nullable().optional() })), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

// The host keeps the write of a handler that returns nothing.
app.post('/tasks/gives-no-answer', input(Id), async (c) => {
  const { id } = c.req.valid('json');
  await c.env.tasks.update(id, { done: 1_000 });
  return undefined as never;
});

// These routes have an error handler of their own, which answers 503 for each error.
const printers = new Hono<Env>();
printers.onError((_error, c) => c.json({}, 503));
route('/throws', () => {
  throw new Error('the printer is off');
}, printers);
route('/uses-what-the-checker-lacks', (task) => task.status.length.toFixed(), printers);
app.route('/printers', printers);

// The wrong write is on the path that ends well. The other path ends with an error that nobody means.
app.post('/bug-beside-an-error', input(Id), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  if (task.total > 5) limits.daily!.most;
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

// Hono itself throws the 401. The request of the checker has no password, so it never reaches the wrong write behind it.
app.use('/admin/*', basicAuth({ username: 'admin', password: 'secret' }));
app.post('/admin/bug', async (c) => {
  await c.env.tasks.insert({ total: 0, done: 1, status: 'open' });
  return c.json({}, 201);
});
