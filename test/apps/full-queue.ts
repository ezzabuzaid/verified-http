import { database, defineApp, integer, table } from '../../src/index.ts';

// The queue of the module takes twenty jobs. The proof needs only a few, and the replay sends more.
export const schema = database({ carts: table({ total: integer({ min: 0, max: 1_000 }) }) });

export const invariants = schema.invariants({
  'a total is never negative': (db) => db.carts.every((cart) => cart.total >= 0),
});

export const app = defineApp(schema);

let jobs = 0;
let wake = Promise.withResolvers<void>();
const step = async (): Promise<void> => {
  await wake.promise;
  wake = Promise.withResolvers<void>();
  jobs += 1;
  if (jobs > 20) throw new Error('the queue is full');
  return step();
};
void step();

app.post('/carts', async (c) => {
  await c.env.carts.insert({ total: 0 });
  wake.resolve();
  return c.json({}, 201);
});
app.post('/carts/large', async (c) => {
  await c.env.carts.insert({ total: 1_000 });
  wake.resolve();
  return c.json({}, 201);
});
