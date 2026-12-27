import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { takeCensus } from './census/census.ts';
import { calls } from './census/snippets/calls.ts';
import { operators } from './census/snippets/operators.ts';
import { outsideState } from './census/snippets/outside-state.ts';
import { propertyReads } from './census/snippets/property-reads.ts';
import { rewriterBugs } from './census/snippets/rewriter-bugs.ts';
import { statements } from './census/snippets/statements.ts';
import { timeAndEnvironment } from './census/snippets/time-and-environment.ts';

// A construct is SILENT when the checker follows it without a word and a plain run gives a result that no symbolic path can give.
// The message of a failure names each such construct, its kind of value, and the first wrong result.
void test.each(
  [
    { group: 'statements', snippets: statements },
    { group: 'operators', snippets: operators },
    { group: 'calls', snippets: calls },
    { group: 'property reads', snippets: propertyReads },
    { group: 'state outside the handler', snippets: outsideState },
    { group: 'time, randomness and environment', snippets: timeAndEnvironment },
    { group: 'bugs of the rewriter', snippets: rewriterBugs },
  ],
  ({ group, snippets }) =>
    test(`census: no construct of the group "${group}" is SILENT`, { todo: '#11514' }, async () => {
      const census = await takeCensus(snippets);

      assert.equal(census.wrong.length, 0, census.describe());
    }),
);
