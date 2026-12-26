import { refuse } from '../check/execution.ts';
import type { IntTerm, Smt } from '../smt/smt.ts';
import { describe, joinScopes, Symbolic } from './symbolic.ts';
import type { Scope, Side } from './symbolic.ts';
import { SymbolicBoolean } from './symbolic-boolean.ts';
import { SymbolicInteger } from './symbolic-integer.ts';

/** A moment in time that is not known yet, held as milliseconds since 1970, as a JavaScript Date holds it. */
export class SymbolicDate extends Symbolic {
  readonly term: IntTerm;
  readonly scope: Scope | undefined;
  readonly #smt: Smt;

  constructor(smt: Smt, term: IntTerm, scope: Scope | undefined) {
    super();
    this.#smt = smt;
    this.term = term;
    this.scope = scope;
  }

  getTime(): SymbolicInteger {
    return new SymbolicInteger(this.#smt, this.term, this.scope);
  }

  binary(operator: string, other: unknown, side: Side): Symbolic {
    const operand = other instanceof SymbolicDate ? other.term : other instanceof Date ? this.#smt.intValue(other.getTime()) : refuse(`"${operator}" between a date and a ${describe(other)}`);
    const [left, right] = side === 'left' ? [this.term, operand] : [operand, this.term];
    const scope = joinScopes(this.scope, other);
    switch (operator) {
      case '<':
        return new SymbolicBoolean(this.#smt, left.lt(right), scope);
      case '<=':
        return new SymbolicBoolean(this.#smt, left.le(right), scope);
      case '>':
        return new SymbolicBoolean(this.#smt, left.gt(right), scope);
      case '>=':
        return new SymbolicBoolean(this.#smt, left.ge(right), scope);
      case '-':
        return new SymbolicInteger(this.#smt, left.sub(right), scope);
      case '===':
      case '!==':
        return refuse(`"${operator}" on two dates compares the objects, not the moments: compare getTime()`);
      default:
        return refuse(`"${operator}" on a date`);
    }
  }
}
