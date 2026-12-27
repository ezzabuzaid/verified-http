import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { expectations } from './census/expectations.ts';
import { groups } from './census/groups.ts';

// No construct of these groups is SILENT. The other groups still have some.
const done = new Set(['bugs of the rewriter']);

// A construct is SILENT when the checker follows it without a word and a plain run gives a result that no symbolic path can give.
// The message of a failure names each such construct, its kind of value, and the first wrong result.
void test.each(groups, async (group) => {
  void test(`census: no construct of the group "${group.name}" is SILENT`, { todo: done.has(group.name) ? false : '#11514' }, async () => {
    const census = await group.census();

    assert.equal(census.wrong.length, 0, census.describe());
  });

  // The pairs that are right today stay right, and each other change of an outcome is a change of a file that a person sees.
  await test(`census: the outcomes of the group "${group.name}" are the expected ones`, async () => {
    const differences = await expectations.differences(group.file, await group.census());

    assert.equal(differences, '', differences);
  });
});
