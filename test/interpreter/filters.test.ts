import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { verdictOf } from './stores.ts';

const only = (act: string): string => `UNKNOWN: a filter must only compute, because the check runs it once for all rows, but it ${act} (orders.ts:2)`;
const right = (operator: string, act: string): string =>
  `UNKNOWN: the right side of "${operator}" in a condition for all rows must only compute, because the check runs it also for the rows where JavaScript does not, but it ${act} (orders.ts:2)`;
const SEEN = 'the variable "seen"';
const INSERT = 'if (!seen) await tasks.insert({ total: 0, done: 1 });';
const QUIETLY = 'const quietly = (work) => { void work.catch(() => undefined); };';

// The routes of test/apps/filter-writes.ts and filter-effects.ts that the interpreter reads. On an empty table JavaScript never runs the filter, so a real request breaks each `/bug/` route.
void test.each(
  [
    { path: '/bug/counter', body: 'let rows = 0; await tasks.some((row) => { rows += 1; return row.done > 1_000; }); if (rows !== 1) await tasks.insert(wrong);', verdict: only('changes the variable "rows"') },
    { path: '/bug/step', body: 'let rows = 0; await tasks.some((row) => { rows++; return row.done > 1_000; }); if (rows !== 1) await tasks.insert(wrong);', verdict: only('changes the variable "rows"') },
    { path: '/bug/logical', body: `let seen; await tasks.some((row) => { seen ??= true; return row.done > 0; }); ${INSERT}`, verdict: only(`changes ${SEEN}`) },
    { path: '/bug/pattern', body: `let seen = false; await tasks.some((row) => { [{ seen }] = [{ seen: true }]; return row.done > 0; }); ${INSERT}`, verdict: only(`changes ${SEEN}`) },
    { path: '/bug/pattern-with-a-default', body: `let seen = false; const nothing = []; await tasks.some((row) => { [seen = true] = nothing; return row.done > 0; }); ${INSERT}`, verdict: only(`changes ${SEEN}`) },
    { path: '/bug/loop-variable', body: `let seen = false; await tasks.some((row) => { for (seen of [true]); return row.done > 0; }); ${INSERT}`, verdict: only(`changes ${SEEN}`) },
    { path: '/bug/loop-key', body: "let seen = ''; await tasks.some((row) => { for (seen in { yes: true }); return row.done > 0; }); if (seen === '') await tasks.insert(wrong);", verdict: only(`changes ${SEEN}`) },
    { path: '/bug/property', body: 'const note = { seen: false }; await tasks.some((row) => { note.seen = true; return row.done > 0; }); if (!note.seen) await tasks.insert(wrong);', verdict: only('changes a list or an object') },
    { path: '/bug/element', body: 'const counts = [0]; await tasks.some((row) => { counts[0]! += 1; return row.done > 0; }); if (counts[0] === 0) await tasks.insert(wrong);', verdict: only('changes a list or an object') },
    { path: '/bug/delete', body: 'const open = { door: true }; await tasks.some((row) => { delete open.door; return row.done > 0; }); if (open.door) await tasks.insert(wrong);', verdict: only('changes a list or an object') },
    { path: '/bug/helper', body: `let seen = false; function note() { seen = true; } await tasks.some((row) => { note(); return row.done > 0; }); ${INSERT}`, verdict: only(`changes ${SEEN}`) },
    { path: '/bug/caught', body: `let seen = false; await tasks.some((row) => { try { seen = true; } catch { return true; } return row.done > 0; }); ${INSERT}`, verdict: only(`changes ${SEEN}`) },
    { path: '/bug/where', body: `let seen = false; const rows = await tasks.where((row) => { seen = true; return row.done > 0; }); for (const row of rows) await tasks.update(row.id, { done: 0 }); ${INSERT}`, verdict: only(`changes ${SEEN}`) },
    { path: '/bug/insert', body: `${QUIETLY} await notes.some((row) => { quietly(tasks.insert({ total: 0, done: 1 })); return row.size > 0; });`, verdict: only('calls insert() of a table') },
    { path: '/bug/update', body: `${QUIETLY} const task = await tasks.insert({ total: 0, done: 0 }); await notes.some((row) => { quietly(tasks.update(task.id, { done: 1 })); return row.size > 0; });`, verdict: only('calls update() of a table') },
    { path: '/bug/table-delete', body: `${QUIETLY} await notes.some((row) => { quietly(tasks.delete(1)); return row.size > 0; });`, verdict: only('calls delete() of a table') },
    {
      path: '/bug/update-in-a-loop',
      body: 'for (const task of await tasks.where((each) => each.total === 0)) { const repair = async () => { try { await tasks.update(task.id, { done: 0 }); } catch {} }; await tasks.update(task.id, { done: 1 }); await notes.some((row) => Boolean(repair()) && row.size > 0); }',
      verdict: only('calls an async function'),
    },
    { path: '/bug/push', body: 'const seen = []; await tasks.some((row) => { seen.push(row.id); return row.done > 0; }); if (seen.length === 0) await tasks.insert(wrong);', verdict: only('changes a list or an object') },
    { path: 'filter-effects.ts /and', body: `let seen = false; await tasks.some((row) => row.done > 0 && (seen = true)); ${INSERT}`, verdict: right('&&', `changes ${SEEN}`) },
    { path: 'filter-effects.ts /or', body: 'let seen = 0; await tasks.some((row) => row.done > 0 || seen++ > 5); if (seen === 0) await tasks.insert(wrong);', verdict: right('||', `changes ${SEEN}`) },
    { path: 'filter-effects.ts /delete', body: 'const open = { door: true }; await tasks.some((row) => row.done > 0 && delete open.door); if (open.door) await tasks.insert(wrong);', verdict: right('&&', 'changes a list or an object') },
    { path: 'filter-effects.ts /function', body: `let seen = false; await tasks.some((row) => row.done > 0 && (() => (seen = true))()); ${INSERT}`, verdict: right('&&', `changes ${SEEN}`) },
    { path: 'filter-effects.ts /next-line', body: `let seen = false; const note = () => seen = true; await tasks.some((row) => note() && row.done > 0); ${INSERT}`, verdict: only(`changes ${SEEN}`) },
    { path: 'filter-effects.ts /pure-helper', body: 'const isBig = (size) => size > 5; await tasks.some((row) => row.done > 0 && isBig(row.done));', verdict: 'PROVED' },
  ],
  ({ path, body, verdict }) =>
    test(`interpreter: a filter that does more than compute is refused: ${path}`, async () => {
      assert.equal(await verdictOf(body), verdict);
    }),
);

