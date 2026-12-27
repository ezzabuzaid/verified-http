import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { SqliteDatabase } from '../../src/store/sqlite-database.ts';
import { schema, verdictOf } from './stores.ts';

const AGAIN = 'UNKNOWN: the rows of where() are read a second time, and a real request finds none left then: call where() again (orders.ts:2)';
const ROWS = 'const rows = await tasks.where((row) => row.done > 0);';
const unfollowed = (name: string): string => `UNKNOWN: the interpreter does not follow "${name}" of the rows of where(), because it does not know how many there are and in which order (orders.ts:2)`;

// `where()` gives an iterator. What can be said of all rows at once is followed.
void test.each(
  [
    // A row with something done has a total above 0, because the invariant holds before the request.
    { body: `${ROWS} if (rows.some((row) => row.total === 0)) await tasks.insert(wrong);`, verdict: 'PROVED' },
    { body: `${ROWS} if (rows.some((row) => row.total === 1)) await tasks.insert(wrong);`, verdict: 'VIOLATED' },
    { body: `${ROWS} if (!rows.every((row) => row.total > 0)) await tasks.insert(wrong);`, verdict: 'PROVED' },
    { body: `${ROWS} if (rows.every((row) => row.total === 1)) await tasks.insert(wrong);`, verdict: 'VIOLATED' },
    // Without rows `some` is false and `every` is true.
    { body: 'const none = await tasks.where(() => false); if (none.some(() => true)) await tasks.insert(wrong);', verdict: 'PROVED' },
    { body: 'const none = await tasks.where(() => false); if (!none.every(() => false)) await tasks.insert(wrong);', verdict: 'PROVED' },
    { body: 'const none = await tasks.where(() => false); if (none.every(() => false)) await tasks.insert(wrong);', verdict: 'VIOLATED' },
    { body: `${ROWS} for (const row of rows.filter((each) => each.done < each.total)) await tasks.update(row.id, { done: row.done + 1 });`, verdict: 'PROVED' },
    { body: `${ROWS} for (const row of rows.filter((each) => each.done <= each.total)) await tasks.update(row.id, { done: row.done + 1 });`, verdict: 'VIOLATED' },
    { body: `${ROWS} if (rows.filter((row) => row.total === 1).some((row) => row.done > 1)) await tasks.insert(wrong);`, verdict: 'PROVED' },
    // Both filters count. A row with 5 and 5 stays as it is.
    { body: 'const rows = await tasks.where(() => true); for (const row of rows.filter(() => true).filter((each) => each.done < 5)) await tasks.update(row.id, { done: 0 }); if (await tasks.some((row) => row.done > 0)) await tasks.insert(wrong);', verdict: 'VIOLATED' },
    { body: `${ROWS} for (const id of rows.map((row) => row.id)) await tasks.update(id, { done: 0 });`, verdict: 'PROVED' },
    { body: `${ROWS} for (const id of rows.map((row) => row.id)) await tasks.update(id, { done: 1, total: 0 });`, verdict: 'VIOLATED' },
    { body: `${ROWS} for (const { id, left } of rows.map((row) => ({ id: row.id, left: row.total - row.done })).map((each) => each)) if (left > 0) await tasks.update(id, { total: left });`, verdict: 'VIOLATED' },
    // The callback of filter() runs when the rows are read.
    { body: `${ROWS} let limit = 0; const few = rows.filter((row) => row.done < limit); limit = 5_000; for (const row of few) await tasks.update(row.id, wrong);`, verdict: 'VIOLATED' },
    // The rows are those of the moment of where().
    { body: `${ROWS} await tasks.update(1, { total: 0, done: 0 }); if (rows.some((row) => row.id === 1 && row.total === 0)) await tasks.insert(wrong);`, verdict: 'PROVED' },
    // Whoever gets the rows from a helper can read them.
    { body: 'const open = async () => { const rows = await tasks.where((row) => row.total === 0); return rows; }; for (const row of await open()) await tasks.update(row.id, { total: 1 });', verdict: 'PROVED' },
    { body: `${ROWS} for (const row of rows.map(async (each) => each)) await row;`, verdict: 'UNKNOWN: the callback of map() gives a promise for each row (orders.ts:2)' },
    { body: `let n = 0; ${ROWS} for (const row of rows.map((each) => (n += 1)));`, verdict: 'UNKNOWN: a loop over rows may change only its row' },
    { body: `let n = 0; ${ROWS} rows.some(() => { n += 1; return true; }); if (n === 0) await tasks.insert(wrong);`, verdict: 'UNKNOWN: a filter must only compute, because the check runs it once for all rows, but it changes the variable "n" (orders.ts:2)' },
    { body: `${ROWS} for (const row of rows.map((each, index) => index));`, verdict: 'UNKNOWN: the callback of map() takes more than the row, and the interpreter does not know the place of a row (orders.ts:2)' },
    { body: `${ROWS} rows.map((row) => row.done).some((done) => done > 0);`, verdict: 'UNKNOWN: the interpreter does not follow "some" behind map() on the rows of where() (orders.ts:2)' },
    { body: `${ROWS} rows.some(() => true); for (const row of rows) await tasks.update(row.id, { done: 0 });`, verdict: AGAIN },
    { body: `${ROWS} const few = rows.filter(() => true); for (const row of rows); for (const row of few);`, verdict: AGAIN },
    { body: `${ROWS} for (const row of rows); for (const row of rows);`, verdict: AGAIN },
    ...['take', 'drop', 'toArray', 'find', 'reduce', 'flatMap', 'forEach', 'next'].map((name) => ({ body: `${ROWS} rows.${name}(() => true);`, verdict: unfollowed(name) })),
    { body: `${ROWS} if (rows.length === 0) await tasks.insert(wrong);`, verdict: 'UNKNOWN: the interpreter has no model for the property "length" of the rows of where() (orders.ts:2)' },
    { body: `${ROWS} const first = rows[0];`, verdict: 'UNKNOWN: the interpreter has no model for the property "0" of the rows of where() (orders.ts:2)' },
    { body: `${ROWS} const all = [...rows];`, verdict: 'UNKNOWN: the interpreter does not go through the elements of the rows of where() (orders.ts:2)' },
    { body: `${ROWS} const [first] = rows;`, verdict: 'UNKNOWN: the interpreter does not go through the elements of the rows of where() (orders.ts:2)' },
    { body: `${ROWS} Array.from(rows);`, verdict: 'UNKNOWN: the interpreter does not call Array.from with an object that it cannot look into (orders.ts:2)' },
    { body: `${ROWS} await rows;`, verdict: 'UNKNOWN: the interpreter does not await the rows of where() (orders.ts:2)' },
  ],
  ({ body, verdict }) =>
    test(`interpreter: the rows of where(): ${body}`, async () => {
      const found = await verdictOf(body);

      assert.equal(found.slice(0, verdict.length), verdict);
    }),
);

