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

export type ArithmeticOperator = '+' | '-' | '*' | '/' | '%';
export type ComparisonOperator = '<' | '<=' | '>' | '>=';
export type EqualityOperator = '===' | '!==' | '==' | '!=';
export type BinaryOperator = ArithmeticOperator | ComparisonOperator | EqualityOperator;
export type LogicalOperator = '&&' | '||' | '??';
export type UnaryOperator = '-' | '+' | '!' | 'typeof' | 'void';

/** `left operator right`, where both sides always run. */
export interface Binary extends Located {
  readonly kind: 'binary';
  readonly operator: BinaryOperator;
  readonly left: Expression;
  readonly right: Expression;
}

/** `left operator right`, where the left side says whether the right side runs. */
export interface Logical extends Located {
  readonly kind: 'logical';
  readonly operator: LogicalOperator;
  readonly left: Expression;
  readonly right: Expression;
}

export interface Unary extends Located {
  readonly kind: 'unary';
  readonly operator: UnaryOperator;
  readonly operand: Expression;
}

/** `condition ? whenTrue : whenFalse`. */
export interface Conditional extends Located {
  readonly kind: 'conditional';
  readonly condition: Expression;
  readonly whenTrue: Expression;
  readonly whenFalse: Expression;
}

export type Expression = Literal | Name | Binary | Logical | Unary | Conditional;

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

/** A statement that can stand alone behind an `if`. A declaration there would belong to no block. */
export type Branch = Exclude<Statement, Declaration>;

export interface If extends Located {
  readonly kind: 'if';
  readonly condition: Expression;
  readonly whenTrue: Branch;
  readonly whenFalse: Branch | undefined;
}

export type Statement = Declaration | Return | Block | ExpressionStatement | If;

export interface Parameter extends Located {
  readonly name: string;
}

export interface FunctionTree extends Located {
  readonly parameters: readonly Parameter[];
  readonly body: Block;
}
