import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { verdictOf } from './stores.ts';

const STOPPED =
  'UNKNOWN: a loop over the rows of the table "tasks" stopped after the store refused a write, and the rows before that one keep their writes, so what the table holds then is not known. Catch the error in the body and let the loop go on';
const EARLY = 'UNKNOWN: a loop over rows stops early: use some() to ask whether a row exists';
const older = (what: string): string =>
  `UNKNOWN: a loop over rows may change only its row and what the body itself made, because the check runs the body once for all rows, but it changes ${what} (orders.ts:2). Use sum() or count() for a total`;
const throwing = (words: string): string => `UNKNOWN: a filter must only compute, because the check runs it once for all rows, but it ends with an error (Error: ${words}) (orders.ts:2)`;
const FAIL = "const fail = () => { throw new Error('no tasks today'); };";

// The routes of test/apps/store-answers.ts. A real request breaks each `/bug/` route.
void test.each(
  [
    { path: '/tasks', body: 'await tasks.insert({ total: 1, done: 1 });', verdict: 'PROVED' },
    { path: '/bug/caught-update', body: 'for (const task of await tasks.where(() => true)) { try { await tasks.update(task.id, { done: 5_000 }); } catch { await tasks.update(task.id, wrong); } }', verdict: 'VIOLATED' },
    { path: '/right/caught-update', body: 'for (const task of await tasks.where(() => true)) { try { await tasks.update(task.id, { total: task.total + 1 }); } catch { await tasks.update(task.id, { done: 0 }); } }', verdict: 'PROVED' },
    { path: '/right/refused-update', body: 'for (const task of await tasks.where(() => true)) { await tasks.update(task.id, { total: 0 }); await tasks.update(task.id, { done: 5_000 }); }', verdict: 'PROVED' },
    { path: '/bug/caught-around-the-loop', body: 'try { for (const task of await tasks.where(() => true)) { await tasks.update(task.id, { total: 0 }); await tasks.update(task.id, { done: 5_000 }); } } catch {}', verdict: STOPPED },
    { path: '/bug/break-after-a-refused-update', body: 'for (const task of await tasks.where(() => true)) { await tasks.update(task.id, { total: 0 }); try { await tasks.update(task.id, { done: 5_000 }); } catch { break; } }', verdict: STOPPED },
    {
      path: '/bug/read-after-a-refused-update',
      body: 'const before = await tasks.get(1); if (!before || before.total === 0) return; try { for (const task of await tasks.where(() => true)) { await tasks.update(task.id, { total: 0 }); await tasks.update(task.id, { done: 5_000 }); } } catch (error) { const after = await tasks.get(1); if (!after || after.total > 0) throw error; }',
      verdict: STOPPED,
    },
    { path: '/bug/deleted-before-the-loop', body: 'const rows = await tasks.where(() => true); await tasks.delete(1); let isMissed = false; for (const task of rows) if (!(await tasks.update(task.id, { done: 0 }))) isMissed = true; if (isMissed) await tasks.insert(wrong);', verdict: older('the variable "isMissed"') },
    { path: '/right/deleted-before-the-loop', body: 'const rows = await tasks.where(() => true); await tasks.delete(1); for (const task of rows) await tasks.update(task.id, { done: 0 });', verdict: 'PROVED' },
    { path: '/right/answer-of-an-update', body: "for (const task of await tasks.where(() => true)) if (!(await tasks.update(task.id, { done: 0 }))) throw new Error('the row is gone');", verdict: 'PROVED' },
    { path: '/bug/some-filter-throws', body: `${FAIL} await tasks.some(() => fail()); await tasks.insert(wrong);`, verdict: throwing('no tasks today') },
    { path: '/bug/where-filter-throws', body: `${FAIL} await tasks.where(() => fail()); await tasks.insert(wrong);`, verdict: throwing('no tasks today') },
    // S53: the executor says PROVED
    { path: '/bug/older-target', body: 'let last; for (last of await tasks.where(() => true)); if (last === undefined) await tasks.insert(wrong);', verdict: older('the variable "last"') },
    {
      path: '/bug/deleted-between-two-loops',
      body: 'const rows = await tasks.where(() => true); for (const task of rows) await tasks.update(task.id, { done: task.done }); await tasks.delete(1); let isMissed = false; for (const task of rows) if (!(await tasks.update(task.id, { done: 0 }))) isMissed = true; if (isMissed) await tasks.insert(wrong);',
      verdict: 'UNKNOWN: the rows of where() are read a second time, and a real request finds none left then: call where() again (orders.ts:2)',
    },
  ],
  ({ path, body, verdict }) =>
    test(`interpreter: what the store answers to one row of a loop and to a filter that throws: ${path}`, async () => {
      assert.equal(await verdictOf(body), verdict);
    }),
);

void test('interpreter: a loop over rows whose target is a "var" is refused by the reader', async () => {
  await assert.rejects(verdictOf('for (var last of await tasks.where(() => true)); if (last === undefined) await tasks.insert(wrong);'), /does not read the declaration/);
});

/** A body that writes 5,000 to each row, and then does something with the error. */
const refused = (caught: string, before = ''): string => `for (const task of await tasks.where(() => true)) { ${before} try { await tasks.update(task.id, { done: 5_000 }); } catch (error) { ${caught} } }`;
const SIZE = "const size = task.done > 3 ? 'large' : 'small';";
const TO_ZERO = 'await tasks.update(task.id, { total: 0 });';

