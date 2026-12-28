import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { startSmt } from '../../src/smt/smt.ts';
import { storePathsOf, verdictOf } from './stores.ts';

const older = (what: string, line = 2): string =>
  `UNKNOWN: a loop over rows may change only its row and what the body itself made, because the check runs the body once for all rows, but it changes ${what} (orders.ts:${line}). Use sum() or count() for a total`;
const EARLY = 'UNKNOWN: a loop over rows stops early: use some() to ask whether a row exists';
const LIST = 'a list or an object';
const COUNT = 'the variable "count"';
const ADD = 'let count = 0; const add = () => { count += 1; };';
const INSERT = 'if (count > 1) await tasks.insert(wrong);';

// The routes of test/apps/row-loops.ts that the interpreter reads. With the right number of rows a real request breaks each `/bug/` route.
void test.each(
  [
    // A built-in function that calls back
    { path: '/bug/keys-of-the-row', body: `${ADD} for (const task of await tasks.where(every)) Object.keys(task).forEach(add); if (count > 3) await tasks.insert(wrong);`, verdict: 'UNKNOWN: the interpreter does not call Object.keys with a value of the request or of a row (orders.ts:2)' },
    { path: '/bug/keys', body: `${ADD} for (const _task of await tasks.where(every)) Object.keys({ done: 1 }).forEach(add); ${INSERT}`, verdict: older(COUNT) },
    { path: '/bug/array-of', body: `${ADD} for (const task of await tasks.where(every)) Array.of(task).forEach(add); ${INSERT}`, verdict: older(COUNT) },
    { path: '/bug/list-forEach', body: `${ADD} for (const task of await tasks.where(every)) { const parts = [task.done]; parts.forEach(add); } ${INSERT}`, verdict: older(COUNT) },
    { path: '/bug/list-map', body: `${ADD} for (const task of await tasks.where(every)) { const parts = [task.done]; parts.map(add); } ${INSERT}`, verdict: older(COUNT) },
    // A closure
    { path: '/bug/alias', body: `${ADD} for (const _task of await tasks.where(every)) { const same = add; same(); } ${INSERT}`, verdict: older(COUNT) },
    { path: '/bug/direct', body: `${ADD} for (const _task of await tasks.where(every)) add(); ${INSERT}`, verdict: older(COUNT) },
    {
      path: '/bug/variable-of-another-loop',
      body: `for (const _turn of [1]) { ${ADD} for (const _task of await tasks.where(every)) { const same = add; same(); } ${INSERT} }`,
      verdict: older(COUNT),
    },
    // The body itself
    { path: '/bug/variable', body: `let count = 0; for (const _task of await tasks.where(every)) count += 1; ${INSERT}`, verdict: older(COUNT) },
    { path: '/bug/alias-of-object', body: 'const seen = { count: 0 }; for (const _task of await tasks.where(every)) { const same = seen; same.count += 1; } if (seen.count > 1) await tasks.insert(wrong);', verdict: older(LIST) },
    { path: '/bug/element', body: 'const seen = [0]; for (const _task of await tasks.where(every)) { const same = seen; same[same.length] = 1; } if (seen.length > 2) await tasks.insert(wrong);', verdict: older(LIST) },
    { path: '/bug/step', body: 'const seen = { count: 0 }; for (const _task of await tasks.where(every)) { const same = seen; same.count++; } if (seen.count > 1) await tasks.insert(wrong);', verdict: older(LIST) },
    { path: '/bug/delete', body: "const doors = { a: 1, b: 1 }; for (const _task of await tasks.where(every)) { const same = doors; delete same[Object.keys(same)[0] ?? '']; } if (Object.keys(doors).length === 0) await tasks.insert(wrong);", verdict: older(LIST) },
    { path: '/bug/pattern', body: 'const seen = { count: 0 }; for (const _task of await tasks.where(every)) { const same = seen; [same.count] = [same.count + 1]; } if (seen.count > 1) await tasks.insert(wrong);', verdict: older(LIST) },
    { path: '/bug/loop-target', body: 'const seen = { count: 0 }; for (const _task of await tasks.where(every)) { const same = seen; for (same.count of [same.count + 1]); } if (seen.count > 1) await tasks.insert(wrong);', verdict: older(LIST) },
    {
      path: '/bug/row',
      body: 'for (const task of await tasks.where(every)) { const same = task; if (task.total === 0) same.done = 0; await tasks.update(task.id, { total: 0, done: task.done }); }',
      verdict: 'UNKNOWN: the interpreter does not write the property "done" of a row or a body (orders.ts:2)',
    },
    // Work that nobody awaits
    { path: '/bug/late-count', body: `let count = 0; const later = async () => { await null; try { count += 1; } catch {} }; for (const _task of await tasks.where(every)) { const same = later; void same(); } await tasks.count(); ${INSERT}`, verdict: older(COUNT) },
    { path: '/bug/late-push', body: 'const seen = []; const later = async () => { await null; try { seen.push(1); } catch {} }; for (const _task of await tasks.where(every)) { const same = later; void same(); } await tasks.count(); if (seen.length > 1) await tasks.insert(wrong);', verdict: older(LIST) },
    {
      path: '/bug/late-insert',
      body: 'const before = await tasks.count(); const later = async () => { await null; try { await tasks.insert({ total: 0, done: 0 }); } catch {} }; for (const _task of await tasks.where(every)) { const same = later; void same(); } await tasks.count(); if ((await tasks.count()) > before + 1) await tasks.insert(wrong);',
      verdict: 'UNKNOWN: inside a loop over rows, insert() is not followed: only the current row may change',
    },
    // Stricter than the executor: a helper that awaits may not write what its caller made, also when each call is awaited at once
    ...[
      { path: '/right/own-async', loop: 'for (const task of await tasks.where(every)) await tasks.update(task.id, { done: task.total + (await extra(task)) - 2 < 0 ? 0 : task.total + (await extra(task)) - 2 });' },
      { path: '/bug/own-async', loop: 'for (const task of await tasks.where((each) => each.total < 1_000)) await tasks.update(task.id, { done: task.total + (await extra(task)) - 1 });' },
    ].map(({ path, loop }) => ({
      path,
      body: `const extra = async () => { let count = 0; const add = async () => { await null; count += 1; }; await add(); await add(); return count; }; ${loop}`,
      verdict: 'UNKNOWN: after an "await", an async function changes the variable "count", which is older than its call (orders.ts:2)',
    })),
    // The loop ends early
    { path: '/bug/break', body: 'for (const task of await tasks.where(every)) { if (task.done > 5) break; await tasks.update(task.id, { done: 0 }); } await tasks.insert(wrong);', verdict: EARLY },
    { path: '/bug/return', body: 'for (const task of await tasks.where(every)) if (task.done > 5) return; await tasks.insert(wrong);', verdict: EARLY },
    { path: '/bug/throw-in-a-helper', body: "const mustBeSmall = (task) => { if (task.done > 5) throw new Error('too much is done'); }; for (const task of await tasks.where(every)) mustBeSmall(task); await tasks.insert(wrong);", verdict: EARLY },
    { path: '/bug/continue-outside', body: 'outside: for (const _turn of [1]) { for (const task of await tasks.where(every)) if (task.done > 5) continue outside; await tasks.insert(wrong); }', verdict: EARLY },
    {
      path: '/bug/loop-in-a-loop',
      body: 'const inner = await notes.where((note) => note.size >= 0); const before = await tasks.count(); for (const task of await tasks.where(every)) { for (const _note of inner); await tasks.delete(task.id); } if (before > 1 && (await tasks.count()) === 0) await tasks.insert(wrong);',
      verdict: older('the rows of where() by reading them'),
    },
    // S48: the executor says PROVED for these three
    { path: '/bug/iterator-in-a-loop', body: 'const once = [1].values(); for (const task of await tasks.where(every)) { let count = 0; for (const _each of once) count += 1; if (count === 0) await tasks.update(task.id, { total: 0, done: 1 }); }', verdict: older(LIST) },
    { path: '/bug/iterator-in-a-pattern', body: 'const once = [1].values(); for (const task of await tasks.where(every)) { const [first] = once; if (first === undefined) await tasks.update(task.id, { total: 0, done: 1 }); }', verdict: older(LIST) },
    { path: '/bug/iterator-in-a-spread', body: 'const once = [1].values(); for (const task of await tasks.where(every)) if ([...once].length === 0) await tasks.update(task.id, { total: 0, done: 1 });', verdict: older(LIST) },
  ],
  ({ path, body, verdict }) =>
    test(`interpreter: a loop over rows that changes something older than its body, ends early or has another loop in it is UNKNOWN: ${path}`, async () => {
      assert.equal(await verdictOf(body), verdict);
    }),
);

