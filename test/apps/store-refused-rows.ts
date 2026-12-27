import type { Hono } from 'hono';
import { database, defineApp, integer, table } from '../../src/index.ts';

// The store refuses the write of a row in a loop, and the rows do not all go on in the same way: some end the loop, and the others stay in it.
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
route('/tasks/middle', (tasks) => tasks.insert({ total: 5, done: 5 }));
route('/tasks/large', (tasks) => tasks.insert({ total: 9, done: 9 }));

// A table without a row over 3 fails no request, so it keeps what the other rows write.
route('/bug/rethrow-for-some', async (tasks) => {
  for (const task of await tasks.where(() => true)) {
    try {
      await tasks.update(task.id, { done: 5_000 });
    } catch (error) {
      if (task.done > 3) throw error;
      await tasks.update(task.id, wrong);
    }
  }
});
route('/right/rethrow-for-some', async (tasks) => {
  for (const task of await tasks.where(() => true)) {
    try {
      await tasks.update(task.id, { done: 5_000 });
    } catch (error) {
      if (task.done > 3) throw error;
      await tasks.update(task.id, { done: 0 });
    }
  }
});
route('/bug/rethrow-for-some-partial', async (tasks) => {
  for (const task of await tasks.where(() => true)) {
    await tasks.update(task.id, { total: 0 });
    try {
      await tasks.update(task.id, { done: 5_000 });
    } catch (error) {
      if (task.done > 3) throw error;
    }
  }
});
app.post('/bug/return-for-others', async (c) => {
  const { tasks } = c.env;
  for (const task of await tasks.where(() => true)) {
    await tasks.update(task.id, { total: 0 });
    try {
      await tasks.update(task.id, { done: 5_000 });
    } catch {
      if (task.done > 3) return c.json({}, 500);
      return c.json({}, 200);
    }
  }
  return c.json({}, 200);
});
route('/bug/throw-after-caught', async (tasks) => {
  for (const task of await tasks.where(() => true)) {
    let isRefused = false;
    try {
      await tasks.update(task.id, { done: 5_000 });
    } catch {
      isRefused = true;
    }
    if (isRefused) {
      if (task.done > 3) throw new Error('too much');
      await tasks.update(task.id, wrong);
    }
  }
});
route('/bug/flag-on-the-other-side', async (tasks) => {
  let isMissed = false;
  for (const task of await tasks.where(() => true)) {
    try {
      await tasks.update(task.id, { done: 5_000 });
    } catch (error) {
      if (task.done > 3) throw error;
      isMissed = true;
    }
  }
  if (isMissed) await tasks.insert(wrong);
});
// The side that stays in the loop comes first.
route('/bug/swallow-first', async (tasks) => {
  for (const task of await tasks.where(() => true)) {
    try {
      await tasks.update(task.id, { done: 5_000 });
    } catch (error) {
      if (task.done <= 3) await tasks.update(task.id, wrong);
      else throw error;
    }
  }
});
route('/right/swallow-first', async (tasks) => {
  for (const task of await tasks.where(() => true)) {
    try {
      await tasks.update(task.id, { done: 5_000 });
    } catch (error) {
      if (task.done <= 3) await tasks.update(task.id, { done: 0 });
      else throw error;
    }
  }
});

