import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';

const file = join(import.meta.dirname, 'apps/hidden-bugs.ts');

// The routes below are only worth something when the checker finds their bug as soon as nothing hides it.
void test('hidden bugs: the bug with nothing before it is found', async () => {
  const check = new AppCheck(file, 2);

  const result = await check.check();

  const labels = result.routes.find((route) => route.path === '/bug')?.findings.map((finding) => finding.label);
  assert.deepEqual(labels, ['VIOLATED']);
});

// Each route has the same bug, so PROVED is wrong. Today the checker says PROVED for all fifteen.
void test.each(
  [
    { construct: 'a method of a text', path: '/behind-text-method' },
    { construct: 'a method of a number', path: '/behind-number-method' },
    { construct: 'the spread of a text', path: '/behind-spread-text' },
    { construct: 'structuredClone', path: '/behind-structured-clone' },
    { construct: 'filter', path: '/behind-filter' },
    { construct: 'some', path: '/behind-some' },
    { construct: '||=', path: '/behind-or-assign' },
    { construct: 'Number.isInteger', path: '/behind-is-integer' },
    { construct: 'toString', path: '/behind-to-string' },
    { construct: 'the spread of an object', path: '/behind-object-spread' },
    { construct: 'instanceof', path: '/behind-instanceof' },
    { construct: 'a zod schema in the handler', path: '/behind-zod' },
    { construct: 'another name for Date', path: '/behind-date-alias' },
    { construct: 'performance.now', path: '/behind-performance-now' },
    { construct: 'a parameter with the name $', path: '/behind-dollar-parameter' },
  ],
  ({ construct, path }) =>
    test(`hidden bugs: the bug behind ${construct} is not called PROVED`, { todo: '#11514' }, async () => {
      const check = new AppCheck(file, 2);

      const result = await check.check();

      const labels = result.routes.find((route) => route.path === path)?.findings.map((finding) => finding.label);
      assert.equal(labels?.length, 1);
      assert.notEqual(labels[0], 'PROVED');
    }),
);
