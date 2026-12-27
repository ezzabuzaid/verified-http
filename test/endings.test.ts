import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

const run = promisify(execFile);
const nobody = (error: string): string =>
  `UNKNOWN: an error that no "throw" of the app made ended the handler, and the checker cannot tell whether a real request would fail the same way (${error})`;

void test('only a throw of the app and a rejection of the store count as a failed request; any other error makes the route UNKNOWN and is named', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/endings.ts'), 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.map((route) => [route.path, ...route.findings.map((finding) => (finding.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding.label))]);
  assert.deepEqual(verdicts, [
    ['/tasks', 'PROVED'],
    ['/tasks/throws-error', 'PROVED'],
    ['/tasks/throws-type-error', 'PROVED'],
    ['/tasks/throws-without-new', 'PROVED'],
    ['/tasks/throws-an-error-made-before', 'PROVED'],
    ['/tasks/throws-text', 'PROVED'],
    ['/tasks/throws-again', 'PROVED'],
    ['/tasks/throws-http-500', 'PROVED'],
    ['/tasks/store-rejects', 'PROVED'],
    ['/tasks/throws-http-409', 'VIOLATED'],
    ['/tasks/reads-undefined', nobody("TypeError: Cannot read properties of undefined (reading 'most')")],
    ['/tasks/calls-no-function', nobody('TypeError: limits.most is not a function')],
    ['/tasks/uses-what-the-checker-lacks', nobody("TypeError: Cannot read properties of undefined (reading 'toFixed')")],
    ['/tasks/throws-what-it-caught', nobody("TypeError: Cannot read properties of undefined (reading 'toFixed')").replace('ended the handler', 'reached a "catch" or a "finally" of the app')],
    ['/tasks/zod-throws', 'UNKNOWN: the call of z.string() of "zod" (endings.ts:90): the checker has no model for it'],
    [
      '/tasks/zod-throws-in-the-check',
      nobody('ZodError: [ { "expected": "string", "code": "invalid_type", "path": [ "properties", "note", "type" ], "message": "Invalid input: expected string, received array" } ]'),
    ],
    ['/tasks/gives-no-answer', 'UNKNOWN: the handler gave no response'],
    ['/printers/throws', 'PROVED'],
    ['/printers/uses-what-the-checker-lacks', nobody("TypeError: Cannot read properties of undefined (reading 'toFixed')")],
    ['/bug-beside-an-error', 'VIOLATED'],
    ['/admin/bug', nobody('HTTPException with the status 401')],
  ]);
  assert.deepEqual(result.provedButBroken, []);
});

void test('an error handler of the app that throws ends the request as the error does, and the check goes on', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/throwing-error-handler.ts'), 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.map((route) => [route.path, ...route.findings.map((finding) => (finding.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding.label))]);
  assert.deepEqual(verdicts, [
    ['/tasks', 'PROVED'],
    ['/throws', 'PROVED'],
    ['/uses-what-the-checker-lacks', nobody("TypeError: Cannot read properties of undefined (reading 'toFixed')")],
  ]);
  assert.deepEqual(result.model.differences, []);
});

void test('an invariant that the checker cannot read is UNKNOWN with the reason, also when it catches the refusal, and the other invariant keeps its verdicts', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/unreadable-invariants.ts'), 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  assert.deepEqual(result.invariants, ['plain', 'with Math.abs', 'with a catch', 'with the length of a text']);
  const abs = 'UNKNOWN: the call of Math.abs(…) with a value of the request or of a row (unreadable-invariants.ts:11): the checker has no model for it';
  const refused = 'UNKNOWN: a symbolic value reached code that the checker cannot follow';
  const failed = "UNKNOWN: the invariant ended with an error (TypeError: Cannot read properties of undefined (reading 'toFixed'))";
  const verdicts = result.routes.map((route) => [route.path, ...route.findings.map((finding) => (finding.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding.label))]);
  assert.deepEqual(verdicts, [
    ['/tasks', 'PROVED', abs, refused, failed],
    ['/bug', 'VIOLATED', abs, refused, failed],
  ]);
});

