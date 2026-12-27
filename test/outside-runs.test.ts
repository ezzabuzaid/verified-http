import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

const run = promisify(execFile);
const root = join(import.meta.dirname, '..');
const refused = 'code of the app that belongs to no route met something that the checker cannot follow, and any route can depend on it';

// A module loads once in a process, so only the first check sees the refusal happen.
void test.each(
  [
    { does: 'catches the refusal of a promise', name: 'module-catches-fetch.ts', reason: `${refused}: the handler uses fetch, which is outside the store (module-catches-fetch.ts:16)` },
    { does: 'catches the refusal of a condition', name: 'module-catches-environment.ts', reason: `${refused}: the handler uses a value from outside the store (module-catches-environment.ts:17)` },
  ],
  ({ does, name, reason }) =>
    test(`a module that ${does} while it loads gets no verdict, and the reason names the line, also in a second check`, async () => {
      const file = join(import.meta.dirname, 'apps', name);

      const first = new AppCheck(file, 1).check();
      await assert.rejects(first, { message: reason });
      const second = new AppCheck(file, 1).check();

      await assert.rejects(second, { message: reason });
    }),
);

// The test wakes the module itself, after a check, so no clock decides when it works.
void test('a module that uses a value of a request after the answer gets no verdict from then on', async () => {
  const file = join(import.meta.dirname, 'apps/kept-job.ts');
  const before = await new AppCheck(file, 1).check();
  const { wake } = await import('./apps/kept-job.ts');
  wake();

  const after = new AppCheck(file, 1).check();

  await assert.rejects(after, { message: `${refused}: code that belongs to no run of a handler used a value of the request or of a row (kept-job.ts:23)` });
  assert.ok(!(before instanceof InterruptedCheck));
  assert.deepEqual(before.routes.flatMap((route) => route.findings.map((finding) => finding.label)), ['PROVED']);
});

void test('a refusal in a worker counts only for the route that woke it, and one in the replay counts for nothing', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/module-in-order.ts'), 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.map((route) => [route.path, ...route.findings.map((finding) => (finding.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding.label))]);
  const outside = 'UNKNOWN: the handler uses fetch, which is outside the store';
  assert.deepEqual(verdicts, [
    ['/notes', 'PROVED'],
    ['/notes/with-a-mail', outside],
    ['/notes/with-a-late-mail', outside],
  ]);
});

// The runner of the tests listens for unhandled rejections too, so these checks run in a process of their own.
void test('work of the module that fails for the first time in the replay ends the check without a verdict', async () => {
  const ended = run(process.execPath, ['src/cli/check.ts', 'test/apps/full-queue.ts', '3'], { cwd: root });

  await assert.rejects(ended, {
    code: 1,
    stdout: '',
    stderr: '\n=== test/apps/full-queue.ts\nERROR: code of the app that belongs to no route failed, and nothing handled the failure (Error: the queue is full). No route has a verdict\n',
  });
});

// The failure also ends the worker, so the jobs of every later request would stay undone.
void test('a job of a route that fails in a worker of the module ends the check without a verdict', async () => {
  const ended = run(process.execPath, ['src/cli/check.ts', 'test/apps/failing-worker.ts', '1'], { cwd: root });

  await assert.rejects(ended, {
    code: 1,
    stdout: '',
    stderr: '\n=== test/apps/failing-worker.ts\nERROR: code of the app that belongs to no route failed, and nothing handled the failure (Error: the job failed). No route has a verdict\n',
  });
});

void test('a check leaves no listener for unhandled rejections in its process', async () => {
  const before = process.listenerCount('unhandledRejection');

  const result = await new AppCheck(join(import.meta.dirname, 'apps/module-in-order.ts'), 1).check();

  assert.ok(!(result instanceof InterruptedCheck));
  assert.equal(process.listenerCount('unhandledRejection'), before);
});

void test('work of a real request that fails in the replay changes no verdict', async () => {
  const { stdout, stderr } = await run(process.execPath, ['src/cli/check.ts', 'test/apps/full-log.ts', '3'], { cwd: root });

  assert.match(stdout, /^POST \/carts +PROVED /m);
  assert.match(stdout, /^POST \/carts\/large +PROVED /m);
  assert.equal(stderr, '');
});

void test('a promise of the process around the check that fails ends the check, and the reason does not blame the app', async () => {
  const { stdout } = await run(process.execPath, ['test/machine/embedding.ts'], { cwd: root });

  assert.equal(
    stdout,
    'AppFailed: a promise failed during the check, and nothing handled the failure (Error: a bug of the process around the check). It is of the process around the check, or of a cleanup callback of the app: Node.js does not say which\nlisteners left: 0\n',
  );
});
