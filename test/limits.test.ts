import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setImmediate as nextTurn, setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';
import { SymbolicRunner } from '../src/check/symbolic-runner.ts';
import { database, integer, table } from '../src/index.ts';
import { SolverBusy, startSmt, Undecided, Unsatisfiable } from '../src/smt/smt.ts';
import type { BoolTerm, IntTerm, Smt } from '../src/smt/smt.ts';

const run = promisify(execFile);

// The solver takes all its steps here, which is about 30 seconds. The time limit is only a guard against a hang.
void test('a route whose question needs too many steps is UNKNOWN, and the report names the step limit', { timeout: 600_000 }, async () => {
  const root = join(import.meta.dirname, '..');

  const { stdout } = await run(process.execPath, ['src/cli/check.ts', 'test/apps/cubes.ts', '1'], { cwd: root });

  assert.match(stdout, /^POST \/locks\/open +UNKNOWN .*\n +unknown: the step limit ended a question to the solver$/m);
  assert.match(stdout, /^POST \/locks\/prize +UNKNOWN .*\n +unknown: the checker cannot show that .* stays exact .*: the step limit ended a question to the solver$/m);
  assert.match(stdout, /^model against SQLite: 60 real requests that the symbolic model allows, 0 that it does not allow, 0 that the solver did not decide, /m);
});

/** Two cubes that add up to a cube. No such whole numbers exist, and the solver searches without an end. */
function cubes(smt: Smt): BoolTerm[] {
  const [a, b, c] = [smt.int('a'), smt.int('b'), smt.int('c')];
  const positive = [a, b, c].map((side) => side.gt(0));
  return [a.mul(a).mul(a).add(b.mul(b).mul(b)).eq(c.mul(c).mul(c)), ...positive];
}

/** A power with an unknown exponent. The solver has no method for it and gives up at once. */
function power(smt: Smt): BoolTerm[] {
  const [base, exponent, rest] = [smt.int('base'), smt.int('exponent'), smt.int('rest')];
  return [base.pow(exponent).eq(rest.add(7)), exponent.gt(3), rest.gt(5)];
}

void test.each(
  [
    { ending: 'the step limit', question: cubes, says: 'the step limit ended a question to the solver', allStepsTaken: true },
    { ending: 'the solver itself', question: power, says: 'the solver gave up on a question before any limit', allStepsTaken: false },
  ],
  ({ ending, question, says, allStepsTaken }) =>
    test(`a question that ${ending} ended says so`, async () => {
      const smt = await startSmt();

      const answer = await smt.solve(question(smt), 2_000_000);

      assert.ok(answer instanceof Undecided);
      assert.equal(answer.describe(), says);
      assert.equal(answer.used === 2_000_000, allStepsTaken);
    }),
);

// The count of this run passes the end of 32 bits in the middle of the question.
void test('a question in a very long run still says that the step limit ended it', async () => {
  const root = join(import.meta.dirname, '..');

  const { stdout } = await run(process.execPath, ['--import', './test/machine/long-run.ts', 'test/machine/ask-cubes.ts', '2000000'], { cwd: root });

  assert.equal(stdout, 'the step limit ended a question to the solver: 2000000\n');
});

// The question starts at once, and it cannot end before the test waits for it.
void test.each(
  [
    { use: 'a new value', call: (smt: Smt) => smt.int('late') },
    { use: 'a number', call: (smt: Smt) => smt.intValue(7) },
    { use: 'a method of a term', call: (_smt: Smt, term: IntTerm) => term.add(1) },
    { use: 'a comparison of a term', call: (_smt: Smt, term: IntTerm) => term.ge(1) },
    { use: 'another question', call: (smt: Smt) => smt.solve([], 1_000_000) },
  ],
  ({ use, call }) =>
    test(`while a question runs, ${use} is refused, and the question gets its answer`, async () => {
      const smt = await startSmt();
      const [term, base] = [smt.int('term'), smt.int('base')];
      const question = [term.gt(base), base.gt(term)];

      const asked = smt.solve(question, 1_000_000);
      const used = Promise.try(call, smt, term);

      await assert.rejects(used, SolverBusy);
      assert.ok((await asked) instanceof Unsatisfiable);
      await assert.doesNotReject(Promise.try(call, smt, term));
    }),
);