void test.each(
  [
    { path: '/right/local', body: 'for (const task of await tasks.where((row) => { const limit = row.total - 1; return row.done <= limit; })) await tasks.update(task.id, { done: task.done + 1 });', verdict: 'PROVED' },
    {
      path: '/right/local-that-changes',
      body: 'for (const task of await tasks.where((row) => { let ok = row.done < row.total; ok = ok && row.total > 0; let steps = 0; for (steps = 0; steps < 3; steps++); let last = 0; for (last of [1, 2]) steps += last; [last] = [steps]; return ok; })) await tasks.update(task.id, { done: task.done + 1 });',
      verdict: 'PROVED',
    },
    { path: '/right/pure-helper', body: 'const isOpen = (task) => { let ok = task.total > 0; ok = ok && task.done < task.total; return ok; }; for (const task of await tasks.where((row) => isOpen(row))) await tasks.update(task.id, { done: task.done + 1 });', verdict: 'PROVED' },
    {
      path: '/right/handler',
      body: 'let calls = 0; const note = { total: 0, extra: 1 }; const sizes = [1, 2].filter((size) => { calls += 1; return size > 1; }); [1].some(() => (note.total = calls)); delete note.extra; [calls = 5] = sizes; if (note.extra === undefined && note.total === 2 && calls === 2) await tasks.insert({ total: 2, done: calls });',
      verdict: 'PROVED',
    },
    { path: '/right/handler-bug', body: 'let calls = 0; [1, 2].forEach(() => (calls += 1)); await tasks.insert({ total: 1, done: calls });', verdict: 'VIOLATED' },
    // test/apps/one-condition.ts
    { path: '/filter-and', body: 'const isOpen = (task) => task.done < task.total; for (const task of await tasks.where((each) => each.total > 0 && isOpen(each))) await tasks.update(task.id, { done: task.done + 1 });', verdict: 'PROVED' },
    { path: '/filter-or', body: 'const isOpen = (task) => task.done < task.total; for (const task of await tasks.where((each) => each.total < 0 || isOpen(each))) await tasks.update(task.id, { done: task.done + 1 });', verdict: 'PROVED' },
    { path: '/filter-or-buggy', body: 'const isOpen = (task) => task.done < task.total; for (const task of await tasks.where((each) => each.total > 0 || isOpen(each))) await tasks.update(task.id, { done: task.done + 1 });', verdict: 'VIOLATED' },
  ],
  ({ path, body, verdict }) =>
    test(`interpreter: a filter that changes only its own variables is followed: ${path}`, async () => {
      assert.equal(await verdictOf(body), verdict);
    }),
);