void test('interpreter: a count of another table does not end a loop over rows, so the wrong write behind it is VIOLATED: /bug/count-in-a-loop', async () => {
  const verdict = await verdictOf('for (const task of await tasks.where(every)) { const count = await notes.count(); if (count >= 0) await tasks.update(task.id, { total: 0, done: 1 }); }');

  assert.equal(verdict, 'VIOLATED');
});

// No real total of these is below 0, so no request comes to the wrong write.
void test.each(
  [
    { read: 'c.env.parts.count()', verdict: 'PROVED' },
    { read: 'c.env.parts.count({ taskId: 1 })', verdict: 'PROVED' },
    { read: 'c.env.parts.count({ taskId: task.id })', verdict: 'UNKNOWN: inside a loop over rows, a total of the group of the current row is not followed' },
    { read: "c.env.parts.sum('size', { taskId: task.id })", verdict: 'UNKNOWN: inside a loop over rows, a total of the group of the current row is not followed' },
  ],
  ({ read, verdict }) =>
    test(`interpreter: a loop over rows that reads ${read} is never VIOLATED by a total that no store gives`, async () => {
      assert.equal(await verdictOf(`for (const task of await tasks.where(every)) { try { if ((await ${read}) < 0) await tasks.update(task.id, { total: 0, done: 1 }); } catch {} }`), verdict);
    }),
);

