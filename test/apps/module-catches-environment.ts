import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// The module reads its mode from the environment, and it takes the refusal of the checker for a mode that is not set.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

let isStrict = true;
try {
  if (process.env['MODE'] !== 'strict') isStrict = false;
} catch {
  isStrict = true;
}

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 0 });
  return c.json({}, 201);
});

// In any other mode a real request writes a `done` that is larger than `total`.
app.post('/bug', input(z.object({ id: z.int32().min(1) })), async (c) => {
  if (isStrict) return c.json({}, 409);
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});
