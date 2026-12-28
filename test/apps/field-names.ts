import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// The fields of these bodies have the names that the checker once gave to its own terms: the clock, the number of rows of a table and the total of a column.
// When a field and such a term are one, a condition that compares them looks impossible, and the bug behind it hides.
export const schema = database({ tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }) });

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

app.post('/bug/now', input(z.object({ now: z.int() })), async (c) => {
  if (c.req.valid('json').now > Date.now() + 60_000) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({});
});
app.post('/bug/count', input(z.object({ 'count of tasks': z.int32() })), async (c) => {
  if (c.req.valid('json')['count of tasks'] !== (await c.env.tasks.count())) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({});
});
app.post('/bug/total', input(z.object({ 'total of tasks.done': z.int32() })), async (c) => {
  if (c.req.valid('json')['total of tasks.done'] !== (await c.env.tasks.sum('done'))) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({});
});
// The same names with nothing wrong behind them.
app.post('/right', input(z.object({ now: z.int(), 'count of tasks': z.int32() })), async (c) => {
  const body = c.req.valid('json');
  if (body.now > Date.now() && body['count of tasks'] !== (await c.env.tasks.count())) await c.env.tasks.insert({ total: 1, done: 1 });
  return c.json({});
});
