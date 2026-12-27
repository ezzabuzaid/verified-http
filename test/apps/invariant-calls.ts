import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// JavaScript makes `true` of every object, so `Boolean(…)` of an unknown condition would always hold.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

const isWithin = (task: { readonly done: number; readonly total: number }): boolean => task.done <= task.total;

export const invariants = schema.invariants({
  'calls Boolean': (db) => db.tasks.every((task) => Boolean(task.done <= task.total)),
  'calls a function of the app': (db) => db.tasks.every((task) => isWithin(task)),
  'calls a listed function on plain values': (db) => db.tasks.every((task) => task.done <= Math.max(5, 1_000)),
  'adds to a list': (db) => {
    const seen: number[] = [];
    return db.tasks.every((task) => {
      seen.push(1);
      return task.done <= task.total;
    });
  },
});

export const app = defineApp(schema);

app.post('/bug', input(z.object({ total: z.int32().min(0).max(10) })), async (c) => {
  await c.env.tasks.insert({ total: c.req.valid('json').total, done: 5 });
  return c.json({}, 201);
});
