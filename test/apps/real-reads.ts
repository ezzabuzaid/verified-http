import { database, defineApp, integer, table } from '../../src/index.ts';

// The only write is behind a read of the request that is true for each real request. So a real request can only write when the read is real.
export const schema = database({ notes: table({ size: integer({ min: 0, max: 10 }) }) });

export const invariants = schema.invariants({ 'a size is at most 10': (db) => db.notes.every((note) => note.size <= 10) });

export const app = defineApp(schema);

app.post('/notes', async (c) => {
  if (c.req.path === '/notes' && c.req.raw.method === 'POST') await c.env.notes.insert({ size: 1 });
  return c.json({}, 200);
});
