import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// A route under `/bug/` can write a `done` that is larger than `total`. A route under `/right/` cannot, because no amount is above 10.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

const Body = z.object({ amount: z.int32().min(0).max(10), size: z.int32().min(0).max(10), weight: z.int32().min(0).max(10) });
const writesWrongly = (path: string, when: (amount: number) => boolean) =>
  app.post(path, input(Body), async (c) => {
    if (when(c.req.valid('json').amount)) await c.env.tasks.insert({ total: 0, done: 1 });
    return c.json({}, 200);
  });

// The callback gives a result that is not known. JavaScript takes the object of the checker for true, and then the wrong write never happens.
writesWrongly('/bug/some', (amount) => ![amount].some((each) => each > 5));
writesWrongly('/right/some', (amount) => [amount].some((each) => each > 10));
writesWrongly('/bug/every', (amount) => ![amount].every((each) => each > 5));
writesWrongly('/right/every', (amount) => ![amount].every((each) => each <= 10));
writesWrongly('/bug/filter', (amount) => [amount].filter((each) => each > 5).length === 0);
writesWrongly('/right/filter', (amount) => [amount].filter((each) => each > 10).length === 1);
writesWrongly('/bug/find', (amount) => [{ amount }].find((each) => each.amount > 5) === undefined);
writesWrongly('/right/find', (amount) => [{ amount }].find((each) => each.amount > 10) !== undefined);
writesWrongly('/bug/findIndex', (amount) => [amount].findIndex((each) => each > 5) === -1);
writesWrongly('/right/findIndex', (amount) => [amount].findIndex((each) => each > 10) === 0);
writesWrongly('/bug/findLast', (amount) => [{ amount }].findLast((each) => each.amount > 5) === undefined);
writesWrongly('/right/findLast', (amount) => [{ amount }].findLast((each) => each.amount > 10) !== undefined);
writesWrongly('/bug/findLastIndex', (amount) => [amount].findLastIndex((each) => each > 5) === -1);
writesWrongly('/right/findLastIndex', (amount) => [amount].findLastIndex((each) => each > 10) === 0);
writesWrongly('/bug/sort', (amount) => [5, amount].sort((left, right) => left - right)[0]! < 5);
writesWrongly('/right/sort', (amount) => [10, amount].sort((left, right) => left - right)[1]! > 10);
writesWrongly('/bug/toSorted', (amount) => [5, amount].toSorted((left, right) => left - right)[0]! < 5);
writesWrongly('/right/toSorted', (amount) => [10, amount].toSorted((left, right) => left - right)[1]! > 10);

// The callback gives a result that the function only passes on.
writesWrongly('/bug/map', (amount) => [amount].map((each) => each + 1)[0]! > 5);
writesWrongly('/right/map', (amount) => [amount].map((each) => each + 1)[0]! > 11);
writesWrongly('/bug/flatMap', (amount) => [amount].flatMap((each) => [1, each])[1]! > 5);
writesWrongly('/right/flatMap', (amount) => [amount].flatMap((each) => [1, each])[1]! > 10);
writesWrongly('/bug/reduce', (amount) => [amount, 1].reduce((sum, each) => sum + each, 0) > 5);
writesWrongly('/right/reduce', (amount) => [amount, 1].reduce((sum, each) => sum + each, 0) > 11);
writesWrongly('/bug/reduceRight', (amount) => [amount, 1].reduceRight((sum, each) => sum + each, 0) > 5);
writesWrongly('/right/reduceRight', (amount) => [amount, 1].reduceRight((sum, each) => sum + each, 0) > 11);
const total = (sizes: readonly number[]): number => {
  let sum = 0;
  sizes.forEach((each) => {
    sum += each;
  });
  return sum;
};
writesWrongly('/bug/forEach', (amount) => total([amount, 1]) > 5);
writesWrongly('/right/forEach', (amount) => total([amount, 1]) > 11);

// What the decisions cost for three elements. The answer is the only thing that these routes make.
app.post('/paths/some', input(Body), (c) => {
  const { amount, size, weight } = c.req.valid('json');
  return c.json({ isLarge: [amount, size, weight].some((each) => each > 5) });
});
app.post('/paths/filter', input(Body), (c) => {
  const { amount, size, weight } = c.req.valid('json');
  return c.json({ large: [amount, size, weight].filter((each) => each > 5).length });
});
app.post('/paths/sort', input(Body), (c) => {
  const { amount, size, weight } = c.req.valid('json');
  return c.json({ count: [amount, size, weight].sort((left, right) => left - right).length });
});
app.post('/paths/map', input(Body), (c) => {
  const { amount, size, weight } = c.req.valid('json');
  return c.json({ count: [amount, size, weight].map((each) => each > 5).length });
});

// The checker does not follow these.
app.post('/bug/flatMap-over-rows', async (c) => {
  const rows = (await c.env.tasks.where((row) => row.done >= 0)) as unknown as readonly unknown[];
  if ([1].flatMap(() => rows).length === 0) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});
app.post('/bug/concat-of-rows', async (c) => {
  const rows = (await c.env.tasks.where((row) => row.done >= 0)) as unknown as readonly unknown[];
  if (([] as unknown[]).concat(rows).length === 0) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});
app.post('/bug/keys-of-the-tables', async (c) => {
  if (Object.keys(c.env).length === 1) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});
const log: number[] = [];
app.post('/bug/list-of-the-module', input(Body), async (c) => {
  log.push(c.req.valid('json').amount);
  if (log.length === 2) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});
const cache: Record<string, number> = {};
app.post('/bug/object-of-the-module', input(Body), async (c) => {
  if ((cache['last'] ?? 0) > 5) await c.env.tasks.insert({ total: 0, done: 1 });
  Object.assign(cache, { last: c.req.valid('json').amount });
  return c.json({}, 200);
});
app.post('/right/object-of-the-module', (c) => {
  Object.assign(cache, { isUsed: 1 });
  return c.json({}, 200);
});
const tools = { size: 0, double: (size: number): number => size * 2 };
app.post('/right/object-with-a-function', (c) => {
  Object.assign(tools, { size: 1 });
  return c.json({}, 200);
});

// JavaScript makes a number of what the comparer gives, and the order hides in that number.
const hides = (order: () => number): number => ({ valueOf: order }) as unknown as number;
writesWrongly('/bug/sort-by-valueOf', (amount) => [5, amount].sort((left, right) => hides(() => left - right))[0]! < 5);
writesWrongly('/bug/toSorted-by-valueOf', (amount) => [5, amount].toSorted((left, right) => hides(() => left - right))[0]! < 5);
writesWrongly('/bug/sort-by-toString', (amount) => [5, amount].sort((left, right) => ({ toString: () => left - right }) as unknown as number)[0]! < 5);
writesWrongly('/bug/sort-by-toPrimitive', (amount) => [5, amount].sort((left, right) => ({ [Symbol.toPrimitive]: () => left - right }) as unknown as number)[0]! < 5);
const hidesInAFunction = (order: () => number): number => {
  const hiding: any = () => 0;
  hiding.valueOf = order;
  return hiding;
};
writesWrongly('/bug/sort-by-a-function', (amount) => [5, amount].sort((left, right) => hidesInAFunction(() => left - right))[0]! < 5);
writesWrongly('/bug/sort-by-nothing', (amount) => [amount, 5].sort(() => undefined as unknown as number)[0]! > 5);
