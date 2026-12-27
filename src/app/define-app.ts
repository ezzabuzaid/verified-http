import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validator } from 'hono/validator';
import type * as z from 'zod';
import { honoApps } from '../check/hono-apps.ts';
import { requestGuard } from '../check/request-guard.ts';
import { workingFunctions } from '../check/working-functions.ts';
import type { DatabaseSchema, Tables, TablesOf } from '../schema/database-schema.ts';
import { impersonate } from '../symbolic/symbolic.ts';
import { checkSessionOf } from './check-session.ts';

/** A Hono app whose handlers reach their data only through the tables of the schema. */
export function defineApp<T extends Tables>(_schema: DatabaseSchema<T>): Hono<{ Bindings: TablesOf<T> }> {
  const app = new Hono<{ Bindings: TablesOf<T> }>();
  honoApps.define(app);
  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();
    return c.json({ error: 'the request failed and its writes were undone' }, 500);
  });
  return app;
}

/**
 * Validates the JSON body of a request against a zod schema.
 * In a check run of a request with a body it gives symbolic values that stand for every body that the schema allows.
 */
export function input<Schema extends z.ZodType>(schema: Schema) {
  const validate = validator('json', (value, c): z.output<Schema> | Response => {
    // A request without a body, such as a GET, gives the schema the same empty value in a check run as in a real one.
    const session = c.req.raw.body ? checkSessionOf(c.env) : undefined;
    if (session) return declared(impersonate<z.output<Schema>>(session.input(schema)));
    // The schema can call functions of the app, such as a refinement. They may see the value, because the schema declares it.
    const parsed = requestGuard.call(() => schema.safeParse(value));
    return parsed.success ? declared(parsed.data) : c.json({ error: 'the body does not match the schema' }, 400);
  });
  // A middleware of the app can call this one, and it reads the body then too.
  const inOwnCall: typeof validate = (c, next) => requestGuard.call(() => validate(c, next));
  workingFunctions.handOut(inOwnCall);
  return inOwnCall;
}

/** Lets the handler read this value with `c.req.valid()` in a check run. */
function declared<Value>(value: Value): Value {
  requestGuard.declare(value);
  return value;
}
