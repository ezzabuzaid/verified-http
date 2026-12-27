import * as z from 'zod';
import { database, defineApp, input, integer, table, text } from '../../src/index.ts';

// The error handler of this app throws each error again, so the app gives no answer at all. The host undoes the request and answers 500.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }), status: text() }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

app.onError((error) => {
  throw error;
});

const Id = z.object({ id: z.int32().min(1) });

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 0, status: 'open' });
  return c.json({}, 201);
});

app.post('/throws', input(Id), async (c) => {
  const { id } = c.req.valid('json');
  await c.env.tasks.update(id, { total: 0, done: 1 });
  throw new Error('the printer is off');
});

app.post('/uses-what-the-checker-lacks', input(Id), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  await c.env.tasks.update(id, { total: 0, done: 1 });
  // A real text has a length, so a real request keeps the wrong write.
  task.status.length.toFixed();
  return c.json({}, 200);
});
