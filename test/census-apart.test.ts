import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from '@zukhruf/parameterized-test';

const run = promisify(execFile);

// These snippets can end or break a whole test process, so test/census.test.ts does not run them.
// Each runs here in its own process, with 512 MB for its objects and 60 seconds. test/census/snippets/apart.ts says what each one does.
const judge = ['--max-old-space-size=512', join(import.meta.dirname, 'census/judge-apart.ts')];
const limits = { timeout: 60_000, killSignal: 'SIGKILL' } as const;

test('census: a recursion that a symbolic value never ends gets an answer, and is not SILENT', async () => {
  const { stdout } = await run(process.execPath, [...judge, 'a recursion that the symbolic value never ends'], limits);

  assert.match(stdout, /^0 of 1 constructs are wrong/);
});

test('census: a recursion that ends on its first path gets an answer, and is not SILENT', async () => {
  const { stdout } = await run(process.execPath, [...judge, 'a recursion that ends on its first path'], limits);

  assert.match(stdout, /^0 of 1 constructs are wrong/);
});

test('census: a file with an await on the right of && loads after the rewrite, and is not SILENT', async () => {
  const { stdout } = await run(process.execPath, [...judge, 'an await on the right of &&'], limits);

  assert.match(stdout, /^0 of 1 constructs are wrong/);
});

void test.each(['a recursion that the symbolic value never ends', 'a recursion that ends on its first path', 'an await on the right of &&'], (name) =>
  test(`census of the interpreter: ${name} gets an answer, and is not SILENT`, async () => {
    const { stdout } = await run(process.execPath, [...judge, name, 'interpreter'], limits);

    assert.match(stdout, /^0 of 1 constructs are wrong/);
  }),
);
