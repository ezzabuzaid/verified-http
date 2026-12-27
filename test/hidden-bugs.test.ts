import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

const file = join(import.meta.dirname, 'apps/hidden-bugs.ts');

void test('hidden bugs: a parameter with the name $ does not hide the checker, so the bug behind it is found', async () => {
  const check = new AppCheck(file, 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const labels = result.routes.find((route) => route.path === '/behind-dollar-parameter')?.findings.map((finding) => finding.label);
  assert.deepEqual(labels, ['VIOLATED']);
});

// The routes below are only worth something when the checker finds their bug as soon as nothing hides it.
void test('hidden bugs: the bug with nothing before it is found', async () => {
  const check = new AppCheck(file, 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const labels = result.routes.find((route) => route.path === '/bug')?.findings.map((finding) => finding.label);
  assert.deepEqual(labels, ['VIOLATED']);
});

// Each route below has the same bug, so PROVED is wrong.
// UNKNOWN is right only when its reason names the construct: a step limit or a refusal of something else says nothing about it.
void test.each(
  [
    { construct: 'a method of a text', path: '/behind-text-method', named: /toUpperCase/ },
    { construct: 'a method of a number', path: '/behind-number-method', named: /toFixed/ },
    { construct: 'structuredClone', path: '/behind-structured-clone', named: /structuredClone/ },
    // The checker says "a filter must be …" about a filter of the store, and "some row" about a table.
    { construct: 'filter', path: '/behind-filter', named: /(?<!\ba )\bfilter\b/ },
    { construct: 'some', path: '/behind-some', named: /\bsome\b(?! row)/ },
    { construct: 'Number.isInteger', path: '/behind-is-integer', named: /isInteger/ },
    { construct: 'toString', path: '/behind-to-string', named: /toString/ },
    { construct: 'a zod schema in the handler', path: '/behind-zod', named: /safeParse|\bzod\b/ },
    { construct: 'another name for Date', path: '/behind-date-alias', named: /\bDate\b/ },
    { construct: 'performance.now', path: '/behind-performance-now', named: /performance/ },
  ],
  ({ construct, path, named }) =>
    test(`hidden bugs: the bug behind ${construct} is found, or the refusal names it`, async () => {
      const check = new AppCheck(file, 2);

      const result = await check.check();

      assert.ok(!(result instanceof InterruptedCheck));
      const verdicts = result.routes.find((route) => route.path === path)?.findings.map((finding) => (finding.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding.label));
      assert.equal(verdicts?.length, 1);
      assert.match(verdicts[0] ?? '', new RegExp(`^VIOLATED$|^UNKNOWN: .*(${named.source})`, named.flags));
    }),
);

// The checker does not pass these yet: it says PROVED, or its reason does not name the construct.
void test.each(
  [
    { construct: 'the spread of a text', path: '/behind-spread-text', named: /spread|\.\.\./i },
    { construct: '||=', path: '/behind-or-assign', named: /\|\|/ },
    { construct: 'the spread of an object', path: '/behind-object-spread', named: /spread|\.\.\./i },
    { construct: 'instanceof', path: '/behind-instanceof', named: /instanceof/ },
  ],
  ({ construct, path, named }) =>
    test(`hidden bugs: the bug behind ${construct} is found, or the refusal names it`, { todo: '#11514' }, async () => {
      const check = new AppCheck(file, 2);

      const result = await check.check();

      assert.ok(!(result instanceof InterruptedCheck));
      const verdicts = result.routes.find((route) => route.path === path)?.findings.map((finding) => (finding.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding.label));
      assert.equal(verdicts?.length, 1);
      assert.match(verdicts[0] ?? '', new RegExp(`^VIOLATED$|^UNKNOWN: .*(${named.source})`, named.flags));
    }),
);
