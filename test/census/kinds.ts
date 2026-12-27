import type { Smt } from '../../src/smt/smt.ts';
import type { Symbolic } from '../../src/symbolic/symbolic.ts';
import { SymbolicBoolean } from '../../src/symbolic/symbolic-boolean.ts';
import { SymbolicDate } from '../../src/symbolic/symbolic-date.ts';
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
  /** The plain inputs to try. Each call makes new values, because a snippet can change a date. */
  pairs(): readonly (readonly [unknown, unknown])[];
}

export const integer: Kind = {
  name: 'integer',
  first: '1',
  second: '2',
  condition: (variable) => `${variable} > 2`,
  symbolic: (smt, name) => new SymbolicInteger(smt, smt.int(name), undefined),
  pairs: () => [[0, 1], [1, 1], [2, 5], [5, 2], [-3, 7], [3, 3]],
};

export const text: Kind = {
  name: 'text',
  first: "'open'",
  second: "'closed'",
  condition: (variable) => `${variable} === 'open'`,
  symbolic: (smt, name) => new SymbolicString(smt, smt.string(name), undefined),
  pairs: () => [['', 'open'], ['open', 'open'], ['closed', 'open'], ['abc', 'b'], ['5', '7'], ['open', 'closed']],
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
  pairs: () => [[0, 1_000], [1_000, 1_000], [1_798_329_600_000, 5], [400, 1_798_329_600_000]].map(([left = 0, right = 0]) => [new Date(left), new Date(right)] as const),
};

export const everyKind: readonly Kind[] = [integer, text, truth, date];
