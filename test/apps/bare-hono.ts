import { Hono } from 'hono';
import { database, integer, table } from '../../src/index.ts';

// The app does not come from `defineApp`.
export const schema = database({ tasks: table({ total: integer({ min: 0, max: 1_000 }) }) });

export const invariants = schema.invariants({
  'a total is at most 500': (db) => db.tasks.every((task) => task.total <= 500),
});

export const app = new Hono();

app.post('/tasks', (c) => c.json({}, 201));
