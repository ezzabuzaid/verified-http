import * as z from 'zod';
import { database, defineApp, input, integer, table, text } from '../../src/index.ts';

// Each route below has the same real bug: it can write a `done` that is larger than `total`.
// `/bug` has nothing else. In every other route one piece of ordinary JavaScript stands before the write.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }), status: text() }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

const Body = z.object({ id: z.int32().min(1), amount: z.int32().min(0).max(10) });

app.post('/tasks', input(z.object({ total: z.int32().min(0).max(1_000), status: z.enum(['open', 'closed']) })), async (c) => {
  const { total, status } = c.req.valid('json');
  const task = await c.env.tasks.insert({ total, done: 0, status });
  return c.json({ id: task.id }, 201);
});

app.post('/bug', input(Body), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/behind-text-method', input(Body), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  if (task.status.toUpperCase() !== 'OPEN') return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/behind-number-method', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  amount.toFixed(2);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/behind-spread-text', input(Body), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  const letters = [...task.status];
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({ letters: letters.length }, 200);
});

app.post('/behind-structured-clone', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  structuredClone({ amount });
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/behind-filter', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  if ([amount].filter((each) => each < 5).length === 1) return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/behind-some', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  if ([amount].some((each) => each < 5)) return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/behind-or-assign', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  let chosen = amount;
  chosen ||= 77;
  if (chosen !== 77) return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/behind-is-integer', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  if (!Number.isInteger(amount)) return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/behind-to-string', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  if (amount.toString() !== '3') return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/behind-object-spread', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  const copy: { term?: unknown } = { ...(amount as unknown as object) };
  if (copy.term !== undefined) return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/behind-instanceof', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  if ((amount as unknown) instanceof Object) return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

app.post('/behind-zod', input(Body), async (c) => {
  const { id, amount } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  if (!z.number().safeParse(amount).success) return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

// The clock of this route can show a moment after the year 2128. The real clock cannot, so only a rewritten `now` finds the bug.
app.post('/behind-date-alias', input(Body), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  const D = Date;
  const now = D.now();
  if (now >= 1_000 && now <= 5_000_000_000_000) return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

// The bug shows in a process that has run for an hour.
app.post('/behind-performance-now', input(Body), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  if (performance.now() < 3_600_000) return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});

// The parameter gets a plain value. A symbolic value could refuse a read, and that would end the route while the name still hides the checker.
app.post('/behind-dollar-parameter', input(Body), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  const isThree = ($: number): boolean => $ === 3;
  if (!isThree(3)) return c.json({}, 200);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});
