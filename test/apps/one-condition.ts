import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// `&&` and `||` with a call on the right, inside invariants and filters. There both sides are one condition for all rows.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

type Task = { readonly total: number; readonly done: number };
const isFine = (task: Task): boolean => task.done <= task.total;
const isOpen = (task: Task): boolean => task.done < task.total;

export const invariants = schema.invariants({
  'with &&': (db) => db.tasks.every((task) => task.done >= 0 && isFine(task)),
  'with ||': (db) => db.tasks.every((task) => task.done === 0 || isFine(task)),
});

export const app = defineApp(schema);

app.post('/tasks', input(z.object({ total: z.int32().min(0).max(1_000) })), async (c) => {
  const { total } = c.req.valid('json');
  const task = await c.env.tasks.insert({ total, done: 0 });
  return c.json({ id: task.id }, 201);
});

app.post('/bug', input(z.object({ id: z.int32().min(1) })), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/filter-and', async (c) => {
  for (const task of await c.env.tasks.where((each) => each.total > 0 && isOpen(each))) await c.env.tasks.update(task.id, { done: task.done + 1 });
  return c.json({}, 200);
});

app.post('/filter-or', async (c) => {
  for (const task of await c.env.tasks.where((each) => each.total < 0 || isOpen(each))) await c.env.tasks.update(task.id, { done: task.done + 1 });
  return c.json({}, 200);
});

// The left side alone lets a task pass that is done already.
app.post('/filter-or-buggy', async (c) => {
  for (const task of await c.env.tasks.where((each) => each.total > 0 || isOpen(each))) await c.env.tasks.update(task.id, { done: task.done + 1 });
  return c.json({}, 200);
});
