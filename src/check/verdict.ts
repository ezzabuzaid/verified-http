/** The values that break an invariant: a database state and a request. */
export class Counterexample {
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly status: number;
  /** The rows that the handler read or wrote, as they were before the request. */
  readonly rows: readonly string[];
  /** Every number and text of the request and of those rows. The replay tries them as inputs of other requests. */
  readonly values: readonly unknown[];

  constructor(inputs: Readonly<Record<string, unknown>>, status: number, rows: readonly string[], values: readonly unknown[]) {
    this.inputs = inputs;
    this.status = status;
    this.rows = rows;
    this.values = values;
  }

  describe(): string {
    const stored = this.rows.length > 0 ? ` when ${this.rows.join(' and ')}` : '';
    return `the request ${JSON.stringify(this.inputs)} is answered ${this.status}${stored}`;
  }
}

/** The invariant holds after this route for every state and every request. */
export class Proved {
  readonly label = 'PROVED';
}

/** The solver found a state and a request after which the invariant does not hold. */
export class Violated {
  readonly label = 'VIOLATED';
  readonly counterexample: Counterexample;
  /** The names of the invariants that the checker cannot read, so the solver did not assume them. One of them can rule the state out. */
  readonly notAssumed: readonly string[];

  constructor(counterexample: Counterexample, notAssumed: readonly string[]) {
    this.counterexample = counterexample;
    this.notAssumed = notAssumed;
  }
}

/** The checker cannot say. It never says "proved" in this case. */
export class Unknown {
  readonly label = 'UNKNOWN';
  readonly reason: string;

  constructor(reason: string) {
    this.reason = reason;
  }
}

export type Verdict = Proved | Violated | Unknown;
