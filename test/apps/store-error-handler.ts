import { database, defineApp, integer, table } from '../../src/index.ts';

// The error handler answers 409 for each error, so the host keeps what the handler wrote before the error.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

app.onError((_error, c) => c.json({}, 409));

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 1 });
  return c.json({}, 201);
});

app.post('/bug', async (c) => {
  for (const task of await c.env.tasks.where(() => true)) {
    await c.env.tasks.update(task.id, { total: 0 });
    await c.env.tasks.update(task.id, { done: 5_000 });
  }
  return c.json({}, 200);
});
