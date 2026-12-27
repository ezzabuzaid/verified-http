import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// JavaScript never runs a filter on an empty table. So a filter that writes leaves `seen` false there, and the route breaks the invariant.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

const Body = z.object({ total: z.int32().min(0).max(10) });

app.post('/and', input(Body), async (c) => {
  let seen = false;
  await c.env.tasks.some((row) => row.done > 0 && (seen = true));
  if (!seen) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/or', input(Body), async (c) => {
  let seen = 0;
  await c.env.tasks.some((row) => row.done > 0 || seen++ > 5);
  if (seen === 0) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/delete', input(Body), async (c) => {
  const open: { door?: boolean } = { door: true };
  await c.env.tasks.some((row) => row.done > 0 && delete open.door);
  if (open.door) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/function', input(Body), async (c) => {
  let seen = false;
  await c.env.tasks.some((row) => row.done > 0 && (() => (seen = true))());
  if (!seen) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/no-and', input(Body), async (c) => {
  let seen = false;
  await c.env.tasks.some((row) => {
    seen = true;
    return row.done > 0;
  });
  if (!seen) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/helper', input(Body), async (c) => {
  let seen = false;
  const note = (): boolean => {
    seen = true;
    return true;
  };
  await c.env.tasks.some((row) => row.done > 0 && note());
  if (!seen) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/next-line', input(Body), async (c) => {
  let seen = false;
  const note = (): boolean =>
    seen = true;
  await c.env.tasks.some((row) => note() && row.done > 0);
  if (!seen) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/pure-helper', input(Body), async (c) => {
  const isBig = (size: number): boolean => size > 5;
  await c.env.tasks.some((row) => row.done > 0 && isBig(row.done));
  return c.json({}, 200);
});
