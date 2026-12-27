import { database, defineApp, integer, table } from '../../src/index.ts';

// The log takes twenty lines. The proof needs only a few, and the replay sends more. Each line belongs to its request.
export const schema = database({ carts: table({ total: integer({ min: 0, max: 1_000 }) }) });

export const invariants = schema.invariants({
  'a total is never negative': (db) => db.carts.every((cart) => cart.total >= 0),
});

export const app = defineApp(schema);

let lines = 0;
const log = async (): Promise<void> => {
  lines += 1;
  if (lines > 20) throw new Error('the log is full');
};

app.post('/carts', async (c) => {
  await c.env.carts.insert({ total: 0 });
  void log();
  return c.json({}, 201);
});
app.post('/carts/large', async (c) => {
  await c.env.carts.insert({ total: 1_000 });
  void log();
  return c.json({}, 201);
});
