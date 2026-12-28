import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { StoreRejection } from '../../src/store/table.ts';
import { startSmt } from '../../src/smt/smt.ts';
import { refusalIn, storePathsOf, verdictOf } from './stores.ts';

const SMALL = '(db) => db.notes.every((note) => note.size <= 5)';

// The two sides of each question that a real store answers are paths, and the invariant sees what each path left in the tables.
void test.each(
  [
    { body: 'await notes.insert({ size: 5 });', verdict: 'PROVED' },
    { body: 'await notes.insert({ size: 6 });', verdict: 'VIOLATED' },
    // The store refuses the write, and the host undoes the request.
    { body: 'await notes.insert({ size: 5_000 });', verdict: 'PROVED' },
    { body: 'try { await notes.insert({ size: 5_000 }); } catch { await notes.insert({ size: 6 }); }', verdict: 'VIOLATED' },
    { body: 'try { notes.insert({ size: 5_000 }); } catch { return; }', verdict: 'UNKNOWN: a promise is neither awaited nor returned when its statement ends (orders.ts:2)' },
    { body: 'const note = await notes.get(1); if (note) await notes.update(note.id, { size: note.size });', verdict: 'PROVED' },
    { body: 'const note = await notes.get(1); if (note) await notes.update(note.id, { size: note.size + 1 });', verdict: 'VIOLATED' },
    { body: 'const note = await notes.get(1); if (!note) await notes.insert({ size: 6 });', verdict: 'VIOLATED' },
    { body: 'if (!(await notes.update(1, { size: 1 }))) await notes.insert({ size: 6 });', verdict: 'VIOLATED' },
    { body: 'if ((await notes.update(1, { size: 1 })) === 1) await notes.insert({ size: 6 });', verdict: 'PROVED' },
    { body: 'await notes.insert({ size: 1 }); if (await notes.delete(1)) await notes.insert({ size: 6 });', verdict: 'VIOLATED' },
    { body: 'await notes.delete(1); if (await notes.delete(1)) await notes.insert({ size: 6 });', verdict: 'PROVED' },
    { body: 'if (await notes.some((note) => note.size > 5)) await notes.insert({ size: 6 });', verdict: 'PROVED' },
    { body: 'if (!(await notes.some((note) => note.size > 5))) await notes.insert({ size: 6 });', verdict: 'VIOLATED' },
    { body: "if ((await notes.sum('size')) < 0) await notes.insert({ size: 6 });", verdict: 'PROVED' },
    { body: 'if ((await notes.count()) < 0) await notes.insert({ size: 6 });', verdict: 'PROVED' },
    { body: 'if ((await c.env.parts.count({ taskId: 1 })) < 0) await notes.insert({ size: 6 });', verdict: 'PROVED' },
    { body: "if ((await c.env.parts.sum('size', { taskId: 1 })) === 3) await notes.insert({ size: 6 });", verdict: 'VIOLATED' },
    { body: 'const [note, other] = await Promise.all([notes.get(1), notes.get(2)]); if (note && other) await notes.update(1, { size: other.size });', verdict: 'PROVED' },
    { body: 'const [note, other] = await Promise.all([notes.get(1), notes.get(2)]); if (note && other) await notes.update(1, { size: other.size + 1 });', verdict: 'VIOLATED' },
    { body: 'await Promise.all([notes.count(), tasks.count()]);', verdict: 'PROVED' },
    { body: 'if ((await notes.count()) === 0) await notes.insert({ size: 6 });', verdict: 'VIOLATED' },
    // No database is large enough for so many rows.
    { body: 'if ((await notes.count()) > 9_007_199_254_740_990) await notes.insert({ size: 6 });', verdict: 'PROVED' },
    { body: 'if ((await notes.count()) + 1 === 0) await notes.insert({ size: 6 });', verdict: 'PROVED' },
    // Both totals can be too large to be exact, and the faster one gives the error.
    { body: "await Promise.all([notes.sum('size'), tasks.sum('total')]);", verdict: 'UNKNOWN: more than one element of "Promise.all" throws, and the faster one gives the error (orders.ts:2)' },
    // A table is known by what it is.
    { body: 'await c.env.notes.insert({ size: 6 });', verdict: 'VIOLATED' },
    { body: "const { notes: same } = c.env; await same['insert']({ size: 6 });", verdict: 'VIOLATED' },
    { body: 'const add = async (table, size) => table.insert({ size }); await add([notes][0], 6);', verdict: 'VIOLATED' },
    { body: 'await notes?.insert?.({ size: 6 });', verdict: 'VIOLATED' },
    { body: 'const get = { insert: async () => 1 }; await get.insert({ size: 6 });', verdict: 'PROVED' },
  ],
  ({ body, verdict }) =>
    test(`interpreter: the store follows ${body}`, async () => {
      assert.equal(await verdictOf(body, SMALL), verdict);
    }),
);

