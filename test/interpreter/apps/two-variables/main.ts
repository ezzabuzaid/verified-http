import { database, defineApp, integer, table } from '../../../../src/index.ts';

// `/writes` is refused at its first write, so nobody sees that it writes `second` too. `/bug/reads` breaks the invariant at the fourth request.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'done within total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

let first = 0;
let second = 0;

app.post('/writes', (c) => {
  first += 1;
  second += 1;
  return c.json({ first });
});

app.post('/bug/reads', async (c) => {
  if (second > 3) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({});
});

app.post('/right', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 1 });
  return c.json({}, 201);
});
