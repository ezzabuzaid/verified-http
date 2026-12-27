import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import * as z from 'zod';
import { database, defineApp, input, integer, table, text } from '../../src/index.ts';

// Each route writes a `done` that is larger than `total`, and then its own code catches an error.
// The checker cannot tell whether a real request has an error that nobody meant. Without the error the request keeps the wrong write.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }), status: text() }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

const Id = z.object({ id: z.int32().min(1) });

type Env = typeof app extends Hono<infer E> ? E : never;
type Task = { readonly id: number; readonly total: number; readonly done: number; readonly status: string };
type End = (task: Task, c: Context<Env>) => Response | undefined | Promise<Response | undefined>;

const route = (path: string, end: End) =>
  app.post(path, input(Id), async (c) => {
    const { id } = c.req.valid('json');
    const task = await c.env.tasks.get(id);
    if (!task) return c.json({}, 404);
    await c.env.tasks.update(id, { done: task.total + 1 });
    return (await end(task, c)) ?? c.json({}, 200);
  });

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 0, status: 'open' });
  return c.json({}, 201);
});

/** Only the check fails here, and nobody means that. A real text has a length, so a real request has no error and keeps the wrong write. */
const usesWhatTheCheckerLacks = ({ status }: Pick<Task, 'status'>) => status.length.toFixed();

// The app catches an error that nobody meant.
route('/answers-500', (task, c) => {
  try {
    usesWhatTheCheckerLacks(task);
  } catch {
    return c.json({}, 500);
  }
  return undefined;
});
route('/throws-its-own', (task) => {
  try {
    usesWhatTheCheckerLacks(task);
  } catch (error) {
    throw new HTTPException(500, { cause: error });
  }
  return undefined;
});
route('/reads-only-the-message', (task, c) => {
  try {
    usesWhatTheCheckerLacks(task);
  } catch ({ message = 'no message' }: any) {
    return c.json({ message }, 500);
  }
  return undefined;
});
route('/finally-answers-500', (task, c) => {
  let isDone = false;
  try {
    usesWhatTheCheckerLacks(task);
    isDone = true;
  } finally {
    if (!isDone) return c.json({}, 500);
  }
  return undefined;
});
route('/finally-hides-the-error-of-a-catch', (task, c) => {
  let isDone = false;
  try {
    throw new Error('the printer is off');
  } catch {
    usesWhatTheCheckerLacks(task);
    isDone = true;
  } finally {
    if (!isDone) return c.json({}, 500);
  }
  return undefined;
});
route('/catches-in-a-callback', (task, c) => {
  const [answer] = [task].map(() => {
    try {
      usesWhatTheCheckerLacks(task);
      return undefined;
    } catch {
      return c.json({}, 500);
    }
  });
  return answer;
});
route('/catches-an-error-inside-the-store', async (task, c) => {
  try {
    await c.env.tasks.update(task.id, { nope: 1 } as object);
  } catch {
    return c.json({}, 500);
  }
  return undefined;
});

// The worker starts with the module, so its code belongs to the run of no handler.
let jobs: readonly { readonly task: Task; readonly end: (isDone: boolean) => void }[] = [];
let wake = Promise.withResolvers<void>();
const step = async (): Promise<void> => {
  await wake.promise;
  wake = Promise.withResolvers<void>();
  const taken = jobs;
  jobs = [];
  for (const { task, end } of taken) {
    try {
      usesWhatTheCheckerLacks(task);
      end(true);
    } catch {
      end(false);
    }
  }
  return step();
};
void step();
route('/catches-in-a-worker', async (task, c) => {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  jobs = [...jobs, { task, end: resolve }];
  wake.resolve();
  return (await promise) ? undefined : c.json({}, 500);
});

// Nobody meant these errors either, and no `catch` clause stands where they end.
route('/handles-a-rejection', async (task, c) => {
  const isDone = await (async () => task.status.length.toFixed())().then(
    () => true,
    () => false,
  );
  return isDone ? undefined : c.json({}, 500);
});
route('/calls-catch', async (task, c) => {
  const text = await (async () => task.status.length.toFixed())().catch(() => undefined);
  return text === undefined ? c.json({}, 500) : undefined;
});
route('/waits-for-all-settled', async (task, c) => {
  const [result] = await Promise.allSettled([(async () => task.status.length.toFixed())()]);
  return result?.status === 'rejected' ? c.json({}, 500) : undefined;
});

// The app catches its own error or the refusal of the store, so a real request does the same.
const printer = () => {
  throw new Error('the printer is off');
};
route('/its-own-error-answers-500', (_task, c) => {
  try {
    printer();
  } catch {
    return c.json({}, 500);
  }
  return undefined;
});
route('/its-own-error-passes-a-finally', () => {
  const pages = ['one'];
  try {
    printer();
  } finally {
    pages.pop();
  }
  return undefined;
});
route('/store-rejection-answers-500', async (_task, c) => {
  try {
    await c.env.tasks.insert({ total: -1, done: 0, status: 'open' });
  } catch {
    return c.json({}, 500);
  }
  return undefined;
});
route('/its-own-error-answers-200', (_task, c) => {
  try {
    printer();
  } catch {
    return c.json({}, 200);
  }
  return undefined;
});
