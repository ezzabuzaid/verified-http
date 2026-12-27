import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

void test('an error in an app that the file makes itself is seen, however the app gets its error handler and however it is called', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/sub-apps.ts'), 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.map((route) => [route.path, ...route.findings.map((finding) => (finding.label === 'UNKNOWN' ? finding.reason.replace(/^.*?(?=\()/, 'UNKNOWN ') : finding.label))]);
  const unknown = "UNKNOWN (TypeError: Cannot read properties of undefined (reading 'toFixed'))";
  assert.deepEqual(verdicts, [
    ['/tasks', 'PROVED'],
    ['/bracket/uses-what-the-checker-lacks', unknown],
    ['/taken/uses-what-the-checker-lacks', unknown],
    ['/based/uses-what-the-checker-lacks', unknown],
    ['/subclass/uses-what-the-checker-lacks', unknown],
    ['/fetched/uses-what-the-checker-lacks', unknown],
    ['/fetched/throws', 'PROVED'],
    ['/fetched/answers', 'VIOLATED'],
    ['/based-fetched/uses-what-the-checker-lacks', unknown],
    ['/mounted/*', 'PROVED'],
    ['/mounted/uses-what-the-checker-lacks', unknown],
    ['/factory/uses-what-the-checker-lacks', unknown],
    ['/above/below/throws', 'VIOLATED'],
    ['/above/below-based/throws', 'VIOLATED'],
  ]);
  assert.deepEqual(result.provedButBroken, []);
  assert.deepEqual(result.model.differences, []);
});

void test('a file whose app does not come from defineApp gets no verdict, and the reason says what to export', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/bare-hono.ts'), 1);

  const ended = check.check();

  await assert.rejects(ended, {
    message: 'the export "app" is not an app that defineApp made, so the checker cannot see its errors. Export the app that defineApp(schema) gives, and add any other Hono app to it with app.route()',
  });
});

void test('a file that writes the error handler of an app past onError gets no verdict, and the reason says what to use', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/writes-error-handler.ts'), 1);

  const ended = check.check();

  await assert.rejects(ended, {
    message:
      'code of the app that belongs to no route met something that the checker cannot follow, and any route can depend on it: a write of "errorHandler" of a Hono app, which is private. Use onError() (writes-error-handler.ts:15)',
  });
});
