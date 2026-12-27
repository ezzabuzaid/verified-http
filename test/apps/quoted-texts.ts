import * as z from 'zod';
import { database, defineApp, input, integer, table, text } from '../../src/index.ts';

// Each bug needs one exact text with quotes in it, so only a request with that text reaches it.
export const schema = database({
  notes: table({ body: text(), total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.notes.every((note) => note.done <= note.total),
});

export const app = defineApp(schema);

app.post('/notes', input(z.object({ body: z.string() })), async (c) => {
  await c.env.notes.insert({ body: c.req.valid('json').body, total: 1, done: 0 });
  return c.json({}, 201);
});

// The text is a value of the request.
app.post('/notes/quoted-buggy', input(z.object({ body: z.string() })), async (c) => {
  const { body } = c.req.valid('json');
  if (body === 'say "hi" twice') await c.env.notes.insert({ body, total: 1, done: 2 });
  return c.json({}, 200);
});

// The text is a value of a row, so the replay must send it to another route first.
app.post('/notes/finish-buggy', async (c) => {
  const note = await c.env.notes.get(1);
  if (note && note.body === '"stop"') await c.env.notes.update(1, { done: note.total + 1 });
  return c.json({}, 200);
});
