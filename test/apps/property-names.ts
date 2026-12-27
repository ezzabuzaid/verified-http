import type { Hono } from 'hono';
import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// Each route under `/bug/` writes a `done` that is larger than `total` for a request without `size`, or because of the order of the names of a row.
// The body of the checker always has a `size`, and its row has the names in the order of the schema.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

const small = z.int32().min(0).max(5);
const Body = z.object({ amount: small, size: small.optional() });
type Tasks = (typeof app extends Hono<infer E> ? E : never)['Bindings']['tasks'];

const route = (path: string, isWrong: (body: z.infer<typeof Body>, tasks: Tasks) => boolean | Promise<boolean>) =>
  app.post(path, input(Body), async (c) => {
    if (await isWrong(c.req.valid('json'), c.env.tasks)) await c.env.tasks.insert({ total: 0, done: 1 });
    return c.json({}, 200);
  });

route('/bug/length', (body) => Object.keys(body).length < 2);
route('/bug/includes', (body) => !Object.keys(body).includes('size'));
route('/bug/own-names', (body) => !Object.getOwnPropertyNames(body).includes('size'));
route('/bug/entries', (body) => !Object.entries(body).some(([name]) => name === 'size'));
route('/bug/values', (body) => Object.values(body).length < 2);
route('/bug/assign', (body) => Object.assign({ size: 10 }, body).size > 5);
route('/bug/spread', (body) => ({ size: 10, ...body }).size! > 5);
route('/bug/row-order', async (_body, tasks) => Object.keys(await tasks.insert({ done: 0, total: 0 }))[0] !== 'total');
route('/bug/row-order-of-a-read', async (_body, tasks) => {
  const { id } = await tasks.insert({ done: 0, total: 0 });
  const row = await tasks.get(id);
  return row !== undefined && Object.keys(row)[0] !== 'total';
});
route('/bug/row-of-a-loop', async (_body, tasks) => {
  await tasks.insert({ done: 0, total: 0 });
  for (const task of await tasks.where((each) => each.total === 0)) if (Object.keys(task)[0] !== 'total') await tasks.update(task.id, { done: 1 });
  return false;
});

// The handler made this object itself, so it knows the names.
route('/bug/own-object', ({ amount }) => Object.keys({ amount }).length === 1 && Object.assign({ size: 0 }, { size: amount }).size > 4);
route('/right/own-object', ({ amount }) => Object.keys({ amount }).length !== 1 || Object.assign({ size: 9 }, { size: amount }).size > 5);