// JavaScript takes only lists apart, so an iterator in a list stays whole, and so do the rows in interpreted code. Each `list` holds the rows as its one element.
void test.each(
  [
    '[rows].flatMap((each) => each)',
    '[rows].flatMap((each) => [each])',
    '[1].flatMap(() => rows)',
    '[].concat(rows)',
    '[].concat([rows])',
    '[rows].concat([])',
    '[[rows]].flat()',
    '[[[rows]]].flat(5)',
    '[...[rows]]',
    'Array.from([rows])',
    'Array.from([rows].values())',
    'Array.of(rows)',
  ],
  (list) =>
    test(`interpreter: the rows of where() stay whole in ${list}`, async () => {
      const { tables } = new SqliteDatabase(schema).begin();
      const real = await tables['tasks']?.where(() => true);

      const made: unknown = new Function('rows', `return ${list};`)(real);
      const right = await verdictOf(`${ROWS} const all = ${list}; if (all.length !== 1) await tasks.insert(wrong); for (const row of all[0]) await tasks.update(row.id, { done: 0 });`);
      const counted = await verdictOf(`${ROWS} if (${list}.length === 1) await tasks.insert(wrong);`);
      const written = await verdictOf(`${ROWS} for (const row of ${list}[0]) await tasks.update(row.id, wrong);`);

      assert.ok(Array.isArray(made) && made.length === 1 && made[0] === real);
      assert.deepEqual([right, counted, written], ['PROVED', 'VIOLATED', 'VIOLATED']);
    }),
);

// Each of these takes the rows themselves apart or reads them twice. A real request breaks the invariant in the first four.
void test.each(
  [
    { body: `${ROWS} for (const row of [rows].flatMap((each) => [...each])) await tasks.update(row.id, wrong);`, reason: 'the interpreter does not go through the elements of the rows of where()' },
    { body: `${ROWS} for (const row of [rows].flatMap((each) => Array.from(each))) await tasks.update(row.id, wrong);`, reason: 'the interpreter does not call Array.from with an object that it cannot look into' },
    { body: `${ROWS} for (const row of [].concat([...rows])) await tasks.update(row.id, wrong);`, reason: 'the interpreter does not go through the elements of the rows of where()' },
    { body: `${ROWS} for (const row of [Array.from(rows)].flat()) await tasks.update(row.id, wrong);`, reason: 'the interpreter does not call Array.from with an object that it cannot look into' },
    { body: `${ROWS} for (const row of [].concat(rows)) await tasks.update(row.id, wrong);`, reason: 'the interpreter has no model for the property "id" of the rows of where()' },
    { body: `${ROWS} const [first, second] = [rows].concat(rows); for (const row of first); for (const row of second);`, reason: 'the rows of where() are read a second time' },
  ],
  ({ body, reason }) =>
    test(`interpreter: the rows of where() in a list are not taken apart: ${body}`, async () => {
      const found = await verdictOf(body);

      assert.equal(found.slice(0, 9 + reason.length), `UNKNOWN: ${reason}`);
    }),
);

void test('the real store gives an iterator over the rows of that moment, which is read once', async () => {
  const { tables } = new SqliteDatabase(schema).begin();
  const notes = tables['notes'];
  assert.ok(notes);
  for (const size of [1, 2, 3]) await notes.insert({ size });

  const rows = await notes.where((row) => row['size'] !== 2);
  await notes.insert({ size: 4 });

  assert.ok(rows instanceof Iterator);
  assert.deepEqual([...rows], [{ id: 1, size: 1 }, { id: 3, size: 3 }]);
  assert.deepEqual([...rows], []);
});
