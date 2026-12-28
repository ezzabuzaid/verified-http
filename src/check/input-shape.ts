import * as z from 'zod';
import type { BoolTerm, Smt, Term } from '../smt/smt.ts';
import type { Symbolic } from '../symbolic/symbolic.ts';
import { SymbolicBoolean } from '../symbolic/symbolic-boolean.ts';
import { SymbolicFloat } from '../symbolic/symbolic-float.ts';
import { SymbolicInteger } from '../symbolic/symbolic-integer.ts';
import { SymbolicString } from '../symbolic/symbolic-string.ts';

/** One field of a request body that stands for every value that the schema of the route allows. */
export interface SymbolicField {
  readonly value: Symbolic;
  readonly term: Term;
  /** What the schema says about the value, such as "at least 1". */
  readonly allowed: readonly BoolTerm[];
}

/** One field of the body of a request, as the schema of the route describes it. */
export abstract class InputField {
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  /**
   * The name of the term of the solver. Two terms with one name and one kind are one unknown value, so a field with the bare name `now` would always be the clock of the request.
   * No other term of the checker starts like this.
   * The name also moves the search of the solver, so measure before you change it: /invoices/pay of examples/ledger.ts takes 23 million steps with this one, and with `field.` more than the 60 million that it may take.
   */
  protected get termName(): string {
    return `input/${this.name}`;
  }

  abstract symbolic(smt: Smt): SymbolicField;
  /** A few values for the replay to try. */
  abstract samples(): unknown[];
  /** Whether the schema of the route allows this value for the field. */
  abstract allows(value: unknown): boolean;
  /** The value that the solver chose, as a JavaScript value. */
  abstract fromSolver(text: string): unknown;
  /** The statement "this field has this value". */
  abstract is(smt: Smt, term: Term, value: unknown): BoolTerm;
}

class IntegerField extends InputField {
  readonly #min: number;
  readonly #max: number;

  constructor(name: string, min: number, max: number) {
    super(name);
    this.#min = min;
    this.#max = max;
  }

  symbolic(smt: Smt): SymbolicField {
    const term = smt.int(this.termName);
    return { value: new SymbolicInteger(smt, term, undefined), term, allowed: [term.ge(smt.intValue(this.#min)), term.le(smt.intValue(this.#max))] };
  }

  samples(): unknown[] {
    const lowest = Math.max(this.#min, 0);
    return [...new Set([lowest, lowest + 1, 101])].filter((value) => value >= this.#min && value <= this.#max);
  }

  allows(value: unknown): boolean {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= this.#min && value <= this.#max;
  }

  fromSolver(text: string): unknown {
    return Number(text);
  }

  is(smt: Smt, term: Term, value: unknown): BoolTerm {
    return smt.equal(term, smt.intValue(Number(value)));
  }
}

class NumberField extends InputField {
  readonly #min: number | undefined;
  readonly #max: number | undefined;

  constructor(name: string, min: number | undefined, max: number | undefined) {
    super(name);
    this.#min = min;
    this.#max = max;
  }

  symbolic(smt: Smt): SymbolicField {
    const term = smt.float(this.termName);
    const allowed = [smt.floatIsFinite(term)];
    if (this.#min !== undefined) allowed.push(term.ge(smt.floatValue(this.#min)));
    if (this.#max !== undefined) allowed.push(term.le(smt.floatValue(this.#max)));
    return { value: new SymbolicFloat(smt, term, undefined), term, allowed };
  }

  samples(): unknown[] {
    return [0, 0.1, 0.2, 0.3].filter((value) => this.allows(value));
  }

  allows(value: unknown): boolean {
    return typeof value === 'number' && Number.isFinite(value) && value >= (this.#min ?? -Infinity) && value <= (this.#max ?? Infinity);
  }

  fromSolver(text: string): unknown {
    return Number(text);
  }

  is(smt: Smt, term: Term, value: unknown): BoolTerm {
    return smt.floatEqual(smt.asFloat(term), smt.floatValue(Number(value)));
  }
}

class TextField extends InputField {
  readonly #options: readonly string[] | undefined;

  constructor(name: string, options: readonly string[] | undefined) {
    super(name);
    this.#options = options;
  }

  symbolic(smt: Smt): SymbolicField {
    const term = smt.string(this.termName);
    const allowed = this.#options ? [smt.or(...this.#options.map((option) => smt.equal(term, smt.stringValue(option))))] : [];
    return { value: new SymbolicString(smt, term, undefined), term, allowed };
  }

  samples(): unknown[] {
    return [...(this.#options ?? ['a', 'b'])];
  }

  allows(value: unknown): boolean {
    return typeof value === 'string' && (this.#options?.includes(value) ?? true);
  }

  fromSolver(text: string): unknown {
    return text;
  }

  is(smt: Smt, term: Term, value: unknown): BoolTerm {
    return smt.equal(term, smt.stringValue(String(value)));
  }
}

class BooleanField extends InputField {
  symbolic(smt: Smt): SymbolicField {
    const term = smt.bool(this.termName);
    return { value: new SymbolicBoolean(smt, term, undefined), term, allowed: [] };
  }

  samples(): unknown[] {
    return [false, true];
  }

  allows(value: unknown): boolean {
    return typeof value === 'boolean';
  }

  fromSolver(text: string): unknown {
    return text === 'true';
  }

  is(smt: Smt, term: Term, value: unknown): BoolTerm {
    return smt.equal(term, smt.truth(Boolean(value)));
  }
}

/** The part of a JSON Schema that the checker reads. */
const Property = z.object({
  type: z.string(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  enum: z.array(z.string()).optional(),
});
const Body = z.object({ properties: z.record(z.string(), Property).default({}) });

/**
 * The fields of the body of a request, read from the zod schema of the route.
 * The checker makes symbolic values from it, and the replay takes sample values from it.
 */
export class InputShape {
  readonly fields: readonly InputField[];

  constructor(schema: z.ZodType) {
    const body = Body.parse(z.toJSONSchema(schema));
    this.fields = Object.entries(body.properties).map(([name, property]) => {
      if (property.type === 'integer') return new IntegerField(name, property.minimum ?? Number.MIN_SAFE_INTEGER, property.maximum ?? Number.MAX_SAFE_INTEGER);
      if (property.type === 'number') return new NumberField(name, property.minimum, property.maximum);
      if (property.type === 'string') return new TextField(name, property.enum);
      if (property.type === 'boolean') return new BooleanField(name);
      throw new TypeError(`the input "${name}" has the type "${property.type}", which the checker cannot make symbolic`);
    });
  }
}
