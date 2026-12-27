import { database, defineApp, integer, table } from '../../src/index.ts';

// The invariant keeps a note of what it saw. The checker looks at one row that stands for all rows, so it cannot say when the note is made.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

let seen = false;

export const invariants = schema.invariants({
  'with a note': (db) => db.tasks.every((task) => task.done <= task.total || (seen = true)) && !seen,
});

export const app = defineApp(schema);

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 0 });
  return c.json({}, 201);
});