void test('interpreter: a refused write waits in its promise and is an error of the app where that is opened', async () => {
  const smt = await startSmt();

  const paths = storePathsOf(smt, "const add = async (size) => { try { return notes.insert({ size }); } catch { return 'inside'; } }; try { await add(5_000); return 'added'; } catch (error) { return 'outside'; }");

  assert.deepEqual(paths.map(({ ending }) => ending), ['returns "added"', 'returns "outside"']);
});

void test('interpreter: a refused write that nobody catches ends the handler with the rejection of the store', async () => {
  const smt = await startSmt();

  const [, refused] = storePathsOf(smt, 'await notes.insert({ size: 5_000 });');

  assert.equal(refused?.ending, `throws ${String(new StoreRejection('a value is outside its column'))}`);
  assert.equal(refused.run.ending.how, 'the store rejected');
});

const SHARED = 'one element of "Promise.all" changes something that is older than itself, and another element can see that (orders.ts:2)';
const INSIDE = 'a table';

void test.each(
  [
    { body: 'await Promise.all([notes.insert({ size: 1 }), tasks.get(1)]);', reason: SHARED },
    { body: 'await Promise.all([notes.delete(1), notes.update(2, { size: 1 })]);', reason: SHARED },
    { body: 'const add = async () => { await notes.insert({ size: 1 }); }; await Promise.all([add(), add()]);', reason: SHARED },
    { body: 'const add = async () => { await null; await notes.insert({ size: 1 }); }; await Promise.all([add(), notes.get(1)]);', reason: SHARED },
    { body: 'const size = { size: 1 }; await Promise.all([notes.get(1), (size.size = 2)]);', reason: 'while a promise is not awaited yet, the code changes a list or an object, which is older than the promise (orders.ts:2)' },
    { body: 'const found = notes.get(1);', reason: 'the interpreter follows a promise only in "await", in the "return" of an async function and in "await Promise.all(list)" (orders.ts:2)' },
    { body: 'notes.get(1);', reason: 'a promise is neither awaited nor returned when its statement ends (orders.ts:2)' },
    { body: 'const { get } = notes;', reason: `the interpreter has no model for the property "get" of ${INSIDE} (orders.ts:2)` },
    { body: 'await notes.get.call(notes, 1);', reason: `the interpreter has no model for the property "get" of ${INSIDE} (orders.ts:2)` },
    { body: 'const get = notes.get.bind(notes);', reason: `the interpreter has no model for the property "get" of ${INSIDE} (orders.ts:2)` },
    { body: 'await notes.find(1);', reason: `the interpreter has no model for the property "find" of ${INSIDE} (orders.ts:2)` },
    { body: 'notes.get = 1;', reason: `the interpreter does not write the property "get" of ${INSIDE} (orders.ts:2)` },
    { body: 'Object.keys(notes);', reason: 'the interpreter does not give a table to Object.keys (orders.ts:2)' },
    { body: '[].push(notes);', reason: 'the interpreter does not give a table to Array.prototype.push (orders.ts:2)' },
    { body: 'console.log(notes);', reason: 'the interpreter does not give a table to console.log (orders.ts:2)' },
    { body: 'JSON.stringify(c.env);', reason: 'the interpreter does not call JSON.stringify with an object that it cannot look into (orders.ts:2)' },
    { body: 'await notes;', reason: 'the interpreter does not know whether a table is a promise (orders.ts:2)' },
    { body: 'const task = await tasks.insert({ total: 1, done: 1 }); await task;', reason: 'the interpreter does not await a row or a body (orders.ts:2)' },
    { body: 'const task = await tasks.insert({ total: 1, done: 1 }); await tasks.insert(task);', reason: 'the interpreter does not give a row or a body to the store as the values of a row (orders.ts:2)' },
    { body: 'await notes.insert();', reason: 'the interpreter does not give undefined to the store as the values of a row (orders.ts:2)' },
    { body: 'await notes.update(1, { length: 1 });', reason: 'the store has no answer for this call of update() (TypeError: the table has no column "length") (orders.ts:2)' },
    { body: "await notes.get('1');", reason: 'an id is a whole number, but the value is a string' },
    { body: "await notes.insert({ size: '1' });", reason: 'a whole number was expected, but the value is a string' },
    { body: 'await notes.insert({ size: 1, at: new Date(0) });', reason: 'the interpreter does not insert a known date, which the app can still change (orders.ts:2)' },
    { body: 'await notes.sum(1);', reason: 'the interpreter does not follow a total of a column whose name is the number 1 (orders.ts:2)' },
  ],
  ({ body, reason }) =>
    test(`interpreter: the store refuses to follow ${body}`, async () => {
      const smt = await startSmt();

      assert.equal(refusalIn(storePathsOf(smt, body)), reason);
    }),
);
