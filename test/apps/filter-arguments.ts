import { database, defineApp, integer, table } from '../../src/index.ts';

// A filter gets the row alone, as its type says. A store that also gives the place of the row and the list, as `some` and `filter` of a list do, breaks each `/right/` route.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

const wrong = { total: 0, done: 1 };

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 1 });
  return c.json({}, 200);
});
app.post('/right/default-place', async (c) => {
  if (await c.env.tasks.some((_row, place = 5) => place !== 5)) await c.env.tasks.insert(wrong);
  return c.json({}, 200);
});
app.post('/right/arguments', async (c) => {
  const isGivenMore = await c.env.tasks.some(function (_row) {
    return arguments.length > 1;
  });
  if (isGivenMore) await c.env.tasks.insert(wrong);
  return c.json({}, 200);
});
app.post('/right/rest-where', async (c) => {
  for (const task of await c.env.tasks.where((...all) => all.length > 1)) await c.env.tasks.update(task.id, wrong);
  return c.json({}, 200);
});
