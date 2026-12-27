import { database, defineApp, integer, table } from '../../src/index.ts';

export const schema = database({ carts: table({ total: integer({ min: 0, max: 1_000 }) }) });

export const invariants = schema.invariants({
  'a total is never negative': (db) => db.carts.every((cart) => cart.total >= 0),
});

export const app = defineApp(schema);

// The module itself starts this work, so no route is to blame.
const connect = async (): Promise<void> => {
  throw new Error('the queue is down');
};
void connect();

app.post('/carts', async (c) => {
  await c.env.carts.insert({ total: 0 });
  return c.json({}, 201);
});