const HELD = 'UNKNOWN: inside a loop over rows, a total of the table "parts" is not followed when the loop also reads a row of that table';
const CURRENT_GROUP = 'UNKNOWN: inside a loop over rows, a total of the group of the current row is not followed';
const GET = 'const part = await c.env.parts.get(task.id);';

// The condition says when the body writes a wrong row. Real requests break the two routes that are VIOLATED, and no other one.
void test.each(
  [
    // The table of the total is the one that the body read
    { read: GET, wrongWhen: 'part && (await c.env.parts.count()) === 0', verdict: HELD },
    { read: GET, wrongWhen: 'part && part.taskId === 1 && (await c.env.parts.count({ taskId: 1 })) === 0', verdict: HELD },
    { read: GET, wrongWhen: "part && part.size > 3 && (await c.env.parts.sum('size')) < 2", verdict: HELD },
    { read: 'const part = await c.env.parts.some((each) => each.taskId === task.id);', wrongWhen: 'part && (await c.env.parts.count()) === 0', verdict: HELD },
    { read: 'const has = async (id) => (await c.env.parts.get(id)) !== undefined; const part = await has(task.id);', wrongWhen: 'part && (await c.env.parts.count()) === 0', verdict: HELD },
    { read: 'const [part, count] = await Promise.all([c.env.parts.get(task.id), c.env.parts.count()]);', wrongWhen: 'part && count === 0', verdict: HELD },
    { read: `const count = await c.env.parts.count(); ${GET}`, wrongWhen: 'part && count === 0', verdict: HELD },
    // The value that the body read by does not have to come from the current row
    { read: 'const part = await c.env.parts.get(1);', wrongWhen: 'part && (await c.env.parts.count()) === 0', verdict: HELD },
    { read: 'const part = await c.env.parts.some((each) => each.size > 1);', wrongWhen: 'part && (await c.env.parts.count()) === 0', verdict: HELD },
    // The key of the group is a value of another row that the body read
    { read: GET, wrongWhen: 'part && (await c.env.parts.count({ taskId: part.taskId })) < 0', verdict: HELD },
    { read: 'const note = await notes.get(task.id);', wrongWhen: 'note && (await c.env.parts.count({ taskId: note.size })) < 0', verdict: CURRENT_GROUP },
    // The table of the loop
    { read: '', wrongWhen: '(await tasks.count()) === 0', verdict: 'UNKNOWN: inside a loop over the rows of "tasks", count() on the same table is not followed' },
    // The body holds no row of the table of the total
    { read: GET, wrongWhen: 'part && (await notes.count()) < 0', verdict: 'PROVED' },
    { read: GET, wrongWhen: 'part && (await notes.count()) === 0', verdict: 'VIOLATED' },
    { read: GET, wrongWhen: '!part && (await c.env.parts.count()) === 0', verdict: 'VIOLATED' },
  ],
  ({ read, wrongWhen, verdict }) =>
    test(`interpreter: a loop over rows whose body has "${read}" and writes a wrong row when ${wrongWhen}`, async () => {
      assert.equal(await verdictOf(`for (const task of await tasks.where(every)) { ${read} try { if (${wrongWhen}) await tasks.update(task.id, { total: 0, done: 1 }); } catch {} }`), verdict);
    }),
);

