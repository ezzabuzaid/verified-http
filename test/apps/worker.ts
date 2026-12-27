import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// A queue whose worker starts with the module, so the code of the worker belongs to the run of no handler.
// Each `/bug-…` route can write a `done` that is larger than `total`, for a request where the worker leaves the job open.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

interface Job {
  readonly amount: number;
  stop: boolean;
  readonly end: () => void;
  readonly fail: (error: unknown) => void;
}

function startWorker(work: (job: Job) => void): (amount: number) => Promise<Job> {
  let jobs: readonly Job[] = [];
  let wake = Promise.withResolvers<void>();
  const step = async (): Promise<void> => {
    await wake.promise;
    wake = Promise.withResolvers<void>();
    const taken = jobs;
    jobs = [];
    taken.forEach(work);
    return step();
  };
  void step();
  return async (amount) => {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const job: Job = { amount, stop: false, end: resolve, fail: reject };
    jobs = [...jobs, job];
    wake.resolve();
    await promise;
    return job;
  };
}

/** A worker that ends each job, also one that failed. */
const quietly = (work: (job: Job) => void) =>
  startWorker((job) => {
    try {
      work(job);
    } catch {
      // The worker goes on.
    }
    job.end();
  });

/** A worker that gives its error to the one who asked. */
const openly = (work: (job: Job) => void) =>
  startWorker((job) => {
    try {
      work(job);
      job.end();
    } catch (error) {
      job.fail(error);
    }
  });

const Body = z.object({ id: z.int32().min(1), amount: z.int().min(0) });

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 0 });
  return c.json({}, 201);
});

const route = (path: string, ask: (amount: number) => Promise<Job>) =>
  app.post(path, input(Body), async (c) => {
    const { id, amount } = c.req.valid('json');
    const task = await c.env.tasks.get(id);
    if (!task) return c.json({}, 404);
    const job = await ask(amount);
    if (job.stop) return c.json({}, 409);
    await c.env.tasks.update(id, { done: task.total + 1 });
    return c.json({}, 200);
  });

route('/bug-and', quietly((job) => {
  job.amount > 5 && (job.stop = true);
}));
route('/bug-or', quietly((job) => {
  job.amount > 5 || (job.stop = true);
}));
route('/bug-if', quietly((job) => {
  if (job.amount > 5) job.stop = true;
}));
route('/bug-and-with-its-error', openly((job) => {
  job.amount > 5 && (job.stop = true);
}));
route('/bug-condition-with-its-error', openly((job) => {
  job.stop = job.amount > 5 && job.amount < 9;
}));
// The worker takes the refusal of the checker for a failure of the job.
route('/bug-caught-refusal', quietly((job) => {
  try {
    if (job.amount > 5) job.stop = false;
  } catch {
    job.stop = true;
  }
}));
// The worker asks nothing about the amount, so there is nothing to refuse.
route('/bug-without-a-question', quietly((job) => {
  job.stop = false;
}));
// For the largest amounts JavaScript rounds the sum, so the difference is not 2.
route('/bug-sum-with-its-error', openly((job) => {
  job.stop = job.amount + 2 - job.amount === 2;
}));
