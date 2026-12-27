import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// Handlers that start work, do not wait for it, and do not handle its failure.
export const schema = database({
  carts: table({ spent: integer({ min: 0, max: 1_000 }), total: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'what a cart spent is its total': (db) => db.carts.every((cart) => cart.spent === cart.total),
});

export const app = defineApp(schema);

const Id = z.object({ id: z.int32().min(1) });

/** Lets the handler answer first, with promise jobs only. */
const later = async () => {
  for (let turn = 0; turn < 12; turn += 1) await null;
};

const timer = () => new Promise<void>((resolve) => AbortSignal.timeout(5).addEventListener('abort', () => resolve()));
let running = timer();
/** The checker refuses a timer that a handler starts. So the module starts them, one after the other, and a handler waits for the one that runs. */
const goOn = async (): Promise<void> => {
  await running;
  running = timer();
  return goOn();
};
void goOn();

app.post('/carts', async (c) => {
  await c.env.carts.insert({ spent: 0, total: 0 });
  return c.json({}, 201);
});

app.post('/late-write', input(Id), async (c) => {
  const { id } = c.req.valid('json');
  await c.env.carts.update(id, { spent: 1 });
  void later().then(() => c.env.carts.update(id, { total: 1 }));
  return c.json({}, 200);
});

app.post('/failing-log', async (c) => {
  void later().then(() => {
    throw new Error('the log is full');
  });
  return c.json({}, 200);
});

// The timer ends after the route has its verdict, on any machine.
app.post('/late-write-after-5-ms', input(Id), async (c) => {
  const { id } = c.req.valid('json');
  await c.env.carts.update(id, { spent: 1 });
  void running.then(() => c.env.carts.update(id, { total: 1 }));
  return c.json({}, 200);
});

app.post('/handled', async (c) => {
  void later()
    .then(() => {
      throw new Error('the log is full');
    })
    .catch(() => undefined);
  return c.json({}, 200);
});