// Two questions after the refusal: only the rows between 3 and 6 stay in the loop.
route('/bug/rethrow-at-both-ends', async (tasks) => {
  for (const task of await tasks.where(() => true)) {
    try {
      await tasks.update(task.id, { done: 5_000 });
    } catch (error) {
      if (task.done > 6) throw error;
      if (task.done < 3) throw error;
      await tasks.update(task.id, wrong);
    }
  }
});
route('/right/rethrow-at-both-ends', async (tasks) => {
  for (const task of await tasks.where(() => true)) {
    try {
      await tasks.update(task.id, { done: 5_000 });
    } catch (error) {
      if (task.done > 6) throw error;
      if (task.done < 3) throw error;
      await tasks.update(task.id, { done: 0 });
    }
  }
});
// The question comes before the refusal.
route('/bug/decided-before-the-refusal', async (tasks) => {
  for (const task of await tasks.where(() => true)) {
    const size = task.done > 3 ? 'large' : 'small';
    try {
      await tasks.update(task.id, { done: 5_000 });
    } catch (error) {
      if (size === 'large') throw error;
      await tasks.update(task.id, wrong);
    }
  }
});
route('/right/decided-before-the-refusal', async (tasks) => {
  for (const task of await tasks.where(() => true)) {
    const size = task.done > 3 ? 'large' : 'small';
    try {
      await tasks.update(task.id, { done: 5_000 });
    } catch (error) {
      if (size === 'large') throw error;
      await tasks.update(task.id, { done: 0 });
    }
  }
});
// The store refuses a second write, but only for some of the rows that caught the first refusal.
route('/bug/refused-again-for-some', async (tasks) => {
  for (const task of await tasks.where(() => true)) {
    await tasks.update(task.id, { total: 0 });
    try {
      await tasks.update(task.id, { done: 5_000 });
    } catch {
      await tasks.update(task.id, { done: task.done + 995 });
    }
  }
});
route('/right/refused-again-for-some', async (tasks) => {
  for (const task of await tasks.where(() => true)) {
    try {
      await tasks.update(task.id, { done: 5_000 });
    } catch {
      await tasks.update(task.id, { total: task.total + 995 });
    }
  }
});
// A row over 3 fails the request, but a small row before it ends the loop with an answer that keeps the writes.
app.post('/bug/small-row-ends-the-loop', async (c) => {
  const { tasks } = c.env;
  for (const task of await tasks.where(() => true)) {
    if (task.done > 3) await tasks.update(task.id, { done: 5_000 });
    else {
      await tasks.update(task.id, wrong);
      return c.json({}, 200);
    }
  }
  return c.json({}, 200);
});

// A real request finds this bug, and the check does not follow the insert.
const sweep = async (tasks: Tables['tasks']): Promise<void> => {
  for (const task of await tasks.where(() => true)) {
    await tasks.update(task.id, { total: 0 });
    await tasks.update(task.id, { done: 5_000 });
  }
};
route('/bug/swallow-then-insert', async (tasks) => {
  try {
    await sweep(tasks);
  } catch {}
  await tasks.insert(wrong);
});

// These routes are right, and the check cannot follow them yet.
app.post('/right/try-around-accepted', async (c) => {
  const { tasks } = c.env;
  try {
    for (const task of await tasks.where(() => true)) await tasks.update(task.id, { done: task.total });
  } catch {
    return c.json({}, 400);
  }
  return c.json({}, 200);
});
route('/right/insert-then-throw', async (tasks) => {
  const rows = await tasks.where(() => true);
  await tasks.insert({ total: 1, done: 1 });
  for (const task of rows) if (!(await tasks.update(task.id, { done: 0 }))) throw new Error('gone');
});
route('/right/throw-when-gone', async (tasks) => {
  const rows = await tasks.where(() => true);
  await tasks.delete(1);
  for (const task of rows) if (!(await tasks.update(task.id, { done: 0 }))) throw new Error('gone');
});
app.post('/right/clock-after-the-loop', async (c) => {
  const { tasks } = c.env;
  try {
    for (const task of await tasks.where(() => true)) await tasks.update(task.id, { total: task.total + 1 });
  } catch {
    if (Date.now() > 5) return c.json({}, 500);
    return c.json({}, 503);
  }
  return c.json({}, 200);
});
route('/right/swallow-one-write', async (tasks) => {
  try {
    for (const task of await tasks.where(() => true)) await tasks.update(task.id, { total: task.total + 1 });
  } catch {}
});
route('/right/filter-throws-500', (tasks) =>
  tasks.some(() => {
    throw new Error('no');
  }),
);
