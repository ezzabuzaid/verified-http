import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from '@zukhruf/parameterized-test';

const run = promisify(execFile);
const root = join(import.meta.dirname, '..');

// The tools of test/fuzz try random programs, so `npm run fuzz` runs them and not this file. Here each one runs on a few programs that a seed gives again.
// The time limit is only a guard against a program without an end.
const limits = { cwd: root, timeout: 120_000, killSignal: 'SIGKILL' } as const;

void test.each(
  [
    { tool: 'async', seed: 1, count: 300, said: /: 300 programs from seed 1: [1-9]\d* followed, [1-9]\d* refused; 0 different\n$/ },
    { tool: 'rows', seed: 1, count: 6, said: /: 6 programs from seed 1: [1-9]\d* proved, [1-9]\d* violated, [1-9]\d* unknown; 0 different\n$/ },
    { tool: 'tables', seed: 1, count: 12, said: /: 12 programs from seed 1: [1-9]\d* proved, [1-9]\d* violated, [1-9]\d* unknown; 0 different\n$/ },
  ],
  ({ tool, seed, count, said }) =>
    test(`fuzz:${tool} finds no fault in its first programs, and the checker has an answer of each kind`, async () => {
      const { stdout } = await run(process.execPath, [`test/fuzz/${tool}.ts`, String(seed), String(count)], limits);

      assert.match(stdout, said);
    }),
);

const ANOTHER_RESULT = '\nJavaScript: { returned: ';
const BROKEN_ROUTE = '\nPROVED, and a real request breaks it: /random';
const NOT_ALLOWED = '\nthe model does not allow what a real request did: ';
const BROKEN_RUN = '\nPROVED, and a real run breaks the invariant on ';

// A tool that finds nothing says something only when it can find a fault. The checker runs here without one of its rules.
void test.each(
  [
    { tool: 'async', rule: 'elements of Promise.all share nothing', seed: 1365, fault: ANOTHER_RESULT },
    { tool: 'async', rule: 'nobody writes to what a waiting call reads', seed: 1740, fault: ANOTHER_RESULT },
    { tool: 'async', rule: 'c.set() marks each async call that runs', seed: 1473, fault: ANOTHER_RESULT },
    { tool: 'async', rule: 'c.set() is refused while a promise waits', seed: 8157, fault: ANOTHER_RESULT },
    { tool: 'rows', rule: 'a loop over rows does not stop early', seed: 2, fault: BROKEN_ROUTE },
    { tool: 'rows', rule: 'the store refuses a value outside its column', seed: 4, fault: NOT_ALLOWED },
    { tool: 'tables', rule: 'a loop over rows does not stop early', seed: 108, fault: BROKEN_RUN },
    { tool: 'tables', rule: 'a turn of a loop over rows writes to nothing older than itself', seed: 226, fault: BROKEN_RUN },
    { tool: 'tables', rule: 'a loop over rows.filter() reads only the rows that pass', seed: 236, fault: BROKEN_RUN },
  ],
  ({ tool, rule, seed, fault }) =>
    test(`fuzz:${tool} finds the fault of a checker without the rule "${rule}"`, async () => {
      const program = [`test/fuzz/${tool}.ts`, String(seed), '1'];

      const whole = await run(process.execPath, program, limits);
      const broken = run(process.execPath, ['--import', './test/fuzz/without-rule.ts', ...program], { ...limits, env: { ...process.env, WITHOUT_RULE: rule } });

      assert.match(whole.stdout, /; 0 different\n$/);
      await assert.rejects(broken, ({ code, stdout }: { readonly code: unknown; readonly stdout: string }) => {
        assert.equal(code, 1);
        assert.ok(stdout.startsWith(`DIFFERENT: npm run fuzz:${tool} -- ${seed} 1\n`));
        assert.ok(stdout.includes(fault));
        assert.match(stdout, /; 1 different\n$/);
        return true;
      });
    }),
);
