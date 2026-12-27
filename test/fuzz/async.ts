import { setImmediate as nextTurn } from 'node:timers/promises';
import { inspect, isDeepStrictEqual } from 'node:util';
import { Refusal } from '../../src/check/refusal.ts';
import { startSmt } from '../../src/smt/smt.ts';
import { interpretedOutcomeOf, realOutcomeOf } from '../interpreter/async-javascript.ts';
import { AsyncExpressions } from './async-expressions.ts';
import { AsyncSteps } from './async-steps.ts';
import { runFuzzer } from './fuzz.ts';
import type { Outcome } from './fuzz.ts';
import { Random } from './random.ts';

// Runs random async programs through the interpreter and as real JavaScript. The interpreter gives the same result, or it refuses the program.

/** The promises whose error nobody handled. In a real request such an error ends the process, so a program that the interpreter follows may leave none. */
class LostErrors {
  #count = 0;

  constructor() {
    process.on('unhandledRejection', () => {
      this.#count += 1;
    });
  }

  /** How many there were since the last question. */
  async take(): Promise<number> {
    // Node.js reports such a promise when the promise jobs are done.
    await nextTurn();
    const count = this.#count;
    this.#count = 0;
    return count;
  }
}

const smt = await startSmt();
const lostErrors = new LostErrors();

async function tryProgram(seed: number): Promise<Outcome> {
  const random = new Random(seed);
  const body = (seed % 2 === 0 ? new AsyncExpressions(random) : new AsyncSteps(random)).program();
  const real = await realOutcomeOf(body);
  const lost = await lostErrors.take();
  const found = interpretedOutcomeOf(smt, body);
  if (found instanceof Refusal) return { label: 'refused', difference: undefined };
  const isSame = isDeepStrictEqual(found, real) && lost === 0;
  return { label: 'followed', difference: isSame ? undefined : `${body}\nJavaScript: ${inspect(real, { depth: null })}, and ${lost} errors that nobody handled\nthe interpreter: ${inspect(found, { depth: null })}` };
}

await runFuzzer({ name: 'async', count: 30_000, labels: ['followed', 'refused'], tryProgram });
