import type * as z from 'zod';
import type { BoolTerm, Smt, Term } from '../smt/smt.ts';
import { symbolicRecord } from '../symbolic/symbolic.ts';
import type { Symbolic } from '../symbolic/symbolic.ts';
import { InputShape } from './input-shape.ts';
import type { InputField } from './input-shape.ts';

/** The body of a request that stands for every body that the schema of the route allows. */
export class SymbolicRequest {
  readonly #smt: Smt;
  readonly #allowed: BoolTerm[] = [];
  readonly #terms = new Map<InputField, Term>();
  #shape: InputShape | undefined;

  constructor(smt: Smt) {
    this.#smt = smt;
  }

  /** The values that a handler receives from `c.req.valid('json')`. */
  read(schema: z.ZodType): Readonly<Record<string, Symbolic>> {
    this.#shape = new InputShape(schema);
    return symbolicRecord(
      this.#shape.fields.map((field) => {
        const symbolic = field.symbolic(this.#smt);
        this.#allowed.push(...symbolic.allowed);
        this.#terms.set(field, symbolic.term);
        return [field.name, symbolic.value] as const;
      }),
    );
  }

  get shape(): InputShape | undefined {
    return this.#shape;
  }

  /** What the schema of the route says about the body. */
  get allowed(): readonly BoolTerm[] {
    return this.#allowed;
  }

  get terms(): ReadonlyMap<InputField, Term> {
    return this.#terms;
  }
}
