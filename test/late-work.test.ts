import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

const file = join(import.meta.dirname, 'apps/late-work.ts');
const late = 'the handler went on working after it answered: it used';

// The store of a real host is closed when the handler answers, so a late write is refused there.
void test.each(
  [
    { work: 'a late write, some promise jobs after the answer', path: '/pay/late-write', verdict: `UNKNOWN: ${late} update() of the table "carts"` },
    { work: 'a late read', path: '/late-read', verdict: `UNKNOWN: ${late} count() of the table "carts"` },
    { work: 'a late decision', path: '/late-decision', verdict: `UNKNOWN: ${late} a value of the request or of a row` },
    { work: 'a loop over rows that is not at its end', path: '/unfinished-loop', verdict: 'UNKNOWN: the handler answered before its loop over the rows of a table ended' },
    { work: 'late work that uses nothing of the run', path: '/late-nothing', verdict: 'PROVED' },
    { work: 'the same write, awaited', path: '/pay/awaited', verdict: 'PROVED' },
  ],
  ({ work, path, verdict }) =>
    test(`work after the answer: ${work} makes the route ${verdict}`, async () => {
      const check = new AppCheck(file, 1);

      const result = await check.check();

      assert.ok(!(result instanceof InterruptedCheck));
      const verdicts = result.routes.find((route) => route.path === path)?.findings.map((finding) => (finding.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding.label));
      assert.deepEqual(verdicts, [verdict, verdict]);
    }),
);

// A timer never ends before the handler is judged, so the answer is about the store as the handler left it. It does not matter when the timer ends.
void test.each([{ path: '/pay/late-write-after-5-ms' }, { path: '/pay/late-write-after-15-ms' }], ({ path }) =>
  test(`work after the answer: ${path} is VIOLATED, because the late write never counts`, async () => {
    const check = new AppCheck(file, 2);

    const result = await check.check();

    assert.ok(!(result instanceof InterruptedCheck));
    const route = result.routes.find((each) => each.path === path);
    assert.deepEqual(route?.findings.map((finding) => finding.label), ['PROVED', 'VIOLATED']);
    assert.deepEqual(result.provedButBroken, []);
  }),
);
