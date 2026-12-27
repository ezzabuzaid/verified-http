import * as z from 'zod';
import { database, defineApp, input, integer, table, text } from '../../src/index.ts';

// All the invariants mean the same. The checker can read only the first one.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }), status: text() }),
});

export const invariants = schema.invariants({
  plain: (db) => db.tasks.every((task) => task.done <= task.total),
  'with Math.abs': (db) => db.tasks.every((task) => Math.abs(task.done) <= task.total),
  'with a catch': (db) =>
    db.tasks.every((task) => {
      try {
        return `${task.done}` === '0' || task.done <= task.total;
      } catch {
        return true;
      }
    }),
  // A real text has a length, and the text of the checker has none.
  'with the length of a text': (db) => db.tasks.every((task) => task.status.length.toFixed() !== '' && task.done <= task.total),
});

export const app = defineApp(schema);

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 0, status: 'open' });
  return c.json({}, 201);
});

app.post('/bug', input(z.object({ id: z.int32().min(1) })), async (c) => {
  const { id } = c.req.valid('json');
  const task = await c.env.tasks.get(id);
  if (!task) return c.json({}, 404);
  await c.env.tasks.update(id, { done: task.total + 1 });
  return c.json({}, 200);
});
