import type { Hono } from 'hono';
import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// A route under `/bug/` can write a `done` that is larger than `total`. A route under `/right/` cannot.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

type Tasks = (typeof app extends Hono<infer E> ? E : never)['Bindings']['tasks'];
interface Request {
  readonly amount: number;
  readonly name: string;
}

const Body = z.object({ amount: z.int32().min(0).max(10), name: z.string() });
const route = (path: string, work: (request: Request, tasks: Tasks) => Promise<unknown>) =>
  app.post(path, input(Body), async (c) => {
    await work(c.req.valid('json'), c.env.tasks);
    return c.json({}, 200);
  });
const wrong = { total: 0, done: 1 };

// The value goes through the promise unchanged.
route('/right/all', async ({ amount }, tasks) => {
  const [size, count] = await Promise.all([amount, tasks.count()]);
  if (size > 10 || count < 0) await tasks.insert(wrong);
});
route('/bug/all', async ({ amount }, tasks) => {
  const [size] = await Promise.all([Promise.resolve(amount), tasks.count()]);
  if (size > 5) await tasks.insert(wrong);
});
route('/bug/work-in-all', async (_request, tasks) => {
  await Promise.all([tasks.insert({ total: 1, done: 1 }), (async () => tasks.insert(wrong))()]);
});
route('/right/then', async ({ amount }, tasks) => {
  await Promise.resolve(amount).then((size) => (size > 10 ? tasks.insert(wrong) : undefined));
});
route('/bug/then', async ({ amount }, tasks) => {
  await Promise.resolve(amount).then((size) => (size > 5 ? tasks.insert(wrong) : undefined));
});
route('/bug/finally', async ({ amount }, tasks) => {
  const size = await Promise.resolve(amount).finally(() => undefined);
  if (size > 5) await tasks.insert(wrong);
});
route('/bug/executor', async ({ amount }, tasks) => {
  const size = await new Promise<number>((resolve) => resolve(amount));
  if (size > 5) await tasks.insert(wrong);
});
route('/bug/with-resolvers', async ({ amount }, tasks) => {
  const { promise, resolve } = Promise.withResolvers<number>();
  void Promise.resolve(amount).then(resolve);
  if ((await promise) > 5) await tasks.insert(wrong);
});
route('/bug/all-settled', async ({ amount }, tasks) => {
  const [result] = await Promise.allSettled([Promise.resolve(amount)]);
  if (result.status === 'fulfilled' && result.value > 5) await tasks.insert(wrong);
});

// The app means these failures.
route('/right/rejects', async (_request, tasks) => {
  await tasks.insert(wrong);
  await Promise.reject(new Error('undo'));
});
route('/right/rejects-by-hand', async (_request, tasks) => {
  await tasks.insert(wrong);
  const { promise, reject } = Promise.withResolvers<void>();
  reject(new Error('undo'));
  await promise;
});
route('/bug/handles-its-own-error', async (_request, tasks) => {
  await tasks.insert(wrong);
  await new Promise((_resolve, reject) => reject(new Error('the printer is off'))).catch(() => undefined);
});

// A real text has a length, so only the checker has an error here, and the promise drops it. The wrong write behind the error is real.
const hidden = async (name: string, tasks: Tasks) => {
  name.length.toFixed();
  await tasks.insert(wrong);
};
const fails = async () => {
  throw new Error('the printer is off');
};
route('/bug/second-failure-of-all', async ({ name }, tasks) => {
  await Promise.all([fails(), hidden(name, tasks)]).catch(() => undefined);
});
route('/bug/failure-after-the-result', async ({ name }, tasks) => {
  let isDone = false;
  await new Promise<void>((resolve) => {
    resolve();
    name.length.toFixed();
    isDone = true;
  });
  if (isDone) await tasks.insert(wrong);
});

// The checker does not follow these.
route('/bug/race', async (_request, tasks) => {
  const winner = await Promise.race([tasks.count().then(() => 'count'), tasks.some((row) => row.done > 0).then(() => 'some')]);
  if (winner === 'some') await tasks.insert(wrong);
});
route('/bug/native-callback', async ({ amount }, tasks) => {
  if (!(await Promise.resolve(amount > 5).then(Boolean))) await tasks.insert(wrong);
});
route('/bug/then-in-a-filter', async (_request, tasks) => {
  let isSeen = false;
  await tasks.some((row) => {
    void Promise.resolve().then(() => (isSeen = true));
    return row.done > 0;
  });
  if (!isSeen) await tasks.insert(wrong);
});
class Slow extends Promise<number> {}
route('/bug/class-of-the-app', async ({ amount }, tasks) => {
  if ((await new Slow((resolve) => resolve(amount))) > 5) await tasks.insert(wrong);
});