const FAILS = "const fail = () => { throw new Error('no'); };";

void test.each(
  [
    { name: 'an if', body: 'await tasks.some((row) => { if (row.done > 0) return true; return false; });', verdict: 'UNKNOWN: a filter must be a plain condition, without "if", "? :" or a write behind "&&" or "||"' },
    { name: 'a right side that throws', body: `${FAILS} await tasks.some((row) => row.done > 0 && fail()); await tasks.insert(wrong);`, verdict: right('&&', 'ends with an error (Error: no)') },
    // A failed read in the right side is caught by the filter, and JavaScript takes the other way for a row whose left side is false.
    { name: 'a right side that throws inside a try', body: `${FAILS} await tasks.some((row) => { try { return row.done > 0 && fail(); } catch { return true; } });`, verdict: right('&&', 'ends with an error (Error: no)') },
    { name: 'a right side that is no condition', body: 'await tasks.some((row) => row.done > 0 && row.total);', verdict: 'UNKNOWN: the right side of "&&" in a condition for all rows is no condition, but an unknown whole number (orders.ts:2)' },
    { name: 'a write of the right side to a variable of the filter', body: 'await tasks.some((row) => { let n = 0; const isOpen = row.done > 0 && (n = 1) === 1; return isOpen && n === 1; });', verdict: right('&&', 'changes the variable "n"') },
    { name: 'a write of the right side to its own variable', body: 'const two = () => { let n = 1; n += 1; return n === 2; }; for (const task of await tasks.where((row) => row.total === 0 && two())) await tasks.update(task.id, { done: 0 });', verdict: 'PROVED' },
    { name: 'an async filter', body: 'await tasks.some(async (row) => row.done > 0);', verdict: only('calls an async function') },
    { name: 'a read of a table', body: 'await tasks.some((row) => { notes.count(); return true; });', verdict: only('calls count() of a table') },
    { name: 'a loop over older rows', body: 'const rows = await notes.where(() => true); await tasks.some((row) => { for (const note of rows); return true; }); let n = 0; for (const note of rows) n = 1;', verdict: only('changes the rows of where() by reading them') },
    { name: 'a step of an older iterator', body: 'const once = [1].values(); await tasks.some((row) => [...once].length === 1); if ([...once].length === 1) await tasks.insert(wrong);', verdict: only('changes a list or an object') },
    { name: 'the clock', body: 'await tasks.some((row) => row.done > Date.now());', verdict: 'UNKNOWN: a filter asks for a value that changes each time, and the check runs it once for all rows (orders.ts:2)' },
    { name: 'a number as its answer', body: 'await tasks.some((row) => row.done);', verdict: 'UNKNOWN: a filter or an invariant must give true or false, but it gave a SymbolicInteger' },
    { name: 'the names of a row', body: 'await tasks.some((row) => Object.keys(row).length > 0);', verdict: 'UNKNOWN: the interpreter does not call Object.keys with a value of the request or of a row (orders.ts:2)' },
    { name: 'the place of a row', body: 'await tasks.some((row, index) => index === undefined); await tasks.insert(wrong);', verdict: 'UNKNOWN: the callback of some() takes more than the row, and the interpreter does not know the place of a row (orders.ts:2)' },
    { name: 'a function of JavaScript', body: 'await tasks.some(Boolean);', verdict: 'UNKNOWN: the interpreter follows some() only with a function of the app, and it gets a function (orders.ts:2)' },
    { name: 'a sum that must stay exact', body: 'await tasks.some((row) => row.done + 9_007_199_254_740_991 > 0);', verdict: 'UNKNOWN: the checker cannot show that ' },
  ],
  ({ name, body, verdict }) =>
    test(`interpreter: what a filter may do: ${name}`, async () => {
      const found = await verdictOf(body);

      assert.equal(found.slice(0, verdict.length), verdict);
    }),
);