void test('interpreter: no code of the app runs after a loop over rows that a throw ended', async () => {
  const smt = await startSmt();

  const paths = storePathsOf(smt, "try { for (const task of await tasks.where(every)) throw new Error('first'); } catch { return 'caught'; } return 'no rows';");

  assert.deepEqual(paths.map(({ ending }) => ending), ['refuses: a loop over rows stops early: use some() to ask whether a row exists']);
});

const OWN = {
  '/own-variable': '() => { let count = 0; [1, 1].forEach((each) => { count += each; }); return count; }',
  '/own-variable-of-a-loop': '() => { let last = 0; for (const _turn of [1]) { let count = 0; const add = () => { count += 1; }; add(); add(); last = count; } return last; }',
  '/own-object': '() => { const seen = { count: 0, list: [0] }; seen.count += 1; seen.list[0] = 1; return seen.count + (seen.list[0] ?? 0); }',
};

void test.each(
  Object.entries(OWN).flatMap(([path, extra]) => [
    {
      path: `/right${path}`,
      body: `const extra = ${extra}; for (const task of await tasks.where(every)) await tasks.update(task.id, { done: task.total + (await extra(task)) - 2 < 0 ? 0 : task.total + (await extra(task)) - 2 });`,
      verdict: 'PROVED',
    },
    { path: `/bug${path}`, body: `const extra = ${extra}; for (const task of await tasks.where((each) => each.total < 1_000)) await tasks.update(task.id, { done: task.total + (await extra(task)) - 1 });`, verdict: 'VIOLATED' },
  ]),
  ({ path, body, verdict }) =>
    test(`interpreter: a loop over rows may change what its body made: ${path}`, async () => {
      assert.equal(await verdictOf(body), verdict);
    }),
);

