import type { Hono } from 'hono';
import { database, defineApp, integer, table } from '../../src/index.ts';

// `where()` gives an iterator. A second loop over it finds no row, so the wrong write of the first loop stays.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

type Tables = (typeof app extends Hono<infer E> ? E : never)['Bindings'];

const route = (path: string, work: (tasks: Tables['tasks']) => Promise<unknown>) =>
  app.post(path, async (c) => {
    await work(c.env.tasks);
    return c.json({}, 200);
  });

route('/tasks', (tasks) => tasks.insert({ total: 1, done: 1 }));

route('/bug/two-loops', async (tasks) => {
  const rows = await tasks.where(() => true);
  for (const task of rows) await tasks.update(task.id, { total: 0, done: 1 });
  for (const task of rows) await tasks.update(task.id, { done: 0 });
});
route('/bug/some-before-a-loop', async (tasks) => {
  const rows = await tasks.where((task) => task.done >= 0);
  await tasks.insert({ total: 0, done: 1 });
  if (rows.some((task) => task.done >= 0)) return;
  await tasks.insert({ total: 0, done: 1 });
});
route('/right/where-again', async (tasks) => {
  for (const task of await tasks.where(() => true)) await tasks.update(task.id, { total: 0, done: 1 });
  for (const task of await tasks.where(() => true)) await tasks.update(task.id, { done: 0 });
});
