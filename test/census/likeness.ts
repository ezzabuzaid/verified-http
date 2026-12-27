import type { BoolTerm, FloatTerm, Smt } from '../../src/smt/smt.ts';
import { asSymbolic } from '../../src/symbolic/symbolic.ts';
import type { Symbolic } from '../../src/symbolic/symbolic.ts';
import { SymbolicBoolean } from '../../src/symbolic/symbolic-boolean.ts';
import { SymbolicDate } from '../../src/symbolic/symbolic-date.ts';
import { SymbolicFloat } from '../../src/symbolic/symbolic-float.ts';
import { SymbolicInteger } from '../../src/symbolic/symbolic-integer.ts';
import { SymbolicString } from '../../src/symbolic/symbolic-string.ts';

/** NaN is equal to nothing, itself too, so it has a question of its own. */
function isDecimal(smt: Smt, term: FloatTerm, plain: number): BoolTerm {
  return Number.isNaN(plain) ? term.isNaN() : smt.floatEqual(term, smt.floatValue(plain));
}

/** The statement that a symbolic value is one plain value. Gives nothing when it can never be: a whole number is never a text. */
export function isExactly(smt: Smt, symbolic: Symbolic, plain: unknown): BoolTerm | undefined {
  if (symbolic instanceof SymbolicInteger) return typeof plain === 'number' && Number.isSafeInteger(plain) ? smt.equal(symbolic.term, smt.intValue(plain)) : undefined;
  if (symbolic instanceof SymbolicFloat) return typeof plain === 'number' ? isDecimal(smt, symbolic.term, plain) : undefined;
  if (symbolic instanceof SymbolicString) return typeof plain === 'string' ? smt.equal(symbolic.term, smt.stringValue(plain)) : undefined;
  if (symbolic instanceof SymbolicBoolean) return typeof plain === 'boolean' ? smt.equal(symbolic.term, smt.truth(plain)) : undefined;
  if (symbolic instanceof SymbolicDate) return plain instanceof Date ? smt.equal(symbolic.term, smt.intValue(plain.getTime())) : undefined;
  throw new TypeError(`the judge cannot compare a ${symbolic.constructor.name}: add a rule for it`);
}

/** Compares a result of the checker, which can hold symbolic values, with a plain result. */
export class Likeness {
  readonly #smt: Smt;
  /** What must be true of the symbolic values for the two results to be the same. */
  readonly statements: BoolTerm[] = [];

  constructor(smt: Smt) {
    this.#smt = smt;
  }

  /** False when the two can never be the same. True when they are the same as soon as the statements hold. */
  matches(checked: unknown, plain: unknown): boolean {
    if (plain instanceof Promise) throw new TypeError('the judge cannot see into a promise inside a result: the snippet must await it');
    const symbolic = asSymbolic(checked);
    if (symbolic) {
      const statement = isExactly(this.#smt, symbolic, plain);
      if (statement) this.statements.push(statement);
      return statement !== undefined;
    }
    if (Object.is(checked, plain) || (checked === 0 && plain === 0)) return true;
    if (typeof checked === 'symbol' && typeof plain === 'symbol') return checked.description === plain.description;
    if (typeof checked === 'function') return typeof plain === 'function';
    if (typeof checked !== 'object' || typeof plain !== 'object' || checked === null || plain === null) return false;
    return this.#objectsMatch(checked, plain);
  }

  #objectsMatch(checked: object, plain: object): boolean {
    if (checked instanceof Error) return plain instanceof Error && checked.name === plain.name;
    if (Object.getPrototypeOf(checked) !== Object.getPrototypeOf(plain)) return false;
    if (checked instanceof Date && plain instanceof Date) return Object.is(checked.getTime(), plain.getTime());
    if (checked instanceof Set && plain instanceof Set) return this.matches([...checked], [...plain]);
    if (checked instanceof Map && plain instanceof Map) return this.matches([...checked], [...plain]);
    const names = Reflect.ownKeys(checked);
    const plainNames = new Set(Reflect.ownKeys(plain));
    return names.length === plainNames.size && names.every((name) => plainNames.has(name) && this.matches(Reflect.get(checked, name), Reflect.get(plain, name)));
  }
}
