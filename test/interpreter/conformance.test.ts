import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { suite, test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../../src/check/app-check.ts';
import { InterruptedCheck } from '../../src/check/check-result.ts';
import { conformanceApps, executorFaults, expectationPath, expectedLines, measure, unexplained } from './conformance.ts';

// One app alone: `node --test --test-name-pattern="labels of shop.ts" test/interpreter/conformance.test.ts`.
void suite('conformance', { concurrency: 4 }, () => {
  void test.each([...conformanceApps], (app) =>
    test(`conformance: the labels of ${app.name} are the expected ones. To accept a change that is wanted: node test/interpreter/accept-apps.ts ${app.name}`, async () => {
      const measured = await measure(app);

      assert.equal(measured.toText(), await readFile(expectationPath(app), 'utf8'));
    }),
  );
});

void test.each([...conformanceApps], (app) =>
  test(`conformance: no verdict of the interpreter for ${app.name} contradicts one of the executor`, async () => {
    const lines = await expectedLines(app);

    assert.ok(lines.length > 0);
    assert.deepEqual(unexplained(app, lines), []);
  }),
);

// Without this a fault of the interpreter could hide in the list.
void test.each([...executorFaults], ([name, places]) =>
  test(`conformance: real requests break what the executor calls PROVED in ${name}: ${places.join('; ')}`, async () => {
    const app = conformanceApps.find((each) => each.name === name);
    assert.ok(app);

    const result = await new AppCheck(app.file, 2).check();

    assert.ok(!(result instanceof InterruptedCheck));
    // The check names a route without its method.
    const broken = result.provedButBroken.map((place) => `POST ${place}`);
    assert.deepEqual(places.filter((place) => !broken.includes(place)), []);
  }),
);