void test.each(
  [
    { name: '/right/body', body: 'for (const task of await tasks.where(every)) { let done = 0; const lower = () => { done = task.total; }; if (task.done > 5) lower(); await tasks.update(task.id, { done }); }', verdict: 'PROVED' },
    // Stricter than the executor, which says PROVED: the caller goes on while the loop waits, and the interpreter follows no promise that is kept in a variable.
    {
      name: '/right/loop-in-a-function is refused',
      body: 'let isDone = false; const reset = async (rows) => { for (const task of rows) await tasks.update(task.id, { done: 0 }); }; const work = reset(await tasks.where(every)); isDone = true; await work; if (!isDone) await tasks.insert(wrong); await tasks.count();',
      verdict: 'UNKNOWN: the interpreter follows a promise only in "await", in the "return" of an async function and in "await Promise.all(list)" (orders.ts:2)',
    },
    { name: 'a loop in a function that is awaited at once', body: 'const reset = async (rows) => { for (const task of rows) await tasks.update(task.id, { done: 0 }); }; await reset(await tasks.where(every)); await tasks.count();', verdict: 'PROVED' },
    { name: 'the same with a wrong write', body: 'const reset = async (rows) => { for (const task of rows) await tasks.update(task.id, { done: 1 }); }; await reset(await tasks.where(every));', verdict: 'VIOLATED' },
    { name: 'a pattern as the target', body: 'for (const { id, total } of await tasks.where(every)) await tasks.update(id, { done: total });', verdict: 'PROVED' },
    { name: 'continue', body: 'for (const task of await tasks.where(every)) { if (task.done > 5) continue; await tasks.update(task.id, { total: 5 }); }', verdict: 'PROVED' },
    { name: 'continue on the wrong side', body: 'for (const task of await tasks.where(every)) { if (task.done <= 5) continue; await tasks.update(task.id, { total: 5 }); }', verdict: 'VIOLATED' },
    { name: 'a loop with a break inside the body', body: 'for (const task of await tasks.where(every)) { let n = 0; for (const each of [1, 2]) { n += each; break; } await tasks.update(task.id, { total: 1, done: n }); }', verdict: 'PROVED' },
    { name: 'another row', body: 'for (const task of await tasks.where(every)) await tasks.update(1, { done: 0 });', verdict: 'UNKNOWN: inside a loop over rows, only the current row may change' },
    { name: 'a promise that the body leaves', body: 'for (const task of await tasks.where(every)) tasks.update(task.id, { done: 0 });', verdict: 'UNKNOWN: a promise is neither awaited nor returned when its statement ends (orders.ts:2)' },
    { name: 'two updates beside each other', body: 'for (const task of await tasks.where(every)) await Promise.all([tasks.update(task.id, { done: 0 }), tasks.update(task.id, { total: 0 })]);', verdict: 'UNKNOWN: one element of "Promise.all" changes something that is older than itself, and another element can see that (orders.ts:2)' },
    { name: 'the clock', body: 'for (const task of await tasks.where(every)) if (Date.now() > 5) await tasks.update(task.id, { done: 0 });', verdict: 'UNKNOWN: a loop over rows asks for a value that changes each time, and the check runs it once for all rows (orders.ts:2)' },
    { name: 'a property as the target', body: 'const seen = { last: null }; for (seen.last of await tasks.where(every)); if (seen.last === null) await tasks.insert(wrong);', verdict: older(LIST) },
    { name: 'an object that a helper gets', body: 'const seen = { count: 0 }; const add = (to) => { to.count += 1; }; for (const _task of await tasks.where(every)) add(seen); if (seen.count > 1) await tasks.insert(wrong);', verdict: older(LIST) },
    { name: 'a set', body: 'const seen = new Set(); for (const task of await tasks.where(every)) seen.add(1); if (seen.size === 0) await tasks.insert(wrong);', verdict: older(LIST) },
    { name: 'what another turn made', body: 'let read; for (const task of await tasks.where(every)) { let n = 0; if (task.done > 5) read = () => { n += 1; }; }', verdict: older('the variable "read"') },
    { name: 'a throw that the app catches around the loop', body: "try { for (const task of await tasks.where(every)) throw new Error('first'); } catch {} await tasks.insert(wrong);", verdict: EARLY },
  ],
  ({ name, body, verdict }) =>
    test(`interpreter: the body of a loop over rows: ${name}`, async () => {
      assert.equal(await verdictOf(body), verdict);
    }),
);
