import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

export const schema = database({
  counters: table({ steps: integer({ min: 0 }) }),
});

export const invariants = schema.invariants({
  'a counter never passes 100': (db) => db.counters.every((counter) => counter.steps <= 100),
});

export const app = defineApp(schema);

const Steps = z.object({ steps: z.int32().min(0).max(100) });

app.post('/counters', input(Steps), async (c) => {
  const { steps } = c.req.valid('json');
  const counter = await c.env.counters.insert({ steps });
  return c.json({ id: counter.id }, 201);
});

// Both recursions end for every real request. On a symbolic value the first path takes "left > 0" at each call, so they never end there.
function walk(left: number): number {
  return left > 0 ? walk(left - 1) : 0;
}

function ping(left: number): number {
  return left > 0 ? pong(left - 1) : 0;
}

function pong(left: number): number {
  return left > 0 ? ping(left - 1) : 0;
}

app.post('/counters/walk', input(Steps), async (c) => {
  const { steps } = c.req.valid('json');
  await c.env.counters.insert({ steps: walk(steps) });
  return c.json({}, 201);
});

app.post('/counters/ping-pong', input(Steps), async (c) => {
  const { steps } = c.req.valid('json');
  await c.env.counters.insert({ steps: ping(steps) });
  return c.json({}, 201);
});
