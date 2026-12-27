import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

export const schema = database({
  locks: table({ open: integer({ min: 0, max: 1 }), prize: integer({ min: 0 }) }),
});

export const invariants = schema.invariants({
  'a lock never opens': (db) => db.locks.every((lock) => lock.open === 0),
});

export const app = defineApp(schema);

// Two cubes never add up to a cube (Fermat), so no lock opens. The solver would have to search for a very long time to know that.
const Side = z.int32().min(1).max(100_000);
const Sides = z.object({ id: z.int32().min(1), a: Side, b: Side, c: Side });

app.post('/locks', input(z.object({})), async (c) => {
  const lock = await c.env.locks.insert({ open: 0, prize: 0 });
  return c.json({ id: lock.id }, 201);
});

app.post('/locks/open', input(Sides), async (c) => {
  const sides = c.req.valid('json');
  const lock = await c.env.locks.get(sides.id);
  if (!lock) return c.json({}, 404);
  if (sides.a * sides.a * sides.a + sides.b * sides.b * sides.b === sides.c * sides.c * sides.c) await c.env.locks.update(sides.id, { open: 1 });
  return c.json({}, 200);
});

// The square of a large stake passes 2^53, but only behind the same impossible condition.
app.post('/locks/prize', input(Sides.extend({ stake: z.int32().min(0) })), async (c) => {
  const { stake, ...sides } = c.req.valid('json');
  const lock = await c.env.locks.get(sides.id);
  if (!lock) return c.json({}, 404);
  if (sides.a * sides.a * sides.a + sides.b * sides.b * sides.b === sides.c * sides.c * sides.c) await c.env.locks.update(sides.id, { prize: stake * stake });
  return c.json({}, 200);
});
