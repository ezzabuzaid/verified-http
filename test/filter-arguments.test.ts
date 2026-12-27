import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';
import { database, integer, table } from '../src/index.ts';
import { SqliteDatabase } from '../src/store/sqlite-database.ts';

void test('a filter that takes more than the row gives the same in the check and in a real request', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/filter-arguments.ts'), 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = Object.fromEntries(result.routes.map((route) => [route.path, route.findings.map((finding) => finding.label).join()]));
  assert.deepEqual(verdicts, { '/tasks': 'PROVED', '/right/default-place': 'PROVED', '/right/arguments': 'PROVED', '/right/rest-where': 'PROVED' });
  assert.deepEqual(result.provedButBroken, []);
});

void test.each([{ name: 'where' }, { name: 'some' }, { name: 'every' }] as const, ({ name }) =>
  test(`the real store gives the row alone to the callback of ${name}()`, async () => {
    const store = new SqliteDatabase(database({ notes: table({ size: integer({ min: 0, max: 10 }) }) }));
    const notes = store.begin().tables['notes'];
    const view = store.view()['notes'];
    assert.ok(notes && view);
    await notes.insert({ size: 3 });
    const given: unknown[][] = [];
    const callback = (...all: unknown[]): boolean => given.push(all) > 0;

    if (name === 'every') view.every(callback);
    else await notes[name](callback);
    if (name === 'some') view.some(callback);

    const row = { id: 1, size: 3 };
    assert.deepEqual(given, name === 'some' ? [[row], [row]] : [[row]]);
  }),
);
