import { refuse } from '../check/execution.ts';
import type { Smt, StringTerm } from '../smt/smt.ts';
import { describe, joinScopes, Symbolic } from './symbolic.ts';
import type { Scope, Side } from './symbolic.ts';
import { SymbolicBoolean } from './symbolic-boolean.ts';

/** A text that is not known yet. */
export class SymbolicString extends Symbolic {
  readonly term: StringTerm;
  readonly scope: Scope | undefined;
  readonly #smt: Smt;

  constructor(smt: Smt, term: StringTerm, scope: Scope | undefined) {
    super();
    this.#smt = smt;
    this.term = term;
    this.scope = scope;
  }

  binary(operator: string, other: unknown, _side: Side): Symbolic {
    const term = other instanceof SymbolicString ? other.term : typeof other === 'string' ? this.#smt.stringValue(other) : refuse(`"${operator}" between a text and a ${describe(other)}`);
    const same = this.#smt.equal(this.term, term);
    if (operator === '===' || operator === '==') return new SymbolicBoolean(this.#smt, same, joinScopes(this.scope, other));
    if (operator === '!==' || operator === '!=') return new SymbolicBoolean(this.#smt, this.#smt.not(same), joinScopes(this.scope, other));
    return refuse(`"${operator}" on a text`);
  }
}
