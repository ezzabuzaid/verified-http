import { refuse } from '../check/execution.ts';
import type { BoolTerm, Smt } from '../smt/smt.ts';
import type { LinearForm } from './linear-form.ts';
import { describe, joinScopes, Symbolic } from './symbolic.ts';
import type { Scope, Side } from './symbolic.ts';

/** A condition whose answer depends on values that are not known yet. */
export class SymbolicBoolean extends Symbolic {
  readonly term: BoolTerm;
  readonly scope: Scope | undefined;
  /** Forms that this condition says are never negative: `a <= b` says that `b - a` is never negative. */
  readonly rowFacts: readonly LinearForm[];
  /**
   * Set when the term stands for "every row" by naming one row, or for "some row" by naming a few.
   * Such a term is right only as it is written: its opposite would not be the opposite statement.
   */
  readonly oneWay: boolean;
  readonly #smt: Smt;

  constructor(smt: Smt, term: BoolTerm, scope: Scope | undefined, rowFacts: readonly LinearForm[] = [], oneWay = false) {
    super();
    this.#smt = smt;
    this.term = term;
    this.scope = scope;
    this.rowFacts = rowFacts;
    this.oneWay = oneWay;
  }

  not(): SymbolicBoolean {
    if (this.oneWay) refuse('"!" on a statement about every row or some row');
    return new SymbolicBoolean(this.#smt, this.#smt.not(this.term), this.scope);
  }

  and(other: unknown): unknown {
    if (other === true) return this;
    if (other === false) return false;
    if (other instanceof SymbolicBoolean) {
      return new SymbolicBoolean(this.#smt, this.#smt.and(this.term, other.term), joinScopes(this.scope, other), [...this.rowFacts, ...other.rowFacts], this.oneWay || other.oneWay);
    }
    return refuse(`"&&" between a condition and a ${describe(other)}`);
  }

  or(other: unknown): unknown {
    if (other === true) return true;
    if (other === false) return this;
    if (other instanceof SymbolicBoolean) return new SymbolicBoolean(this.#smt, this.#smt.or(this.term, other.term), joinScopes(this.scope, other), [], this.oneWay || other.oneWay);
    return refuse(`"||" between a condition and a ${describe(other)}`);
  }

  binary(operator: string, other: unknown, _side: Side): Symbolic {
    if (this.oneWay || (other instanceof SymbolicBoolean && other.oneWay)) refuse(`"${operator}" on a statement about every row or some row`);
    const term = other instanceof SymbolicBoolean ? other.term : typeof other === 'boolean' ? this.#smt.truth(other) : refuse(`"${operator}" between a condition and a ${describe(other)}`);
    const same = this.#smt.equal(this.term, term);
    if (operator === '===' || operator === '==') return new SymbolicBoolean(this.#smt, same, joinScopes(this.scope, other));
    if (operator === '!==' || operator === '!=') return new SymbolicBoolean(this.#smt, this.#smt.not(same), joinScopes(this.scope, other));
    return refuse(`"${operator}" on a condition`);
  }
}

/** The term of a condition that a filter or an invariant gave. */
export function conditionTerm(smt: Smt, value: unknown): BoolTerm {
  if (value instanceof SymbolicBoolean) return value.term;
  if (typeof value === 'boolean') return smt.truth(value);
  return refuse(`a filter or an invariant must give true or false, but it gave a ${describe(value)}`);
}
