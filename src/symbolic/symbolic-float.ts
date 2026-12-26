import { refuse } from '../check/execution.ts';
import type { FloatTerm, Smt } from '../smt/smt.ts';
import { describe, joinScopes, Symbolic } from './symbolic.ts';
import type { Scope, Side } from './symbolic.ts';
import { SymbolicBoolean } from './symbolic-boolean.ts';

/** A decimal number that is not known yet. It rounds as a JavaScript number does (IEEE 754 double). */
export class SymbolicFloat extends Symbolic {
  readonly term: FloatTerm;
  readonly scope: Scope | undefined;
  readonly #smt: Smt;

  constructor(smt: Smt, term: FloatTerm, scope: Scope | undefined) {
    super();
    this.#smt = smt;
    this.term = term;
    this.scope = scope;
  }

  binary(operator: string, other: unknown, side: Side): Symbolic {
    const smt = this.#smt;
    const operand = this.#operand(operator, other);
    const [left, right] = side === 'left' ? [this.term, operand] : [operand, this.term];
    const scope = joinScopes(this.scope, other);
    switch (operator) {
      case '+':
        return new SymbolicFloat(smt, smt.floatAdd(left, right), scope);
      case '-':
        return new SymbolicFloat(smt, smt.floatSubtract(left, right), scope);
      case '*':
        return new SymbolicFloat(smt, smt.floatMultiply(left, right), scope);
      case '/':
        return new SymbolicFloat(smt, smt.floatDivide(left, right), scope);
      case '<':
        return new SymbolicBoolean(smt, left.lt(right), scope);
      case '<=':
        return new SymbolicBoolean(smt, left.le(right), scope);
      case '>':
        return new SymbolicBoolean(smt, left.gt(right), scope);
      case '>=':
        return new SymbolicBoolean(smt, left.ge(right), scope);
      case '===':
      case '==':
        return new SymbolicBoolean(smt, smt.floatEqual(left, right), scope);
      case '!==':
      case '!=':
        return new SymbolicBoolean(smt, smt.not(smt.floatEqual(left, right)), scope);
      default:
        return refuse(`"${operator}" on a decimal number`);
    }
  }

  #operand(operator: string, other: unknown): FloatTerm {
    if (other instanceof SymbolicFloat) return other.term;
    if (typeof other === 'number') return this.#smt.floatValue(other);
    return refuse(`"${operator}" between a decimal number and a ${describe(other)}`);
  }
}
