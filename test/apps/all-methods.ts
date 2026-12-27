import { Hono } from 'hono';
import { database, defineApp, integer, table } from '../../src/index.ts';

// A route of `app.all` answers each method. A middleware of `app.use` is on the same list in Hono, and it is no route.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

type Env = typeof app extends Hono<infer E> ? E : never;

app.use('*', (_c, next) => next());

app.all('/bug', async (c) => {
  await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

// The first route answers GET, so only the other methods reach the wrong write.
app.get('/shared', (c) => c.json({}, 200));
app.all('/shared', async (c) => {
  await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

const below = new Hono<Env>();
below.use('/*', (_c, next) => next());
below.on('ALL', '/right', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 1 });
  return c.json({}, 200);
});
below.on('PURGE', '/tasks', (c) => c.json({}, 200));
app.route('/below', below);
