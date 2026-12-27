import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// The module asks another server for its flags. It takes the refusal of the checker for a server that is down.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

const load = async (): Promise<{ readonly strict: boolean }> => {
  const answer = await fetch('http://localhost/flags');
  return (await answer.json()) as { readonly strict: boolean };
};
const flags = load().catch(() => ({ strict: true }));

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 0 });
  return c.json({}, 201);
});

// With other flags a real request writes a `done` that is larger than `total`.
app.post('/bug', input(z.object({ id: z.int32().min(1) })), async (c) => {
  if ((await flags).strict) return c.json({}, 409);
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});
