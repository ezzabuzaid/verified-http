import { writeFileSync } from 'node:fs';
import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../../src/index.ts';

// Its routes write the file and call the server that a request names. Each one breaks the invariant when it comes to its last line.
export const schema = database({ tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }) });

export const invariants = schema.invariants({
  'done within total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

app.post('/write', input(z.object({ path: z.string() })), async (c) => {
  writeFileSync(c.req.valid('json').path, 'written');
  await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/call', input(z.object({ url: z.string() })), async (c) => {
  await fetch(c.req.valid('json').url);
  await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/inside', async (c) => {
  await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});
