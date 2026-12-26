import * as z from 'zod';
import { database, defineApp, float, input, integer, table } from '../src/index.ts';

// The same logic twice: on decimal numbers, and on whole cents.
export const schema = database({
  invoices: table({ amount: float(), paid: float(), due: float() }),
  bills: table({ amount: integer({ min: 0 }), paid: integer({ min: 0 }), due: integer({ min: 0 }) }),
});

export const invariants = schema.invariants({
  'a decimal invoice: paid plus due is the amount': (db) => db.invoices.every((invoice) => invoice.paid + invoice.due === invoice.amount),
  'a bill in cents: paid plus due is the amount': (db) => db.bills.every((bill) => bill.paid + bill.due === bill.amount),
});

export const app = defineApp(schema);

const Id = z.int32().min(1);
const Money = z.number().min(0).max(1_000_000);
const Cents = z.int32().min(0);

app.post('/invoices', input(z.object({ amount: Money })), async (c) => {
  const { amount } = c.req.valid('json');
  const invoice = await c.env.invoices.insert({ amount, paid: 0, due: amount });
  return c.json({ id: invoice.id }, 201);
});

// The bug: decimal numbers round, so paid plus due can stop being the amount.
app.post('/invoices/pay', input(z.object({ id: Id, part: Money })), async (c) => {
  const { id, part } = c.req.valid('json');
  const invoice = await c.env.invoices.get(id);
  if (!invoice) return c.json({ error: 'no such invoice' }, 404);
  if (part > invoice.due) return c.json({ error: 'more than is due' }, 409);
  await c.env.invoices.update(id, { paid: invoice.paid + part, due: invoice.due - part });
  return c.json({}, 200);
});

app.post('/bills', input(z.object({ amount: Cents })), async (c) => {
  const { amount } = c.req.valid('json');
  const bill = await c.env.bills.insert({ amount, paid: 0, due: amount });
  return c.json({ id: bill.id }, 201);
});

app.post('/bills/pay', input(z.object({ id: Id, part: Cents })), async (c) => {
  const { id, part } = c.req.valid('json');
  const bill = await c.env.bills.get(id);
  if (!bill) return c.json({ error: 'no such bill' }, 404);
  if (part > bill.due) return c.json({ error: 'more than is due' }, 409);
  await c.env.bills.update(id, { paid: bill.paid + part, due: bill.due - part });
  return c.json({}, 200);
});

// Three large whole numbers multiplied: JavaScript cannot keep the result exact.
app.post('/bills/weight', input(z.object({ id: Id, first: Cents, second: Cents })), async (c) => {
  const { id, first, second } = c.req.valid('json');
  const bill = await c.env.bills.get(id);
  if (!bill) return c.json({ error: 'no such bill' }, 404);
  return c.json({ weight: bill.amount * first * second }, 200);
});
