import { database, defineApp, integer, table } from '../../src/index.ts';

// A worker that starts with the module does the jobs of the routes. The job of `/ask` fails, and nothing handles that.
export const schema = database({ tasks: table({ total: integer({ min: 0, max: 1_000 }) }) });

export const invariants = schema.invariants({
  'a total is at most 500': (db) => db.tasks.every((task) => task.total <= 500),
});

export const app = defineApp(schema);

const jobs: (() => void)[] = [];
let wake = Promise.withResolvers<void>();
const work = async (): Promise<void> => {
  await wake.promise;
  wake = Promise.withResolvers<void>();
  jobs.splice(0).forEach((job) => job());
  return work();
};
void work();

app.post('/ask', (c) => {
  jobs.push(() => {
    throw new Error('the job failed');
  });
  wake.resolve();
  return c.json({}, 200);
});

app.post('/quiet', (c) => c.json({}, 200));
