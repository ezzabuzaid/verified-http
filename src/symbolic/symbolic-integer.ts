import { executions, refuse } from '../check/execution.ts';
import type { IntTerm, Smt } from '../smt/smt.ts';
import { constantForm } from './linear-form.ts';
import type { LinearForm } from './linear-form.ts';
import { describe, joinScopes, Symbolic } from './symbolic.ts';
import type { Scope, Side } from './symbolic.ts';
import { SymbolicBoolean } from './symbolic-boolean.ts';

interface Operand {
  readonly term: IntTerm;
  readonly linear: LinearForm | undefined;
  /** Set when the operand is a number written in the code. */
  readonly constant: number | undefined;
}

/** A whole number that is not known yet. */
export class SymbolicInteger extends Symbolic {
  readonly term: IntTerm;
  readonly scope: Scope | undefined;
  /** How the number is made of the columns of one row, when it is. */
  readonly linear: LinearForm | undefined;
  readonly #smt: Smt;

  constructor(smt: Smt, term: IntTerm, scope: Scope | undefined, linear?: LinearForm) {
    super();
    this.#smt = smt;
    this.term = term;
    this.scope = scope;
    this.linear = linear;
  }

  binary(operator: string, other: unknown, side: Side): Symbolic {
    const self: Operand = { term: this.term, linear: this.linear, constant: undefined };
    const operand = this.#operand(operator, other);
    const [left, right] = side === 'left' ? [self, operand] : [operand, self];
    const scope = joinScopes(this.scope, other);
    const difference = left.linear && right.linear ? left.linear.minus(right.linear) : undefined;
    switch (operator) {
      case '+':
        return this.#exact(left.term.add(right.term), scope, left.linear && right.linear ? left.linear.plus(right.linear) : undefined);
      case '-':
        return this.#exact(left.term.sub(right.term), scope, difference);
      case '*':
        return this.#exact(left.term.mul(right.term), scope, this.#scaled(left, right));
      case '<':
        return this.#compared(left.term.lt(right.term), scope, difference ? [difference.times(-1).plus(constantForm(-1))] : []);
      case '<=':
        return this.#compared(left.term.le(right.term), scope, difference ? [difference.times(-1)] : []);
      case '>':
        return this.#compared(left.term.gt(right.term), scope, difference ? [difference.plus(constantForm(-1))] : []);
      case '>=':
        return this.#compared(left.term.ge(right.term), scope, difference ? [difference] : []);
      case '===':
      case '==':
        return this.#compared(left.term.eq(right.term), scope, difference ? [difference, difference.times(-1)] : []);
      case '!==':
      case '!=':
        return this.#compared(left.term.neq(right.term), scope, []);
      case '/':
        return refuse('a division of whole numbers can give a fraction: use a decimal column');
      default:
        return refuse(`"${operator}" on a whole number`);
    }
  }

  #operand(operator: string, other: unknown): Operand {
    if (other instanceof SymbolicInteger) return { term: other.term, linear: other.linear, constant: undefined };
    if (typeof other === 'number' && Number.isSafeInteger(other)) return { term: this.#smt.intValue(other), linear: constantForm(other), constant: other };
    if (typeof other === 'number') return refuse(`"${operator}" between a whole number and the fraction ${other}: use a decimal column`);
    return refuse(`"${operator}" between a whole number and a ${describe(other)}`);
  }

  #scaled(left: Operand, right: Operand): LinearForm | undefined {
    if (left.constant !== undefined) return right.linear?.times(left.constant);
    if (right.constant !== undefined) return left.linear?.times(right.constant);
    return undefined;
  }

  /** JavaScript keeps whole numbers exact only below 2^53. The checker must prove that the result stays there. */
  #exact(term: IntTerm, scope: Scope | undefined, linear: LinearForm | undefined): SymbolicInteger {
    const safe = this.#smt.intValue(Number.MAX_SAFE_INTEGER);
    executions.current()?.open('whole-number arithmetic').oblige('whole-number arithmetic stays exact (below 2^53)', this.#smt.and(term.le(safe), term.ge(safe.neg())));
    return new SymbolicInteger(this.#smt, term, scope, linear);
  }

  #compared(term: SymbolicBoolean['term'], scope: Scope | undefined, facts: LinearForm[]): SymbolicBoolean {
    return new SymbolicBoolean(this.#smt, term, scope, facts);
  }
}
