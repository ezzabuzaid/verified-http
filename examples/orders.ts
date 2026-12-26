import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../src/index.ts';

export const schema = database({
  orders: table({ amount: integer({ min: 0 }), refunded: integer({ min: 0 }) }),
});

export const invariants = schema.invariants({
  'no order is refunded beyond its amount': (db) => db.orders.every((order) => order.refunded <= order.amount),
  'refunds never exceed sales': (db) => db.orders.sum('refunded') <= db.orders.sum('amount'),
});

export const app = defineApp(schema);

const Id = z.int32().min(1);
const Amount = z.int32().min(1);

app.post('/orders', input(z.object({ amount: Amount })), async (c) => {
  const { amount } = c.req.valid('json');
  const order = await c.env.orders.insert({ amount, refunded: 0 });
  return c.json({ id: order.id }, 201);
});

app.post('/refund', input(z.object({ id: Id, amount: Amount })), async (c) => {
  const { id, amount } = c.req.valid('json');
  const order = await c.env.orders.get(id);
  if (!order) return c.json({ error: 'no such order' }, 404);
  if (order.refunded + amount > order.amount) return c.json({ error: 'more than is left' }, 409);
  await c.env.orders.update(id, { refunded: order.refunded + amount });
  return c.json({}, 200);
});

// The bug: it compares with the amount of the order, and forgets what was refunded before.
app.post('/refund-buggy', input(z.object({ id: Id, amount: Amount })), async (c) => {
  const { id, amount } = c.req.valid('json');
  const order = await c.env.orders.get(id);
  if (!order) return c.json({ error: 'no such order' }, 404);
  if (amount > order.amount) return c.json({ error: 'more than the order' }, 409);
  await c.env.orders.update(id, { refunded: order.refunded + amount });
  return c.json({}, 200);
});

app.post('/orders/delete', input(z.object({ id: Id })), async (c) => {
  const { id } = c.req.valid('json');
  const deleted = await c.env.orders.delete(id);
  return deleted ? c.json({}, 200) : c.json({ error: 'no such order' }, 404);
});

// A loop over the rows of a table of any size.
app.post('/refunds/reset-large', async (c) => {
  for (const order of await c.env.orders.where((each) => each.amount > 100)) {
    await c.env.orders.update(order.id, { refunded: 0 });
  }
  return c.json({}, 200);
});

// The bug: each large order is refunded for more than its amount.
app.post('/refunds/overpay-large-buggy', async (c) => {
  for (const order of await c.env.orders.where((each) => each.amount > 100)) {
    await c.env.orders.update(order.id, { refunded: order.amount + 1 });
  }
  return c.json({}, 200);
});

app.post('/refunds/total', async (c) => {
  return c.json({ total: await c.env.orders.sum('refunded') }, 200);
});

// A total computed by a loop. The checker cannot follow it, and says so.
app.post('/refunds/total-by-loop', async (c) => {
  let total = 0;
  for (const order of await c.env.orders.where(() => true)) {
    total += order.refunded;
  }
  return c.json({ total }, 200);
});
