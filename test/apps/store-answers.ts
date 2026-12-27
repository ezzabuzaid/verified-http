import type { Hono } from 'hono';
import { database, defineApp, integer, table } from '../../src/index.ts';

// What a real store answers to one row of a loop, and to a filter that throws.
// A real request breaks the invariant on each route under `/bug/`, and on no route under `/right/`.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

type Tables = (typeof app extends Hono<infer E> ? E : never)['Bindings'];

const route = (path: string, work: (tasks: Tables['tasks']) => Promise<unknown>) =>
  app.post(path, async (c) => {
    await work(c.env.tasks);
    return c.json({}, 200);
  });
const wrong = { total: 0, done: 1 };

route('/tasks', (tasks) => tasks.insert({ total: 1, done: 1 }));

// The store refuses 5,000 at the update, so the `catch` runs.
route('/bug/caught-update', async (tasks) => {
  for (const task of await tasks.where(() => true)) {
    try {
      await tasks.update(task.id, { done: 5_000 });
    } catch {
      await tasks.update(task.id, wrong);
    }
  }
});
route('/right/caught-update', async (tasks) => {
  for (const task of await tasks.where(() => true)) {
    try {
      await tasks.update(task.id, { total: task.total + 1 });
    } catch {
      await tasks.update(task.id, { done: 0 });
    }
  }
});
// Nobody catches the error, so the request fails and the host undoes it.
route('/right/refused-update', async (tasks) => {
  for (const task of await tasks.where(() => true)) {
    await tasks.update(task.id, { total: 0 });
    await tasks.update(task.id, { done: 5_000 });
  }
});

// The first update stays, the second is refused, and the app catches that outside the loop.
route('/bug/caught-around-the-loop', async (tasks) => {
  try {
    for (const task of await tasks.where(() => true)) {
      await tasks.update(task.id, { total: 0 });
      await tasks.update(task.id, { done: 5_000 });
    }
  } catch {}
});
route('/bug/break-after-a-refused-update', async (tasks) => {
  for (const task of await tasks.where(() => true)) {
    await tasks.update(task.id, { total: 0 });
    try {
      await tasks.update(task.id, { done: 5_000 });
    } catch {
      break;
    }
  }
});
// The app reads what the loop left behind, and that decides whether the request fails.
route('/bug/read-after-a-refused-update', async (tasks) => {
  const before = await tasks.get(1);
  if (!before || before.total === 0) return;
  try {
    for (const task of await tasks.where(() => true)) {
      await tasks.update(task.id, { total: 0 });
      await tasks.update(task.id, { done: 5_000 });
    }
  } catch (error) {
    const after = await tasks.get(1);
    if (!after || after.total > 0) throw error;
  }
});

// The row is gone when the loop reaches it, so `update()` says false.
route('/bug/deleted-before-the-loop', async (tasks) => {
  const rows = await tasks.where(() => true);
  await tasks.delete(1);
  let isMissed = false;
  for (const task of rows) if (!(await tasks.update(task.id, { done: 0 }))) isMissed = true;
  if (isMissed) await tasks.insert(wrong);
});
route('/right/deleted-before-the-loop', async (tasks) => {
  const rows = await tasks.where(() => true);
  await tasks.delete(1);
  for (const task of rows) await tasks.update(task.id, { done: 0 });
});
// Without a delete the answer is always true, so the `throw` never runs.
route('/right/answer-of-an-update', async (tasks) => {
  for (const task of await tasks.where(() => true)) if (!(await tasks.update(task.id, { done: 0 }))) throw new Error('the row is gone');
});

// On an empty table nothing runs the filter, so nothing throws, and the wrong row is written.
const fail = (): never => {
  throw new Error('no tasks today');
};
route('/bug/some-filter-throws', async (tasks) => {
  await tasks.some(() => fail());
  await tasks.insert(wrong);
});
route('/bug/where-filter-throws', async (tasks) => {
  await tasks.where(() => fail());
  await tasks.insert(wrong);
});

// The target of the loop is older than the loop. Without rows it stays undefined.
route('/bug/older-target', async (tasks) => {
  let last: unknown;
  for (last of await tasks.where(() => true));
  if (last === undefined) await tasks.insert(wrong);
});
route('/bug/var-target', async (tasks) => {
  for (var last of await tasks.where(() => true));
  if (last! === undefined) await tasks.insert(wrong);
});

// The second loop reads the same rows, and by then one of them is gone. What the store said in the first loop does not hold any more.
route('/bug/deleted-between-two-loops', async (tasks) => {
  const rows = await tasks.where(() => true);
  for (const task of rows) await tasks.update(task.id, { done: task.done });
  await tasks.delete(1);
  let isMissed = false;
  for (const task of rows) if (!(await tasks.update(task.id, { done: 0 }))) isMissed = true;
  if (isMissed) await tasks.insert(wrong);
});
