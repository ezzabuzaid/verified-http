import { database, defineApp, integer, table } from '../../src/index.ts';

// The module catches an error of its own, holds a value of the environment that nothing reads, and starts a worker. So each route has its own verdict.
export const schema = database({ notes: table({ size: integer({ min: 0 }) }) });

export const invariants = schema.invariants({
  'no note has a negative size': (db) => db.notes.every((note) => note.size >= 0),
});

export const app = defineApp(schema);

const settings = (() => {
  try {
    return JSON.parse('{ size: 1 }') as { readonly size: number };
  } catch {
    return { size: 2 };
  }
})();
export const secret = process.env['SECRET'];

let jobs: readonly { readonly end: () => void }[] = [];
let wake = Promise.withResolvers<void>();
const step = async (): Promise<void> => {
  await wake.promise;
  wake = Promise.withResolvers<void>();
  const taken = jobs;
  jobs = [];
  for (const { end } of taken) {
    // Promise jobs only, and more of them than the check needs to go on after an answer.
    for (let turn = 0; turn < 50; turn += 1) await null;
    try {
      await fetch('http://localhost/mails');
    } catch {
      // The worker goes on.
    }
    end();
  }
  return step();
};
void step();

app.post('/notes', async (c) => {
  await c.env.notes.insert({ size: settings.size });
  return c.json({}, 201);
});

// The worker refuses each job, in the proof and in the replay. Only this route depends on it.
app.post('/notes/with-a-mail', async (c) => {
  await c.env.notes.insert({ size: settings.size });
  const { promise, resolve } = Promise.withResolvers<void>();
  jobs = [...jobs, { end: resolve }];
  wake.resolve();
  await promise;
  return c.json({}, 201);
});

// The same, and this handler does not wait. So the worker is still busy when the last request has its answer.
app.post('/notes/with-a-late-mail', async (c) => {
  jobs = [...jobs, { end: () => undefined }];
  wake.resolve();
  return c.json({}, 200);
});
