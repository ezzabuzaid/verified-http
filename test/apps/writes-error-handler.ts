import { Hono } from 'hono';
import type { Context } from 'hono';
import { database, defineApp, integer, table } from '../../src/index.ts';

// The app writes the error handler into a private property of Hono, past `onError`.
export const schema = database({ tasks: table({ total: integer({ min: 0, max: 1_000 }) }) });

export const invariants = schema.invariants({
  'a total is at most 500': (db) => db.tasks.every((task) => task.total <= 500),
});

export const app = defineApp(schema);

const printers = new Hono();
Object.assign(printers, { errorHandler: (_error: unknown, c: Context) => c.json({}, 500) });
printers.post('/', (c) => c.json({}, 200));
app.route('/printers', printers);
