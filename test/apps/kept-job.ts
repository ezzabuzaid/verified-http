import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// The handler leaves a job behind, and the module works on it later, when no request is open. It catches what goes wrong there.
export const schema = database({ mails: table({ size: integer({ min: 0 }) }) });

export const invariants = schema.invariants({
  'no mail has a negative size': (db) => db.mails.every((mail) => mail.size >= 0),
});

export const app = defineApp(schema);

let sizes: readonly number[] = [];
const morning = Promise.withResolvers<void>();
/** It stands for a timer. */
export const wake = morning.resolve;

export const counts = { large: 0, failed: 0 };
const work = async (): Promise<void> => {
  await morning.promise;
  for (const size of sizes) {
    try {
      const isLarge = size > 5;
      counts.large += Number(isLarge === true);
    } catch {
      counts.failed += 1;
    }
  }
};
void work();

app.post('/mails', input(z.object({ size: z.int32().min(0) })), async (c) => {
  const { size } = c.req.valid('json');
  await c.env.mails.insert({ size });
  sizes = [...sizes, size];
  return c.json({}, 201);
});
