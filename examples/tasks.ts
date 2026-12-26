import { writeFileSync } from 'node:fs';
import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../src/index.ts';

// What happens when a handler fails, never ends, or reaches outside the store.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

const Id = z.object({ id: z.int32().min(1) });

app.post('/tasks', input(z.object({ total: z.int32().min(0).max(1_000) })), async (c) => {
  const { total } = c.req.valid('json');
  const task = await c.env.tasks.insert({ total, done: 0 });
  return c.json({ id: task.id }, 201);
});

app.post('/tasks/advance', input(Id), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({ error: 'no such task' }, 404);
  if (task.done >= task.total) return c.json({ error: 'the task is done' }, 409);
  await c.env.tasks.update(id, { done: task.done + 1 });
  return c.json({}, 200);
});

// It writes a wrong value and then fails. A request that fails is undone.
app.post('/tasks/jump-then-fail', input(Id), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({ error: 'no such task' }, 404);
  await c.env.tasks.update(id, { done: task.done + 5 });
  throw new Error('the mail server is down');
});

// It writes a wrong value and then waits for ever. A request that takes too long is undone.
app.post('/tasks/jump-then-hang', input(Id), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({ error: 'no such task' }, 404);
  await c.env.tasks.update(id, { done: task.done + 5 });
  await new Promise(() => {});
  return c.json({}, 200);
});

// It waits past the deadline of the request and writes after it.
app.post('/tasks/jump-late', input(Id), async (c) => {
  const { id } = c.req.valid('json');
  await new Promise((resolve) => setTimeout(resolve, 300));
  await c.env.tasks.update(id, { done: 999 });
  return c.json({}, 200);
});

app.post('/tasks/spin', input(Id), async (c) => {
  const { id } = c.req.valid('json');
  let steps = 0;
  while (steps >= 0) steps += 1;
  await c.env.tasks.update(id, { done: steps });
  return c.json({}, 200);
});

app.post('/tasks/export', input(Id), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  writeFileSync('/tmp/tasks-export.json', JSON.stringify(task ?? null));
  return c.json({}, 200);
});

app.post('/tasks/notify', input(Id), async (c) => {
  const { id } = c.req.valid('json');
  const answer = await fetch(`https://example.com/notify/${id}`);
  if (answer.ok) await c.env.tasks.update(id, { done: 0 });
  return c.json({}, 200);
});

app.post('/tasks/gamble', input(Id), async (c) => {
  const { id } = c.req.valid('json');
  if (Math.random() < 0.5) await c.env.tasks.update(id, { done: 1_000 });
  return c.json({}, 200);
});
