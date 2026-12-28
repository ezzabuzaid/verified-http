import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { Deadline } from '../src/host/deadline.ts';
import { TransactionalHost } from '../src/host/transactional-host.ts';
import { database, defineApp, float, integer, reference, table } from '../src/index.ts';
import { SqliteDatabase } from '../src/store/sqlite-database.ts';
import { StoreRejection } from '../src/store/table.ts';

const MAX = Number.MAX_SAFE_INTEGER;
/** So many rows with the largest value have a sum above 2^63, which is more than an integer of SQLite holds. */
const MANY = 1_025;
const ledger = database({
  payments: table({ accountId: reference('accounts'), amount: integer({ min: -MAX, max: MAX }), rate: float() }),
  accounts: table({ wrong: integer({ min: 0, max: 1 }) }),
});

/** A store with one payment for each amount. The payments of each sign are a group: 1 for the positive ones and 2 for the others. */
async function paid(amounts: readonly number[]): Promise<SqliteDatabase> {
  const store = new SqliteDatabase(ledger);
  const transaction = store.begin();
  for (const amount of amounts) await transaction.tables['payments']?.insert({ accountId: amount > 0 ? 1 : 2, amount, rate: 0.5 });
  transaction.commit();
  return store;
}

const pairs = [...Array<number>(MANY).fill(MAX), ...Array<number>(MANY).fill(-MAX)];
const TOO_LARGE = new StoreRejection('the total of "amount" is too large to be exact');

void test.each(
  [
    { name: 'no row', amounts: [], total: 0 },
    { name: 'negative values', amounts: [-5, -7, 3], total: -9 },
    { name: 'the smallest value', amounts: [-MAX], total: -MAX },
    { name: 'the largest value', amounts: [MAX], total: MAX },
    { name: 'a group of negative values', amounts: [-5, 9, -7], group: { accountId: 2 }, total: -12 },
    { name: 'a group without rows', amounts: [1], group: { accountId: 3 }, total: 0 },
    { name: 'a partial sum above 2^63', amounts: pairs, total: 0 },
    { name: 'a partial sum below -2^63', amounts: pairs.toReversed(), total: 0 },
    { name: 'a small group beside one that is too large', amounts: [...Array<number>(MANY).fill(-MAX), 4], group: { accountId: 1 }, total: 4 },
  ],
  ({ name, amounts, group, total }) =>
    test(`SQLite gives the exact total of ${name}, to a handler and to an invariant`, async () => {
      const store = await paid(amounts);

      assert.equal(store.view()['payments']?.sum('amount', group), total);
      assert.equal(await store.begin().tables['payments']?.sum('amount', group), total);
    }),
);

void test.each(
  [
    { name: 'one more than the largest exact number', amounts: [MAX, 1] },
    { name: 'one less than the smallest exact number', amounts: [-MAX, -1] },
    { name: 'a total above 2^63', amounts: Array<number>(MANY).fill(MAX) },
    { name: 'a total below -2^63', amounts: Array<number>(MANY).fill(-MAX) },
  ],
  ({ name, amounts }) =>
    test(`SQLite refuses ${name} as a rejection of the store`, async () => {
      const store = await paid(amounts);

      assert.throws(() => store.view()['payments']?.sum('amount'), TOO_LARGE);
      await assert.rejects(async () => store.begin().tables['payments']?.sum('amount'), TOO_LARGE);
    }),
);

void test('SQLite gives no total of a column of decimal numbers', async () => {
  const store = await paid([1]);

  assert.throws(() => store.view()['payments']?.sum('rate'), new TypeError('the column "rate" has no total'));
});

void test('a request whose handler catches an error of sum() does not come to the catch when the total is exact', async () => {
  const app = defineApp(ledger);
  app.post('/a', async (c) => {
    try {
      await c.env.payments.sum('amount');
    } catch {
      await c.env.accounts.insert({ wrong: 1 });
    }
    return c.json({}, 200);
  });
  const store = await paid(pairs);

  const response = await new TransactionalHost(app, store, new Deadline(1_000)).request('/a', { method: 'POST' });

  assert.equal(response.status, 200);
  assert.equal(store.view()['accounts']?.count(), 0);
});

void test('SQLite refuses a total that is too large to be exact as a rejection of the store, for a handler and for an invariant', async () => {
  const store = new SqliteDatabase(database({ payments: table({ amount: integer({ min: 0, max: Number.MAX_SAFE_INTEGER }) }) }));
  const { payments } = store.begin().tables;
  await payments?.insert({ amount: Number.MAX_SAFE_INTEGER });
  assert.equal(await payments?.sum('amount'), Number.MAX_SAFE_INTEGER);

  await payments?.insert({ amount: 1 });

  const refusal = new StoreRejection('the total of "amount" is too large to be exact');
  await assert.rejects(async () => payments?.sum('amount'), refusal);
  assert.throws(() => store.view()['payments']?.sum('amount'), refusal);
});
