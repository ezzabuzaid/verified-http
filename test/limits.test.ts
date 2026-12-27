import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from '@zukhruf/parameterized-test';
import { startSmt } from '../src/smt/smt.ts';
import type { BoolTerm, Smt } from '../src/smt/smt.ts';

const run = promisify(execFile);

// The solver takes all its steps here, which is about 30 seconds.
void test('a route whose question needs too many steps is UNKNOWN, and the report names the step limit', { timeout: 200_000 }, async () => {
  const root = join(import.meta.dirname, '..');

  const { stdout } = await run(process.execPath, ['src/cli/check.ts', 'test/apps/cubes.ts', '1'], { cwd: root });

  assert.match(stdout, /^POST \/locks\/open +UNKNOWN .*\n +unknown: the step limit ended a question to the solver$/m);
  assert.match(stdout, /^POST \/locks\/prize +UNKNOWN .*\n +unknown: the checker cannot show that .* stays exact .*: the step limit ended a question to the solver$/m);
  assert.match(stdout, /^model against memory: 60 real requests that the symbolic model allows, 0 that it does not allow, 0 that the solver did not decide, /m);
});

/** Two cubes that add up to a cube. No such whole numbers exist. The solver takes many steps in a millisecond here. */
function cubes(smt: Smt): BoolTerm[] {
  const [a, b, c] = [smt.int('a'), smt.int('b'), smt.int('c')];
  const positive = [a, b, c].map((side) => side.gt(0));
  return [a.mul(a).mul(a).add(b.mul(b).mul(b)).eq(c.mul(c).mul(c)), ...positive];
}

/** 19 pigeons in 18 holes, one in each. The solver takes few steps in a millisecond here, so the clock ends the question first. */
function pigeons(smt: Smt): BoolTerm[] {
  const pigeonNumbers = Array.from({ length: 19 }, (_, index) => index);
  const holes = Array.from({ length: 18 }, (_, index) => index);
  const sits = (pigeon: number, hole: number): BoolTerm => smt.bool(`pigeon ${pigeon} in hole ${hole}`);
  const housed = pigeonNumbers.map((pigeon) => smt.or(...holes.map((hole) => sits(pigeon, hole))));
  const alone = holes.flatMap((hole) => pigeonNumbers.flatMap((pigeon) => pigeonNumbers.slice(pigeon + 1).map((other) => smt.or(smt.not(sits(pigeon, hole)), smt.not(sits(other, hole))))));
  return [...housed, ...alone];
}

/** A power with an unknown exponent. The solver has no method for it and gives up at once. */
function power(smt: Smt): BoolTerm[] {
  const [base, exponent, rest] = [smt.int('base'), smt.int('exponent'), smt.int('rest')];
  return [base.pow(exponent).eq(rest.add(7)), exponent.gt(3), rest.gt(5)];
}

void test.each(
  [
    { ending: 'the clock', question: pigeons, says: 'the time limit ended a question to the solver, so the result can differ on another run or another machine' },
    { ending: 'the step limit', question: cubes, says: 'the step limit ended a question to the solver' },
    { ending: 'the solver itself', question: power, says: 'the solver gave up on a question before any limit' },
  ],
  ({ ending, question, says }) =>
    test(`a question that ${ending} ended says so`, async () => {
      const smt = await startSmt();

      const answer = await smt.solve(question(smt), 2_000);

      assert.equal('describe' in answer ? answer.describe() : answer, says);
    }),
);
