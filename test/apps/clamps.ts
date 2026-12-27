import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// Safe routes that clamp some fields, as a PATCH handler does. Nothing on the right of `||` can act.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

const amount = z.int32().min(0).max(10);

for (const count of [4, 5, 6]) {
  app.post(`/clamp-${count}`, input(z.object({ id: z.int32().min(1), a: amount, b: amount, c: amount, d: amount, e: amount, f: amount })), async (c) => {
    const body = c.req.valid('json');
    const task = await c.env.tasks.get(body.id);
    if (!task) return c.json({}, 404);
    let score = 0;
    for (const x of [body.a, body.b, body.c, body.d, body.e, body.f].slice(0, count)) {
      if (x < 2 || x > 8) score += 1;
    }
    await c.env.tasks.update(body.id, { done: score > 100 ? task.total + 1 : task.total });
    return c.json({}, 200);
  });
}