// The solver would need more than 1 ms for this app on any machine, so load only helps its clock.
void test('a check that the clock stops is INTERRUPTED: it gives no verdict, and it has an exit code of its own', async () => {
  const root = join(import.meta.dirname, '..');

  const ended = run(process.execPath, ['--import', './test/machine/hasty-clock.ts', 'src/cli/check.ts', 'test/apps/cubes.ts', '1'], { cwd: root });

  await assert.rejects(ended, {
    code: 75,
    stdout: /^\n=== test\/apps\/cubes\.ts\nINTERRUPTED: the machine was too slow, or something hung\. This run says nothing about the app, so run the check again \(a question to the solver had no answer after \d+ ms, with \d+ of its \d+ steps taken\)\n$/,
  });
});

// A slow machine must not end a question that the step limit would end, so the clock grows with the steps.
void test.each([{ steps: 2_000_000, clock: 20_000 }, { steps: 50_000_000, clock: 500_000 }], ({ steps, clock }) =>
  test(`a question of ${steps} steps gets a clock of ${clock} ms`, async () => {
    const root = join(import.meta.dirname, '..');

    const ended = run(process.execPath, ['--import', './test/machine/hasty-clock.ts', 'test/machine/ask-cubes.ts', String(steps)], { cwd: root });

    await assert.rejects(ended, {
      stderr: new RegExp(`^the checker asked for a clock of ${clock} ms\n[^]*a question to the solver had no answer after ${clock} ms, with \\d+ of its ${steps} steps taken\n`),
    });
  }),
);

/** Asks one question in a process of its own, and stops that process again and again for the given time in all. */
async function askWhileStopped(milliseconds: number): Promise<string[]> {
  const child = spawn(process.execPath, [join(import.meta.dirname, 'machine/ask-pigeons.ts')], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const closed = once(child, 'close');
    const lines: string[] = [];
    const output = createInterface({ input: child.stdout });
    output.on('line', (line) => lines.push(line));
    await once(output, 'line');
    for (let stopped = 0; stopped < milliseconds; stopped += 200) {
      child.kill('SIGSTOP');
      await sleep(200);
      child.kill('SIGCONT');
      await sleep(10);
    }
    await closed;
    return lines;
  } finally {
    child.kill('SIGKILL');
  }
}

// The question may take 3 million steps, for which its clock allows 30 seconds. The stops take 4 seconds of them.
void test('a process that is stopped again and again gets the same answer in the same number of steps', async () => {
  const undisturbed = await askWhileStopped(0);

  const stopped = await askWhileStopped(4_000);

  assert.match(undisturbed.join('\n'), /^asking\nUnsatisfiable \d+$/);
  assert.deepEqual(stopped, undisturbed);
});

void test('a handler that waits for a timer is given up even when the timer is due at once, so a slow machine gives the same reason', async () => {
  const smt = await startSmt();
  const schema = database({ notes: table({ size: integer() }) });
  const app = {
    request: async () => {
      const due = performance.now() + 5;
      const timer = sleep(0);
      while (performance.now() < due);
      await timer;
      return new Response();
    },
  };
  const runner = new SymbolicRunner(smt, app, schema);

  // From here the event loop looks at its timers before the next immediate. Each path of a handler after the first one starts at such a moment too.
  await nextTurn();

  const runs = await Array.fromAsync(runner.paths({ method: 'POST', path: '/notes' }));

  assert.deepEqual(runs.map((each) => each.execution.reasonGivenUp), ['the handler waits for something outside the store: a timer, a network call or a promise that nothing resolves']);
});

// The promise belongs to the module of the app, so a slow machine can reach the route after it settled. The test settles it itself, between two checks.
void test('a route that waits for a promise of its module gets the same verdict before and after the promise settles', { todo: '#11514' }, async () => {
  const file = join(import.meta.dirname, 'apps/module-promise.ts');
  const early = await new AppCheck(file, 1).check();
  const { settle } = await import('./apps/module-promise.ts');
  settle();

  const late = await new AppCheck(file, 1).check();

  assert.ok(!(early instanceof InterruptedCheck) && !(late instanceof InterruptedCheck));
  assert.deepEqual(late.routes, early.routes);
});
