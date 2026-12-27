import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { executorCensus, interpreterCensus } from './census/census-side.ts';
import { groups } from './census/groups.ts';
import { Differences } from './compare/differences.ts';
import { labelCensus } from './compare/labels.ts';

// No construct of these groups is SILENT. The other groups still have some.
const done = new Set(['bugs of the rewriter']);

// A construct is SILENT when the checker follows it without a word and a plain run gives a result that no symbolic path can give.
// The message of a failure names each such construct, its kind of value, and the first wrong result.
void test.each(groups, async (group) => {
  void test(`census: no construct of the group "${group.name}" is SILENT`, { todo: done.has(group.name) ? false : '#11514' }, async () => {
    const census = await group.census(executorCensus);

    assert.equal(census.wrong.length, 0, census.describe());
  });

  // The pairs that are right today stay right, and each other change of an outcome is a change of a file that a person sees.
  await test(`census: the outcomes of the group "${group.name}" are the expected ones`, async () => {
    const differences = await executorCensus.expectations.differences(group.file, await group.census(executorCensus));

    assert.equal(differences, '', differences);
  });

  // The interpreter refuses what it does not know, so it has no todo here: a wrong pair is a fault of its reader.
  await test(`census of the interpreter: no construct of the group "${group.name}" is SILENT`, async () => {
    const census = await group.census(interpreterCensus);

    assert.equal(census.wrong.length, 0, census.describe());
  });

  await test(`census of the interpreter: the outcomes of the group "${group.name}" are the expected ones`, async () => {
    const differences = await interpreterCensus.expectations.differences(group.file, await group.census(interpreterCensus));

    assert.equal(differences, '', differences);
  });

  // The interpreter may follow a pair that the executor refuses, because the judge checks the result of each pair that is FOLLOWED.
  await test(`census of the interpreter: it is never looser than the executor in the group "${group.name}", and never contradicts it`, async () => {
    const first = labelCensus(group.name, await group.census(executorCensus));
    const second = labelCensus(group.name, await group.census(interpreterCensus));

    const { looser, contradicting } = new Differences([first], [second]);

    assert.deepEqual([...looser, ...contradicting].map((difference) => difference.describe()), []);
  });
});
