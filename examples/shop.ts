import * as z from 'zod';
import { database, defineApp, input, integer, reference, table } from '../src/index.ts';

// Two tables with a link: each order names its customer.
export const schema = database({
  customers: table({ spent: integer({ min: 0 }) }),
  orders: table({ customerId: reference('customers'), amount: integer({ min: 1 }) }),
});

export const invariants = schema.invariants({
  'every order belongs to a customer': (db) => db.orders.every((order) => db.customers.has(order.customerId)),
  'what a customer spent is the total of their orders': (db) => db.customers.every((customer) => customer.spent === db.orders.sum('amount', { customerId: customer.id })),
});

export const app = defineApp(schema);

const Id = z.int32().min(1);
const Amount = z.int32().min(1);

app.post('/customers', async (c) => {
  const customer = await c.env.customers.insert({ spent: 0 });
  return c.json({ id: customer.id }, 201);
});

app.post('/orders', input(z.object({ customerId: Id, amount: Amount })), async (c) => {
  const { customerId, amount } = c.req.valid('json');
  const customer = await c.env.customers.get(customerId);
  if (!customer) return c.json({ error: 'no such customer' }, 404);
  await c.env.orders.insert({ customerId, amount });
  await c.env.customers.update(customerId, { spent: customer.spent + amount });
  return c.json({}, 201);
});

// The bug: it does not check that the customer exists.
app.post('/orders-buggy', input(z.object({ customerId: Id, amount: Amount })), async (c) => {
  const { customerId, amount } = c.req.valid('json');
  await c.env.orders.insert({ customerId, amount });
  const customer = await c.env.customers.get(customerId);
  if (customer) await c.env.customers.update(customerId, { spent: customer.spent + amount });
  return c.json({}, 201);
});

app.post('/orders/cancel', input(z.object({ id: Id })), async (c) => {
  const { id } = c.req.valid('json');
  const order = await c.env.orders.get(id);
  if (!order) return c.json({ error: 'no such order' }, 404);
  await c.env.orders.delete(id);
  const customer = await c.env.customers.get(order.customerId);
  if (customer) await c.env.customers.update(order.customerId, { spent: customer.spent - order.amount });
  return c.json({}, 200);
});

// The bug: the customer keeps the amount of an order that no longer exists.
app.post('/orders/cancel-buggy', input(z.object({ id: Id })), async (c) => {
  const { id } = c.req.valid('json');
  const deleted = await c.env.orders.delete(id);
  return deleted ? c.json({}, 200) : c.json({ error: 'no such order' }, 404);
});

app.post('/customers/delete', input(z.object({ id: Id })), async (c) => {
  const { id } = c.req.valid('json');
  if (await c.env.orders.some((order) => order.customerId === id)) return c.json({ error: 'the customer has orders' }, 409);
  await c.env.customers.delete(id);
  return c.json({}, 200);
});

// The bug: the orders of the customer stay behind.
app.post('/customers/delete-buggy', input(z.object({ id: Id })), async (c) => {
  const { id } = c.req.valid('json');
  await c.env.customers.delete(id);
  return c.json({}, 200);
});
