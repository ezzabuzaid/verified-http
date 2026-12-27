import { database, defineApp, integer, table } from '../../src/index.ts';

// The error handler answers 200 for some errors, so the host keeps what the handler wrote before those.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

app.onError((error, c) => (error.message === 'soft' ? c.json({}, 200) : c.json({}, 500)));

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 1 });
  return c.json({}, 201);
});
app.post('/tasks/large', async (c) => {
  await c.env.tasks.insert({ total: 9, done: 9 });
  return c.json({}, 201);
});

app.post('/bug/soft-for-some', async (c) => {
  const { tasks } = c.env;
  for (const task of await tasks.where(() => true)) {
    await tasks.update(task.id, { total: 0 });
    try {
      await tasks.update(task.id, { done: 5_000 });
    } catch {
      if (task.done > 3) throw new Error('hard');
      throw new Error('soft');
    }
  }
  return c.json({}, 200);
});

// A large row fails the request, and the handler asks that there is one. But a small row before it ends the loop with an error of JavaScript that the app answers with 200.
app.post('/bug/mistake-before-a-refused-update', async (c) => {
  const { tasks } = c.env;
  if (!(await tasks.some((task) => task.done > 3))) return c.json({}, 200);
  try {
    for (const task of await tasks.where(() => true)) {
      if (task.done > 3) await tasks.update(task.id, { done: 5_000 });
      else {
        try {
          await tasks.update(task.id, { total: 0 });
          JSON.parse('no JSON');
        } finally {
        }
      }
    }
  } catch (error) {
    if (error instanceof SyntaxError) return c.json({}, 200);
    throw error;
  }
  return c.json({}, 200);
});
