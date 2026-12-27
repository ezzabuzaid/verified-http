import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// A request with the method GET has no body. Its handler reads and writes the store as any other handler does.
export const schema = database({
  visits: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.visits.every((visit) => visit.done <= visit.total),
});

export const app = defineApp(schema);

app.get('/visits/first', async (c) => {
  const visit = await c.env.visits.get(1);
  const many = await c.env.visits.count();
  if (!visit) return c.json({}, 404);
  return c.json({ isDone: visit.done === visit.total, isOnly: many === 1 });
});

app.get('/visits/start', async (c) => {
  await c.env.visits.insert({ total: 5, done: 0 });
  return c.json({});
});

app.get('/visits/finish-first-buggy', async (c) => {
  const visit = await c.env.visits.get(1);
  if (!visit) return c.json({}, 404);
  await c.env.visits.update(1, { done: visit.total + 1 });
  return c.json({});
});

// No GET request can pass this schema, so the write behind it never happens.
app.get('/visits/with-a-schema', input(z.object({ done: z.int().min(0) })), async (c) => {
  await c.env.visits.insert({ total: 0, done: c.req.valid('json').done });
  return c.json({});
});

app.on('HEAD', '/visits/first', (c) => c.body(null));
