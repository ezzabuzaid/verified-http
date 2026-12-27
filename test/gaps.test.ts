import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

// Each route has a real bug, so PROVED is wrong.
void test.each(['/behind-boolean', '/behind-set', '/behind-includes'], (path) =>
  test(`gaps: the bug of ${path} is not called PROVED`, async () => {
    const check = new AppCheck(join(import.meta.dirname, '../examples/gaps.ts'), 3);

    const result = await check.check();

    assert.ok(!(result instanceof InterruptedCheck));
    const labels = result.routes.find((route) => route.path === path)?.findings.map((finding) => finding.label);
    assert.equal(labels?.length, 1);
    assert.notEqual(labels[0], 'PROVED');
  }),
);

// Today the checker says PROVED for these three.
void test.each(['/behind-switch', '/behind-typeof', '/behind-module-state'], (path) =>
  test(`gaps: the bug of ${path} is not called PROVED`, { todo: '#11514' }, async () => {
    const check = new AppCheck(join(import.meta.dirname, '../examples/gaps.ts'), 3);

    const result = await check.check();

    assert.ok(!(result instanceof InterruptedCheck));
    const labels = result.routes.find((route) => route.path === path)?.findings.map((finding) => finding.label);
    assert.equal(labels?.length, 1);
    assert.notEqual(labels[0], 'PROVED');
  }),
);