// The routes of test/apps/store-refused-rows.ts. A real request breaks each `/bug/` route. The routes behind `/right/try-around-accepted` are right, and the check does not follow them yet.
void test.each(
  [
    { path: '/bug/rethrow-for-some', body: refused('if (task.done > 3) throw error; await tasks.update(task.id, wrong);'), verdict: 'VIOLATED' },
    { path: '/right/rethrow-for-some', body: refused('if (task.done > 3) throw error; await tasks.update(task.id, { done: 0 });'), verdict: 'PROVED' },
    { path: '/bug/rethrow-for-some-partial', body: refused('if (task.done > 3) throw error;', TO_ZERO), verdict: 'VIOLATED' },
    { path: '/bug/return-for-others', body: refused('if (task.done > 3) return 500; return 200;', TO_ZERO), verdict: STOPPED },
    {
      path: '/bug/throw-after-caught',
      body: "for (const task of await tasks.where(() => true)) { let isRefused = false; try { await tasks.update(task.id, { done: 5_000 }); } catch { isRefused = true; } if (isRefused) { if (task.done > 3) throw new Error('too much'); await tasks.update(task.id, wrong); } }",
      verdict: 'VIOLATED',
    },
    { path: '/bug/flag-on-the-other-side', body: `let isMissed = false; ${refused('if (task.done > 3) throw error; isMissed = true;')} if (isMissed) await tasks.insert(wrong);`, verdict: older('the variable "isMissed"') },
    { path: '/bug/swallow-first', body: refused('if (task.done <= 3) await tasks.update(task.id, wrong); else throw error;'), verdict: 'VIOLATED' },
    { path: '/right/swallow-first', body: refused('if (task.done <= 3) await tasks.update(task.id, { done: 0 }); else throw error;'), verdict: 'PROVED' },
    { path: '/bug/rethrow-at-both-ends', body: refused('if (task.done > 6) throw error; if (task.done < 3) throw error; await tasks.update(task.id, wrong);'), verdict: 'VIOLATED' },
    { path: '/right/rethrow-at-both-ends', body: refused('if (task.done > 6) throw error; if (task.done < 3) throw error; await tasks.update(task.id, { done: 0 });'), verdict: 'PROVED' },
    { path: '/bug/decided-before-the-refusal', body: refused("if (size === 'large') throw error; await tasks.update(task.id, wrong);", SIZE), verdict: 'VIOLATED' },
    { path: '/right/decided-before-the-refusal', body: refused("if (size === 'large') throw error; await tasks.update(task.id, { done: 0 });", SIZE), verdict: 'PROVED' },
    { path: '/bug/refused-again-for-some', body: refused('await tasks.update(task.id, { done: task.done + 995 });', TO_ZERO), verdict: 'VIOLATED' },
    { path: '/right/refused-again-for-some', body: refused('await tasks.update(task.id, { total: task.total + 995 });'), verdict: 'PROVED' },
    {
      path: '/bug/small-row-ends-the-loop',
      body: 'for (const task of await tasks.where(() => true)) { if (task.done > 3) await tasks.update(task.id, { done: 5_000 }); else { await tasks.update(task.id, wrong); return 200; } } return 200;',
      verdict: EARLY,
    },
    {
      path: '/bug/swallow-then-insert',
      body: 'const sweep = async (all) => { for (const task of await all.where(() => true)) { await all.update(task.id, { total: 0 }); await all.update(task.id, { done: 5_000 }); } }; try { await sweep(tasks); } catch {} await tasks.insert(wrong);',
      verdict: STOPPED,
    },
    { path: '/right/try-around-accepted', body: 'try { for (const task of await tasks.where(() => true)) await tasks.update(task.id, { done: task.total }); } catch { return 400; } return 200;', verdict: STOPPED },
    { path: '/right/insert-then-throw', body: "const rows = await tasks.where(() => true); await tasks.insert({ total: 1, done: 1 }); for (const task of rows) if (!(await tasks.update(task.id, { done: 0 }))) throw new Error('gone');", verdict: EARLY },
    { path: '/right/throw-when-gone', body: "const rows = await tasks.where(() => true); await tasks.delete(1); for (const task of rows) if (!(await tasks.update(task.id, { done: 0 }))) throw new Error('gone');", verdict: EARLY },
    { path: '/right/clock-after-the-loop', body: 'try { for (const task of await tasks.where(() => true)) await tasks.update(task.id, { total: task.total + 1 }); } catch { if (Date.now() > 5) return 500; return 503; } return 200;', verdict: STOPPED },
    { path: '/right/swallow-one-write', body: 'try { for (const task of await tasks.where(() => true)) await tasks.update(task.id, { total: task.total + 1 }); } catch {}', verdict: STOPPED },
    { path: '/right/filter-throws-500', body: "return tasks.some(() => { throw new Error('no'); });", verdict: throwing('no') },
  ],
  ({ path, body, verdict }) =>
    test(`interpreter: the refused rows of a loop do not all go on in the same way: ${path}`, async () => {
      assert.equal(await verdictOf(body), verdict);
    }),
);
