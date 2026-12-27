/** A line of a file of the app. */
export class Line {
  readonly #file: string;
  readonly #number: number;

  constructor(file: string, number: number) {
    this.#file = file;
    this.#number = number;
  }

  /** The end of a reason, such as ` (orders.ts:12)`. */
  describe(): string {
    return ` (${this.#file}:${this.#number})`;
  }
}

interface Located {
  readonly line: Line;
}

export interface Literal extends Located {
  readonly kind: 'literal';
  readonly value: number | string | boolean | null | undefined;
}

/** A name that is read. `undefined` is one too, because a variable can have that name. */
export interface Name extends Located {
  readonly kind: 'name';
  readonly name: string;
}

export type Expression = Literal | Name;

export interface Variable extends Located {
  readonly name: string;
  readonly initial: Expression;
}

/** `const a = 1, b = 2;` or the same with `let`. */
export interface Declaration extends Located {
  readonly kind: 'declaration';
  readonly isConst: boolean;
  readonly variables: readonly Variable[];
}

/** `return;` gives the literal `undefined`, as JavaScript does. */
export interface Return extends Located {
  readonly kind: 'return';
  readonly value: Expression;
}

export interface Block extends Located {
  readonly kind: 'block';
  readonly statements: readonly Statement[];
}

export interface ExpressionStatement extends Located {
  readonly kind: 'expression statement';
  readonly expression: Expression;
}

export type Statement = Declaration | Return | Block | ExpressionStatement;

export interface Parameter extends Located {
  readonly name: string;
}

export interface FunctionTree extends Located {
  readonly parameters: readonly Parameter[];
  readonly body: Block;
}
