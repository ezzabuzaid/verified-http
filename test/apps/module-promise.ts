import { database, defineApp, integer, table } from '../../src/index.ts';

export const schema = database({ notes: table({ size: integer({ min: 0 }) }) });

export const invariants = schema.invariants({
  'no note has a negative size': (db) => db.notes.every((note) => note.size >= 0),
});

export const app = defineApp(schema);

// It stands for work that the module starts and each handler waits for, such as the read of a configuration.
const configuration = Promise.withResolvers<void>();
export const settle = configuration.resolve;

app.post('/notes', async (c) => {
  await configuration.promise;
  await c.env.notes.insert({ size: 1 });
  return c.json({}, 201);
});
