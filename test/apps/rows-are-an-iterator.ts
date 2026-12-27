import type { Hono } from 'hono';
import { database, defineApp, integer, table } from '../../src/index.ts';

// `where()` gives an iterator of JavaScript. Each `/bug/` route looks at what it got and then writes a wrong row, so a real request breaks it.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

type Tables = (typeof app extends Hono<infer E> ? E : never)['Bindings'];
type Rows = Awaited<ReturnType<Tables['tasks']['where']>>;

const wrong = { total: 0, done: 1 };

/** A route that writes the wrong row when the rows look as the work says. */
const looks = (path: string, look: (rows: Rows) => boolean) =>
  app.post(path, async (c) => {
    const rows = await c.env.tasks.where(() => true);
    if (look(rows)) await c.env.tasks.insert(wrong);
    return c.json({}, 200);
  });

/** A route that calls a function of the rows. */
const calls = (path: string, call: (rows: Rows) => unknown) =>
  app.post(path, async (c) => {
    call(await c.env.tasks.where(() => true));
    await c.env.tasks.insert(wrong);
    return c.json({}, 200);
  });

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 1 });
  return c.json({}, 200);
});

looks('/bug/instanceof', (rows) => rows instanceof Iterator);
looks('/bug/in', (rows) => 'next' in rows);
looks('/bug/typeof-next', (rows) => typeof rows.next === 'function');
looks('/bug/method', (rows) => rows.map !== undefined);
looks('/bug/own-method', (rows) => rows.some === Iterator.prototype.some);
looks('/bug/constructor', (rows) => rows.constructor === Iterator);
looks('/bug/tag', (rows) => rows[Symbol.toStringTag] === 'Array Iterator');
looks('/bug/text', (rows) => `${rows}` === '[object Array Iterator]');
looks('/bug/no-return', (rows) => rows.return === undefined);
// Names that the checker has for itself, and a list has. An iterator has none of them.
for (const name of ['table', 'closed', 'narrow', 'rows', 'update', 'decide', 'conditions', 'length']) looks(`/bug/no-${name}`, (rows) => !(name in rows));
looks('/bug/no-own-names', (rows) => !('table' in { ...rows }));

for (const name of ['next', 'map', 'filter', 'take', 'drop', 'flatMap', 'reduce', 'toArray', 'forEach', 'some', 'every', 'find', Symbol.iterator, Symbol.dispose] as const) {
  looks(`/bug/has-${String(name)}`, (rows) => name in rows && typeof rows[name] === 'function');
}

calls('/call/next', (rows) => rows.next());
calls('/call/map', (rows) => rows.map((row) => row.done));
calls('/call/filter', (rows) => rows.filter((row) => row.done > 0));
calls('/call/take', (rows) => rows.take(1));
calls('/call/drop', (rows) => rows.drop(1));
calls('/call/flatMap', (rows) => rows.flatMap((row) => [row.done]));
calls('/call/reduce', (rows) => rows.reduce((sum, row) => sum + row.done, 0));
calls('/call/toArray', (rows) => rows.toArray());
calls('/call/forEach', (rows) => rows.forEach((row) => row.done));
calls('/call/some', (rows) => rows.some((row) => row.done > 0));
calls('/call/every', (rows) => rows.every((row) => row.done > 0));
calls('/call/find', (rows) => rows.find((row) => row.done > 0));
calls('/call/Symbol(Symbol.iterator)', (rows) => rows[Symbol.iterator]());
calls('/call/Symbol(Symbol.dispose)', (rows) => rows[Symbol.dispose]());
// JavaScript reads the rows here, and no call says so.
calls('/call/spread', (rows) => [...rows]);
calls('/call/pattern', (rows) => {
  const [first] = rows;
  return first;
});
calls('/call/yield', (rows) => {
  const each = function* () {
    yield* rows;
  };
  for (const row of each()) return row;
  return undefined;
});

// A real loop calls the `next` of the app, and it gives no row. So the loop repairs nothing.
app.post('/bug/own-next', async (c) => {
  await c.env.tasks.insert(wrong);
  const rows = await c.env.tasks.where(() => true);
  rows.next = () => ({ done: true, value: undefined });
  for (const task of rows) await c.env.tasks.update(task.id, { done: 0 });
  return c.json({}, 200);
});
