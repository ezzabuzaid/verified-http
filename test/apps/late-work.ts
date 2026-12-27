import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

export const schema = database({
  carts: table({ spent: integer({ min: 0, max: 1_000_000 }), total: integer({ min: 0, max: 1_000_000 }) }),
});

export const invariants = schema.invariants({
  'a cart spent something': (db) => db.carts.every((cart) => cart.spent >= 0),
  'what a cart spent is its total': (db) => db.carts.every((cart) => cart.spent === cart.total),
});

export const app = defineApp(schema);

const Payment = z.object({ id: z.int32().min(1), amount: z.int32().min(1).max(5) });

/** Lets the handler answer first. It takes promise jobs only, so no clock decides what comes first. */
const later = async () => {
  for (let turn = 0; turn < 12; turn += 1) await null;
};
const never = new Promise<void>(() => undefined);

const timer = (milliseconds: number) => new Promise<void>((resolve) => AbortSignal.timeout(milliseconds).addEventListener('abort', () => resolve()));
/** The checker refuses a timer that a handler starts. So the module starts them, one after the other, and a handler waits for the one that runs. */
const timers = (milliseconds: number) => {
  let running = timer(milliseconds);
  const goOn = async (): Promise<void> => {
    await running;
    running = timer(milliseconds);
    return goOn();
  };
  void goOn();
  return () => running;
};
const afterUpTo5 = timers(5);
const afterUpTo15 = timers(15);

app.post('/carts', async (c) => {
  await c.env.carts.insert({ spent: 0, total: 0 });
  return c.json({}, 201);
});

app.post('/pay/awaited', input(Payment), async (c) => {
  const { id } = c.req.valid('json');
  if (!(await c.env.carts.get(id))) return c.json({}, 404);
  await c.env.carts.update(id, { spent: 1 });
  await later().then(() => c.env.carts.update(id, { total: 1 }));
  return c.json({}, 200);
});

app.post('/pay/late-write', input(Payment), async (c) => {
  const { id } = c.req.valid('json');
  if (!(await c.env.carts.get(id))) return c.json({}, 404);
  await c.env.carts.update(id, { spent: 1 });
  void later().then(() => c.env.carts.update(id, { total: 1 })).catch(() => undefined);
  return c.json({}, 200);
});

app.post('/pay/late-write-after-5-ms', input(Payment), async (c) => {
  const { id } = c.req.valid('json');
  if (!(await c.env.carts.get(id))) return c.json({}, 404);
  await c.env.carts.update(id, { spent: 1 });
  void afterUpTo5().then(() => c.env.carts.update(id, { total: 1 })).catch(() => undefined);
  return c.json({}, 200);
});

app.post('/pay/late-write-after-15-ms', input(Payment), async (c) => {
  const { id } = c.req.valid('json');
  if (!(await c.env.carts.get(id))) return c.json({}, 404);
  await c.env.carts.update(id, { spent: 1 });
  void afterUpTo15().then(() => c.env.carts.update(id, { total: 1 })).catch(() => undefined);
  return c.json({}, 200);
});

app.post('/late-read', async (c) => {
  void later().then(() => c.env.carts.count()).catch(() => undefined);
  return c.json({}, 200);
});

app.post('/late-decision', input(Payment), async (c) => {
  const { amount } = c.req.valid('json');
  void later().then(() => (amount > 3 ? 'large' : 'small')).catch(() => undefined);
  return c.json({}, 200);
});

app.post('/late-nothing', async (c) => {
  void later();
  return c.json({}, 200);
});

// A real request changes the first cart and then answers, with the loop still at that cart.
app.post('/unfinished-loop', async (c) => {
  const work = async () => {
    for (const cart of await c.env.carts.where(() => true)) {
      await c.env.carts.update(cart.id, { spent: 1 });
      await never;
    }
  };
  void work();
  await later();
  return c.json({}, 200);
});