const invariantOnly = (act: string): string => `an invariant must only compute, because the check runs it once for all rows, but it ${act} (invariants.ts:2)`;

// An invariant that the check cannot read makes each route UNKNOWN that this invariant judges.
void test.each(
  [
    { invariant: '(db) => db.tasks.every((task) => task.done >= 0 && isFine(task))', verdict: 'VIOLATED' },
    { invariant: '(db) => db.tasks.every((task) => task.total > 0 || isFine(task)) && db.notes.every((note) => note.size <= 1_000)', verdict: 'VIOLATED' },
    { invariant: '(db) => db.tasks.every((task) => task.done <= 1)', verdict: 'PROVED' },
    { invariant: '(db) => !db.tasks.has(0)', verdict: 'PROVED' },
    { invariant: '(db) => db.tasks.sum("done") >= 0', verdict: 'PROVED' },
    { invariant: '(db) => db.tasks.count() < 5', verdict: 'VIOLATED' },
    { invariant: '(db) => { let n = 0; for (const each of [1, 2]) n += each; return db.tasks.every((task) => task.done < n); }', verdict: 'PROVED' },
    { invariant: '(db) => { let rows = 0; db.tasks.every((task) => { rows += 1; return true; }); return rows < 2; }', verdict: `UNKNOWN: ${invariantOnly('changes the variable "rows"')}` },
    { invariant: '(db) => { let rows = 0; db.tasks.some((task) => { rows += 1; return true; }); return rows < 2; }', verdict: `UNKNOWN: ${invariantOnly('changes the variable "rows"')}` },
    { invariant: '(db) => db.tasks.every(async (task) => true)', verdict: `UNKNOWN: ${invariantOnly('calls an async function')}` },
    { invariant: "(db) => { throw new Error('no'); }", verdict: `UNKNOWN: ${invariantOnly('ends with an error (Error: no)')}` },
    { invariant: '(db) => { for (;;); }', verdict: 'UNKNOWN: an invariant took more than 1000 calls and turns of a loop' },
    { invariant: '(db) => db.tasks.every((task) => { if (task.done > 1) return false; return true; })', verdict: 'UNKNOWN: an invariant must be a plain condition' },
  ],
  ({ invariant, verdict }) =>
    test(`interpreter: the invariant ${invariant}`, async () => {
      const source = invariant.replaceAll('isFine(task)', '((each) => each.done <= each.total)(task)');

      const found = await verdictOf('await tasks.insert({ total: 0, done: 1 });', source);

      assert.equal(found.slice(0, verdict.length), verdict);
    }),
);
