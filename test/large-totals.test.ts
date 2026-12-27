import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { database, integer, table } from '../src/index.ts';
import { SqliteDatabase } from '../src/store/sqlite-database.ts';
import { StoreRejection } from '../src/store/table.ts';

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
