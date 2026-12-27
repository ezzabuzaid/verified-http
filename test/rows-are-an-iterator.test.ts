import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

const FILE = 'rows-are-an-iterator.ts';

void test('the rows of where() look like the iterator of a real request, and a function of the iterator is not followed', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps', FILE), 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.map((route) => [route.path, route.findings.map((finding) => (finding.label === 'UNKNOWN' ? finding.reason : finding.label)).join()] as const);
  const looks = verdicts.filter(([path]) => path.startsWith('/bug/') && path !== '/bug/own-next');
  assert.deepEqual(looks.filter(([, verdict]) => verdict !== 'VIOLATED'), []);
  const calls = verdicts.filter(([path]) => path.startsWith('/call/'));
  // The names of `Iterator.prototype` that are functions, and `next`. A newer Node.js can have more.
  const names = Reflect.ownKeys(Iterator.prototype).filter((name) => name !== 'constructor' && name !== Symbol.toStringTag);
  for (const name of ['next', ...names]) {
    assert.ok(calls.some(([path]) => path === `/call/${String(name)}`), `no route calls ${String(name)}`);
    assert.ok(looks.some(([path]) => path === `/bug/has-${String(name)}`), `no route looks at ${String(name)}`);
  }
  const unfollowed = /^the call of rows.*: the checker has no model for it$|^read the rows of where\(\) with a for…of loop$/;
  assert.deepEqual(calls.filter(([, verdict]) => !unfollowed.test(verdict)), []);
  assert.equal(Object.fromEntries(verdicts)['/bug/own-next'], 'the app changed the rows of where(), and a loop over them can then give anything');
  assert.deepEqual(result.provedButBroken, []);
});