void test('an error holds back a proof only when a request can take its path, and the limit of 256 paths holds it back always', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/impossible-paths.ts'), 2);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const verdicts = result.routes.map((route) => [route.path, route.paths, ...route.findings.map((finding) => (finding.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding.label))]);
  assert.deepEqual(verdicts, [
    ['/tasks', 2, 'PROVED'],
    ['/asks-twice', 7, 'PROVED'],
    ['/asks-two-things', 7, nobody("TypeError: Cannot read properties of undefined (reading 'done')")],
    ['/bug-after-256-paths', 256, 'UNKNOWN: the handler has more than 256 paths'],
  ]);
  assert.deepEqual(result.provedButBroken, []);
});

void test('a verdict that was reached without an invariant that the checker cannot read names that invariant', async () => {
  const root = join(import.meta.dirname, '..');

  const { stdout } = await run(process.execPath, ['src/cli/check.ts', 'test/apps/needed-invariant.ts', '2'], { cwd: root });

  assert.match(stdout, /^POST \/tasks +UNKNOWN +PROVED +2 paths$/m);
  assert.match(stdout, /^POST \/finish +UNKNOWN +VIOLATED +4 paths$/m);
  assert.match(stdout, /^ +invariant 2: the request \{.*\} is answered 200 when .*\. The checker could not assume "a total is at most 500"$/m);
});

void test('an invariant that fails on real values is not judged by the replay, the report says why, and the replay goes on for the other invariant', async () => {
  const root = join(import.meta.dirname, '..');

  const { stdout, stderr } = await run(process.execPath, ['src/cli/check.ts', 'test/apps/invariants-that-throw.ts', '2'], { cwd: root });

  const outside = 'the handler uses process.env.MAX, which is outside the store';
  assert.match(stdout, /^POST \/tasks +PROVED +UNKNOWN +UNKNOWN +UNKNOWN +2 paths$/m);
  assert.match(stdout, /^POST \/bug +VIOLATED +UNKNOWN +UNKNOWN +UNKNOWN +4 paths$/m);
  assert.deepEqual(stdout.match(/REAL BUG.*$/gm), ['REAL BUG, reached by: POST /tasks {}  ->  POST /bug {"id":1}']);
  assert.match(stdout, /^soundness: .* the replay broke: 0$/m);
  assert.deepEqual(stdout.match(/^not judged by the replay: .*$/gm), [
    `not judged by the replay: invariant 2, with the environment (${outside})`,
    "not judged by the replay: invariant 3, with a missing limit (the invariant ended with an error (TypeError: Cannot read properties of undefined (reading 'most')))",
    `not judged by the replay: invariant 4, with a catch (${outside})`,
  ]);
  assert.equal(stderr, '');
});

// The runner of the tests listens for unhandled rejections too, so these checks run in a process of their own.
void test('work that fails with nothing to handle it makes its own route UNKNOWN, and the other routes keep their verdicts', async () => {
  const root = join(import.meta.dirname, '..');

  const { stdout, stderr } = await run(process.execPath, ['src/cli/check.ts', 'test/apps/unhandled.ts', '2'], { cwd: root });

  assert.match(stdout, /^POST \/carts +PROVED /m);
  assert.match(stdout, /^POST \/late-write +UNKNOWN .*\n +unknown: the handler went on working after it answered: it used update\(\) of the table "carts"$/m);
  assert.match(stdout, /^POST \/failing-log +UNKNOWN .*\n +unknown: work that the handler did not wait for failed, and nothing handled the failure \(Error: the log is full\)$/m);
  assert.match(stdout, /^POST \/late-write-after-5-ms +VIOLATED /m);
  assert.match(stdout, /^POST \/handled +PROVED /m);
  assert.equal(stderr, '');
});

void test('work of the module that fails with nothing to handle it ends the check with an error that says what failed', async () => {
  const root = join(import.meta.dirname, '..');

  const ended = run(process.execPath, ['src/cli/check.ts', 'test/apps/unhandled-outside.ts', '1'], { cwd: root });

  await assert.rejects(ended, {
    code: 1,
    stdout: '',
    stderr: '\n=== test/apps/unhandled-outside.ts\nERROR: code of the app that belongs to no route failed, and nothing handled the failure (Error: the queue is down). No route has a verdict\n',
  });
});
