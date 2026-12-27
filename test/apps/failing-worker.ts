import { database, defineApp, integer, table } from '../../src/index.ts';

// A worker that starts with the module does the jobs of the routes. The job of `/ask` fails, and nothing handles that.
export const schema = database({ tasks: table({ total: integer({ min: 0, max: 1_000 }) }) });

export const invariants = schema.invariants({
  'a total is at most 500': (db) => db.tasks.every((task) => task.total <= 500),
});

export const app = defineApp(schema);

let jobs: readonly (() => void)[] = [];
let wake = Promise.withResolvers<void>();
const work = async (): Promise<void> => {
  await wake.promise;
  wake = Promise.withResolvers<void>();
  const taken = jobs;
  jobs = [];
  taken.forEach((job) => job());
  return work();
};
void work();

app.post('/ask', (c) => {
  const job = () => {
    throw new Error('the job failed');
  };
  jobs = [...jobs, job];
  wake.resolve();
  return c.json({}, 200);
});

app.post('/quiet', (c) => c.json({}, 200));
