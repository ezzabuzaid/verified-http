import type { Smt } from '../../src/smt/smt.ts';
import type { Symbolic } from '../../src/symbolic/symbolic.ts';
import { SymbolicBoolean } from '../../src/symbolic/symbolic-boolean.ts';
import { SymbolicDate } from '../../src/symbolic/symbolic-date.ts';
import { SymbolicFloat } from '../../src/symbolic/symbolic-float.ts';
import { SymbolicInteger } from '../../src/symbolic/symbolic-integer.ts';
import { SymbolicString } from '../../src/symbolic/symbolic-string.ts';

/** One kind of value that a handler can get. A snippet runs with two values of one kind. */
export interface Kind {
  readonly name: string;
  /** Two plain values of the kind, as code. A snippet names them `AA` and `BB`. */
  readonly first: string;
  readonly second: string;
  /** A condition on a variable of the kind, as code. A snippet writes it `TEST(x)`. */
  condition(variable: string): string;
  /** A value that stands for every value of the kind. */
  symbolic(smt: Smt, name: string): Symbolic;
  /**
   * The plain inputs to try. Each call makes new values, because a snippet can change a date.
   * An input with a comment is there to tell a wrong model from a right one: test/census-judge.test.ts has that wrong model.
   */
  pairs(): readonly (readonly [unknown, unknown])[];
}

export const integer: Kind = {
  name: 'integer',
  first: '1',
  second: '2',
  condition: (variable) => `${variable} > 2`,
  symbolic: (smt, name) => new SymbolicInteger(smt, smt.int(name), undefined),
  pairs: () => [
    [0, 1], [1, 1], [2, 5], [5, 2], [-3, 7], [3, 3],
    // Two different numbers above 2: the first match and the last match differ.
    [5, 3],
    // The rest of a division by zero is NaN.
    [5, 0],
    // One millisecond after the last moment that a Date can hold.
    [8_640_000_000_000_001, 2],
    // The largest number that is exact.
    [Number.MAX_SAFE_INTEGER, 1],
  ],
};

/** A number with a fraction, as a `z.number()` input or a decimal column gives it. */
export const decimal: Kind = {
  name: 'decimal',
  first: '0.5',
  second: '2',
  condition: (variable) => `${variable} > 1.5`,
  symbolic: (smt, name) => new SymbolicFloat(smt, smt.float(name), undefined),
  // 0.1 + 0.2 is not 0.3, and JavaScript writes 1e21 with an exponent.
  pairs: () => [[0, 0.5], [0.5, 0.5], [2, 0.5], [1, 2], [0.1, 0.2], [1e21, 2], [-1.5, 0]],
};

export const text: Kind = {
  name: 'text',
  first: "'open'",
  second: "'closed'",
  condition: (variable) => `${variable} === 'open'`,
  symbolic: (smt, name) => new SymbolicString(smt, smt.string(name), undefined),
  pairs: () => [
    ['', 'open'], ['open', 'open'], ['closed', 'open'], ['abc', 'b'], ['5', '7'], ['open', 'closed'],
    // A capital, and a space at each end.
    [' Open ', 'open'],
    // A letter that comes twice.
    ['foo', 'o'],
    // An accent as a character of its own, and the same letter as one character.
    ['cafe\u0301', 'caf\u00e9'],
    // One character of two code units, and one of the two alone.
    ['\u{1f600}', '\ud83d'], ['\ud83d', '\u{1f600}'],
  ],
};

/** The result of a comparison, as `number > 2` gives it. */
export const truth: Kind = {
  name: 'truth',
  first: 'true',
  second: 'false',
  condition: (variable) => variable,
  symbolic: (smt, name) => new SymbolicBoolean(smt, smt.int(name).gt(smt.intValue(2)), undefined),
  pairs: () => [[true, true], [true, false], [false, true], [false, false]],
};

export const date: Kind = {
  name: 'date',
  first: 'new Date(1000)',
  second: 'new Date(5)',
  condition: (variable) => `${variable} > new Date(500)`,
  symbolic: (smt, name) => new SymbolicDate(smt, smt.int(name), undefined),
  pairs: () =>
    [
      [0, 1_000], [1_000, 1_000], [1_798_329_600_000, 5], [400, 1_798_329_600_000],
      // Hours, minutes and milliseconds. It is 2026 in UTC and in New York, and already 2027 in Amman.
      [Date.UTC(2026, 11, 31, 22, 45, 30, 123), 1_000],
      // Before 1970, on another day of the month and of the week.
      [Date.UTC(1969, 6, 20, 20, 17, 40), 0],
    ].map(([left = 0, right = 0]) => [new Date(left), new Date(right)] as const),
};

export const everyKind: readonly Kind[] = [integer, decimal, text, truth, date];
