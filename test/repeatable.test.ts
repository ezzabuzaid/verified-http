import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const run = promisify(execFile);

// The size of the young heap decides when Node.js collects garbage. On a busy machine that moment changes by itself.
// One process is not enough: the solver keeps state, so only a new process starts from the same point.
// The eight checks take about 25 seconds. The time limit is only a guard against a hang.
test('the same app and depth give the same result in every process, whenever garbage is collected', { timeout: 600_000 }, async () => {
  const root = join(import.meta.dirname, '..');
  const megabytes = [1, 2, 3, 4, 6, 8, 16, 64];

  const outputs: string[] = [];
  for (const size of megabytes) {
    const { stdout } = await run(process.execPath, [`--max-semi-space-size=${size}`, 'src/cli/check.ts', 'examples/shop.ts', '3'], { cwd: root });
    outputs.push(stdout.replaceAll(/\d+ ms/g, '… ms'));
  }

  const [first, ...others] = outputs;
  assert.match(first ?? '', /VIOLATED[^]*REAL BUG, reached by: [^]*real requests/);
  for (const other of others) assert.equal(other, first);
});
