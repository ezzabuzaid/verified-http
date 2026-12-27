import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validator } from 'hono/validator';
import type * as z from 'zod';
import type { DatabaseSchema, Tables, TablesOf } from '../schema/database-schema.ts';
import { impersonate } from '../symbolic/symbolic.ts';
import { checkSessionOf } from './check-session.ts';

/** A Hono app whose handlers reach their data only through the tables of the schema. */
export function defineApp<T extends Tables>(_schema: DatabaseSchema<T>): Hono<{ Bindings: TablesOf<T> }> {
  const app = new Hono<{ Bindings: TablesOf<T> }>();
  app.onError((error, c) => {
    // First the record: Hono itself throws an HTTPException too, and then the app did not mean it.
    checkSessionOf(c.env)?.failed(error);
    if (error instanceof HTTPException) return error.getResponse();
    return c.json({ error: 'the request failed and its writes were undone' }, 500);
  });
  return app;
}

/**
 * Validates the JSON body of a request against a zod schema.
 * In a check run it gives symbolic values that stand for every body that the schema allows.
 */
export function input<Schema extends z.ZodType>(schema: Schema) {
  return validator('json', (value, c): z.output<Schema> | Response => {
    const session = checkSessionOf(c.env);
    if (session) return impersonate<z.output<Schema>>(session.input(schema));
    const parsed = schema.safeParse(value);
    return parsed.success ? parsed.data : c.json({ error: 'the body does not match the schema' }, 400);
  });
}
