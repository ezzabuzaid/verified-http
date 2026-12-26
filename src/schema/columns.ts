import { refuse } from '../check/execution.ts';
import type { BoolTerm, IdMap, Smt, Term } from '../smt/smt.ts';
import type { LinearForm } from '../symbolic/linear-form.ts';
import { describe } from '../symbolic/symbolic.ts';
import type { Scope, Symbolic } from '../symbolic/symbolic.ts';
import { SymbolicDate } from '../symbolic/symbolic-date.ts';
import { SymbolicFloat } from '../symbolic/symbolic-float.ts';
import { SymbolicInteger } from '../symbolic/symbolic-integer.ts';
import { SymbolicString } from '../symbolic/symbolic-string.ts';

/**
 * What one column holds. Each kind knows its three forms:
 * the JavaScript value, the stored value, and the term that the solver reasons about.
 */
export abstract class ColumnKind<Value> {
  /** Only for the type checker: the JavaScript type of a value of this column. */
  declare readonly valueType: Value;
  abstract readonly sqlType: 'INTEGER' | 'REAL' | 'TEXT';

  /** The table that a value of this column points to, when the column is a link. */
  get references(): string | undefined {
    return undefined;
  }

  /** Whether the checker keeps a running total of this column. */
  get summable(): boolean {
    return false;
  }

  /** The smallest and the largest value, for a column of whole numbers. */
  get range(): { readonly min: number; readonly max: number } | undefined {
    return undefined;
  }

  abstract map(smt: Smt, name: string): IdMap<Term>;
  abstract symbolic(smt: Smt, term: Term, scope: Scope | undefined, linear?: LinearForm): Symbolic;
  abstract lift(smt: Smt, value: unknown): Term;
  /** The condition under which the store accepts a value. A store rejects every other value. */
  abstract accepts(smt: Smt, term: Term): BoolTerm;
  abstract admits(value: unknown): boolean;
  abstract store(value: unknown): number | string;
  abstract restore(stored: number | string): Value;
}

export class IntegerKind extends ColumnKind<number> {
  readonly sqlType = 'INTEGER';
  readonly #min: number;
  readonly #max: number;

  constructor(min: number, max: number) {
    super();
    this.#min = min;
    this.#max = max;
  }

  override get summable(): boolean {
    return true;
  }

  override get range(): { readonly min: number; readonly max: number } {
    return { min: this.#min, max: this.#max };
  }

  map(smt: Smt, name: string): IdMap<Term> {
    return smt.plainIntMap(name);
  }

  symbolic(smt: Smt, term: Term, scope: Scope | undefined, linear?: LinearForm): Symbolic {
    return new SymbolicInteger(smt, smt.asInt(term), scope, linear);
  }

  lift(smt: Smt, value: unknown): Term {
    if (value instanceof SymbolicInteger) return value.term;
    if (typeof value === 'number' && Number.isSafeInteger(value)) return smt.intValue(value);
    return refuse(`a whole number was expected, but the value is a ${describe(value)}`);
  }

  accepts(smt: Smt, term: Term): BoolTerm {
    const value = smt.asInt(term);
    return smt.and(value.ge(smt.intValue(this.#min)), value.le(smt.intValue(this.#max)));
  }

  admits(value: unknown): boolean {
    return typeof value === 'number' && Number.isInteger(value) && value >= this.#min && value <= this.#max;
  }

  store(value: unknown): number {
    return Number(value);
  }

  restore(stored: number | string): number {
    return Number(stored);
  }
}

/** The id of a row of another table. Rows with the same value form a group that has its own totals. */
export class ReferenceKind extends IntegerKind {
  readonly #table: string;

  constructor(table: string) {
    super(1, 2 ** 31 - 1);
    this.#table = table;
  }

  override get references(): string {
    return this.#table;
  }

  override get summable(): boolean {
    return false;
  }
}

export class FloatKind extends ColumnKind<number> {
  readonly sqlType = 'REAL';

  map(smt: Smt, name: string): IdMap<Term> {
    return smt.floatMap(name);
  }

  symbolic(smt: Smt, term: Term, scope: Scope | undefined): Symbolic {
    return new SymbolicFloat(smt, smt.asFloat(term), scope);
  }

  lift(smt: Smt, value: unknown): Term {
    if (value instanceof SymbolicFloat) return value.term;
    if (typeof value === 'number') return smt.floatValue(value);
    return refuse(`a decimal number was expected, but the value is a ${describe(value)}`);
  }

  accepts(smt: Smt, term: Term): BoolTerm {
    return smt.floatIsFinite(smt.asFloat(term));
  }

  admits(value: unknown): boolean {
    return typeof value === 'number' && Number.isFinite(value);
  }

  store(value: unknown): number {
    return Number(value);
  }

  restore(stored: number | string): number {
    return Number(stored);
  }
}

export class TextKind extends ColumnKind<string> {
  readonly sqlType = 'TEXT';

  map(smt: Smt, name: string): IdMap<Term> {
    return smt.stringMap(name);
  }

  symbolic(smt: Smt, term: Term, scope: Scope | undefined): Symbolic {
    return new SymbolicString(smt, smt.asString(term), scope);
  }

  lift(smt: Smt, value: unknown): Term {
    if (value instanceof SymbolicString) return value.term;
    if (typeof value === 'string') return smt.stringValue(value);
    return refuse(`a text was expected, but the value is a ${describe(value)}`);
  }

  accepts(smt: Smt): BoolTerm {
    return smt.truth(true);
  }

  admits(value: unknown): boolean {
    return typeof value === 'string';
  }

  store(value: unknown): string {
    return String(value);
  }

  restore(stored: number | string): string {
    return String(stored);
  }
}

/** The farthest moment from 1970 that a date column holds, in milliseconds: about 126,000 years. */
const FARTHEST_MOMENT = 4_000_000_000_000_000;

export class DateKind extends ColumnKind<Date> {
  readonly sqlType = 'INTEGER';

  map(smt: Smt, name: string): IdMap<Term> {
    return smt.plainIntMap(name);
  }

  symbolic(smt: Smt, term: Term, scope: Scope | undefined): Symbolic {
    return new SymbolicDate(smt, smt.asInt(term), scope);
  }

  lift(smt: Smt, value: unknown): Term {
    if (value instanceof SymbolicDate) return value.term;
    if (value instanceof Date) return smt.intValue(value.getTime());
    return refuse(`a date was expected, but the value is a ${describe(value)}`);
  }

  accepts(smt: Smt, term: Term): BoolTerm {
    const moment = smt.asInt(term);
    return smt.and(moment.ge(smt.intValue(-FARTHEST_MOMENT)), moment.le(smt.intValue(FARTHEST_MOMENT)));
  }

  admits(value: unknown): boolean {
    return value instanceof Date && Math.abs(value.getTime()) <= FARTHEST_MOMENT;
  }

  store(value: unknown): number {
    return value instanceof Date ? value.getTime() : Number.NaN;
  }

  restore(stored: number | string): Date {
    return new Date(Number(stored));
  }
}

/** A whole number. Without limits it holds what a 32-bit SQL integer holds. */
export function integer(limits: { min?: number; max?: number } = {}): IntegerKind {
  return new IntegerKind(limits.min ?? -(2 ** 31), limits.max ?? 2 ** 31 - 1);
}

/** A decimal number, as JavaScript rounds it. */
export function float(): FloatKind {
  return new FloatKind();
}

export function text(): TextKind {
  return new TextKind();
}

export function date(): DateKind {
  return new DateKind();
}

/** A link to a row of another table. */
export function reference(table: string): ReferenceKind {
  return new ReferenceKind(table);
}
