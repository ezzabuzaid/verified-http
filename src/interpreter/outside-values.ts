import { executions, refuse } from '../check/execution.ts';
import type { Execution, OpenRun } from '../check/execution.ts';
import { SymbolicDate } from '../symbolic/symbolic-date.ts';
import { SymbolicFloat } from '../symbolic/symbolic-float.ts';
import { SymbolicInteger } from '../symbolic/symbolic-integer.ts';
import { SymbolicString } from '../symbolic/symbolic-string.ts';
import { binary, joined } from './operators.ts';
import type { Line } from './tree.ts';
import { asCondition } from './values.ts';

/** The farthest moment that a clock shows, in milliseconds since 1970. It is a copy of `FARTHEST_NOW` in src/check/symbolic-run.ts, which says the same of the clock of the run. */
const FARTHEST_NOW = 4_000_000_000_000_000;

/** The farthest moment that a date can hold, before and after 1970. JavaScript makes a date without a moment of anything farther. */
const FARTHEST_DATE = 8_640_000_000_000_000;

/** What one run asked for already. */
class Asked {
  hasReadClock = false;
  /** The texts that a new id is not: the empty one, and each id before it. */
  readonly otherTexts: (string | SymbolicString)[] = [''];
}

/** The values that are others at each request, and at each read: the clock, a random number and a random id. */
class OutsideValues {
  readonly #asked = new WeakMap<Execution, Asked>();

  /**
   * `Date.now()`: any moment. The first one of a run is the clock of the run, the term that the prover and the replay know.
   * Each later one is a moment of its own, because the clock can move on between two reads, and a person or a time server can set it back.
   */
  now(line: Line): SymbolicInteger {
    const { execution, run, asked } = this.#open(line);
    const { smt } = execution;
    const term = asked.hasReadClock ? smt.int(smt.fresh('now')) : execution.clock;
    asked.hasReadClock = true;
    const now = new SymbolicInteger(smt, term, undefined);
    run.assume(asCondition(binary('>=', now, 0, line)).term);
    run.assume(asCondition(binary('<=', now, FARTHEST_NOW, line)).term);
    return now;
  }

  /** `new Date()`. */
  today(line: Line): SymbolicDate {
    const { execution } = this.#open(line);
    return new SymbolicDate(execution.smt, this.now(line).term, undefined);
  }

  /** `new Date(time)`. A proof must show that a date can hold the moment. */
  dateOf(time: SymbolicInteger, line: Line): SymbolicDate {
    const { execution, run } = this.#open(line);
    const isAfterFirst = asCondition(binary('>=', time, -FARTHEST_DATE, line));
    const isBeforeLast = binary('<=', time, FARTHEST_DATE, line);
    run.oblige('a date can hold the moment (8.64e15 milliseconds before or after 1970)', asCondition(joined('&&', isAfterFirst, isBeforeLast)).term);
    return new SymbolicDate(execution.smt, time.term, time.scope);
  }

  /** `Math.random()`: from 0 up to but not 1. */
  random(line: Line): SymbolicFloat {
    const { execution, run } = this.#open(line);
    const { smt } = execution;
    const random = new SymbolicFloat(smt, smt.float(smt.fresh('random')), undefined);
    run.assume(asCondition(binary('>=', random, 0, line)).term);
    run.assume(asCondition(binary('<', random, 1, line)).term);
    return random;
  }

  /** `crypto.randomUUID()`: a text that is not empty and that equals no id before it. Nothing says that it is no text of the request or of a row. */
  id(line: Line): SymbolicString {
    const { execution, run, asked } = this.#open(line);
    const { smt } = execution;
    const id = new SymbolicString(smt, smt.string(smt.fresh('id')), undefined);
    for (const text of asked.otherTexts) run.assume(asCondition(binary('!==', id, text, line)).term);
    asked.otherTexts.push(id);
    return id;
  }

  /** A loop over rows and a filter run once for all rows, and a real one reads the clock again for each row. So only the handler itself may ask. */
  #open(line: Line): { execution: Execution; run: OpenRun; asked: Asked } {
    const execution = executions.current();
    if (!execution) return refuse(`code that belongs to no run of a handler asks for a value that changes each time${line.describe()}`);
    if (execution.code !== 'a handler') return refuse(`${execution.code} asks for a value that changes each time, and the check runs it once for all rows${line.describe()}`);
    const asked = this.#asked.get(execution) ?? new Asked();
    this.#asked.set(execution, asked);
    return { execution, run: execution.open('a value that changes each time'), asked };
  }
}

export const outsideValues = new OutsideValues();
