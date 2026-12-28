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

/** `...value` in a list, in an object or between the arguments of a call. */
export interface Spread extends Located {
  readonly kind: 'spread';
  readonly value: Expression;
}

/** `[a, ...b]`. */
export interface List extends Located {
  readonly kind: 'list';
  readonly elements: readonly (Expression | Spread)[];
}

export interface Property extends Located {
  readonly kind: 'property';
  /** What gives the name: a literal, or the expression in the brackets. */
  readonly name: Expression;
  readonly value: Expression;
}

/** `{ a, b: 1, [c]: 2, ...d }`. */
export interface ObjectLiteral extends Located {
  readonly kind: 'object';
  readonly parts: readonly (Property | Spread)[];
}

/** `object.name` or `object[name]`. */
export interface Member extends Located {
  readonly kind: 'member';
  readonly object: Expression;
  readonly name: Expression;
}

export interface Call extends Located {
  readonly kind: 'call';
  readonly callee: Expression;
  readonly values: readonly (Expression | Spread)[];
}

/** `new Class(value)`. */
export interface New extends Located {
  readonly kind: 'new';
  readonly callee: Expression;
  readonly values: readonly (Expression | Spread)[];
}

/** What stands in front of a `?.`: `a` in `a?.b`, `a[0]` in `a[0]?.()`. A missing value ends the chain around it. */
export interface Present extends Located {
  readonly kind: 'present';
  readonly value: Expression;
}

/** A whole optional chain such as `a?.b.c()`. It gives `undefined` when one of its `present` parts ends it. Parentheses end a chain: `(a?.b).c` is a read of `c` of a chain. */
export interface Chain extends Located {
  readonly kind: 'chain';
  readonly links: Expression;
}

/** `${a} and ${b}` in back quotes: a first text, and then each value with the text behind it. */
export interface Template extends Located {
  readonly kind: 'template';
  readonly start: string;
  readonly parts: readonly { readonly value: Expression; readonly text: string }[];
}

/** An arrow, or a function that stands as a value. Only the second can have a name. */
export interface FunctionExpression extends Located {
  readonly kind: 'function';
  readonly name: string | undefined;
  readonly function: FunctionTree;
}

/** `target = value`, where the target can be a pattern. */
export interface Assignment extends Located {
  readonly kind: 'assignment';
  readonly target: Pattern<Name | Member>;
  readonly value: Expression;
}

/** `target += value`. */
export interface CompoundAssignment extends Located {
  readonly kind: 'compound assignment';
  readonly operator: ArithmeticOperator;
  readonly target: Name | Member;
  readonly value: Expression;
}

/** `target ||= value`, where the old value says whether the right side runs. */
export interface LogicalAssignment extends Located {
  readonly kind: 'logical assignment';
  readonly operator: LogicalOperator;
  readonly target: Name | Member;
  readonly value: Expression;
}

/** `target++` or `--target`. */
export interface Update extends Located {
  readonly kind: 'update';
  readonly operator: '+' | '-';
  /** The result is the new value for `++a`, and the old number for `a++`. */
  readonly gives: 'new' | 'old';
  readonly target: Name | Member;
}

/** `first, second`. */
export interface Sequence extends Located {
  readonly kind: 'sequence';
  readonly first: Expression;
  readonly second: Expression;
}

export interface Delete extends Located {
  readonly kind: 'delete';
  readonly target: Member;
}

/** `name in object`. */
export interface In extends Located {
  readonly kind: 'in';
  readonly name: Expression;
  readonly object: Expression;
}

/** `value instanceof type`. */
export interface InstanceOf extends Located {
  readonly kind: 'instanceof';
  readonly value: Expression;
  readonly type: Expression;
}

/** `await operand`. It stands only in the body of an async function. */
export interface Await extends Located {
  readonly kind: 'await';
  readonly operand: Expression;
}

export type Expression =
  | Literal | Name | Binary | Logical | Unary | Conditional
  | List | ObjectLiteral | Member | Call | New | Present | Chain | Template | FunctionExpression
  | Assignment | CompoundAssignment | LogicalAssignment | Update | Sequence | Delete | In | InstanceOf | Await;

/** One target alone: a name, or in an assignment also a property. */
export interface Single<Target> extends Located {
  readonly kind: 'single';
  readonly target: Target;
}

/** A part of a pattern: a target with its default, as in `a = 1`. */
export interface PatternPart<Target> extends Located {
  readonly pattern: Pattern<Target>;
  readonly whenMissing: Expression | undefined;
}

export interface PropertyPattern<Target> extends PatternPart<Target> {
  readonly name: Expression;
}

/** `{ a, b: c = 1, ...rest }` as a target. */
export interface ObjectPattern<Target> extends Located {
  readonly kind: 'object pattern';
  readonly properties: readonly PropertyPattern<Target>[];
  readonly rest: Pattern<Target> | undefined;
}

/** `[a, , b = 1, ...rest]` as a target. Nothing stands for an element that a comma skips. */
export interface ListPattern<Target> extends Located {
  readonly kind: 'list pattern';
  readonly elements: readonly (PatternPart<Target> | undefined)[];
  readonly rest: Pattern<Target> | undefined;
}

/** What takes a value apart. The targets of a declaration are names, and those of an assignment are names and properties. */
export type Pattern<Target> = Single<Target> | ObjectPattern<Target> | ListPattern<Target>;

/** The names of a pattern that declares, from left to right. */
export function namesIn(pattern: Pattern<Name>): readonly Name[] {
  switch (pattern.kind) {
    case 'single':
      return [pattern.target];
    case 'object pattern':
    case 'list pattern': {
      const parts = pattern.kind === 'object pattern' ? pattern.properties : pattern.elements;
      return [...parts.flatMap((part) => (part ? namesIn(part.pattern) : [])), ...(pattern.rest ? namesIn(pattern.rest) : [])];
    }
  }
}

export interface Variable extends Located {
  readonly pattern: Pattern<Name>;
  /** `let a;` gives the literal `undefined`, as JavaScript does. */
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

/** `function f() { … }`. The function is there from the start of its block. */
export interface FunctionDeclaration extends Located {
  readonly kind: 'function declaration';
  readonly name: string;
  /** Whether some code of the file can put another value into the variable of the function. */
  readonly isAssigned: boolean;
  readonly function: FunctionTree;
}

/** A statement that can stand alone behind an `if`, a loop or a label. A declaration there would belong to no block. */
export type Branch = Exclude<Statement, Declaration | FunctionDeclaration>;

export interface If extends Located {
  readonly kind: 'if';
  readonly condition: Expression;
  readonly whenTrue: Branch;
  readonly whenFalse: Branch | undefined;
}

/** `while (condition) body`, or `do body while (condition)`, whose body runs before the first question. */
export interface While extends Located {
  readonly kind: 'while' | 'do';
  readonly condition: Expression;
  readonly body: Branch;
}

/** `for (initial; condition; update) body`. */
export interface For extends Located {
  readonly kind: 'for';
  readonly initial: Declaration | ExpressionStatement | undefined;
  readonly condition: Expression | undefined;
  readonly update: Expression | undefined;
  readonly body: Branch;
}

/** What takes the value of each turn: new variables, or targets that are there already. */
export type LoopTarget =
  | { readonly kind: 'declared'; readonly isConst: boolean; readonly pattern: Pattern<Name> }
  | { readonly kind: 'assigned'; readonly pattern: Pattern<Name | Member> };

/** `for (target of source) body` goes through the elements, and `for (target in source) body` through the names. */
export interface ForEach extends Located {
  readonly kind: 'for each';
  readonly over: 'elements' | 'names';
  readonly target: LoopTarget;
  readonly source: Expression;
  readonly body: Branch;
}

/** `break` or `continue`, with or without a label. */
export interface Jump extends Located {
  readonly kind: 'break' | 'continue';
  readonly label: string | undefined;
}

/** `label: body`. */
export interface Labelled extends Located {
  readonly kind: 'labelled';
  readonly label: string;
  readonly body: Branch;
}

export interface SwitchClause extends Located {
  /** Nothing for `default`. */
  readonly test: Expression | undefined;
  readonly statements: readonly Statement[];
}

export interface Switch extends Located {
  readonly kind: 'switch';
  readonly value: Expression;
  readonly clauses: readonly SwitchClause[];
}

export interface Throw extends Located {
  readonly kind: 'throw';
  readonly value: Expression;
}

export interface Catch extends Located {
  /** Nothing for `catch { … }`. */
  readonly pattern: Pattern<Name> | undefined;
  readonly body: Block;
}

export interface Try extends Located {
  readonly kind: 'try';
  readonly body: Block;
  readonly handler: Catch | undefined;
  readonly last: Block | undefined;
}

/** `;` alone. */
export interface Empty extends Located {
  readonly kind: 'empty';
}

export type Statement =
  | Declaration | FunctionDeclaration | Return | Block | ExpressionStatement | If
  | While | For | ForEach | Jump | Labelled | Switch | Throw | Try | Empty;

/** A function with something in it that the reader does not know. A file can have a function that no request reaches, so only a call of it is refused. */
export interface UnreadFunction extends Located {
  readonly kind: 'unread';
  /** What the reader does not know, with its line. */
  readonly reason: string;
}

/** A function that the reader knows from its parameters to its end. */
export interface ReadFunction extends Located {
  readonly kind: 'read';
  readonly isAsync: boolean;
  readonly parameters: readonly PatternPart<Name>[];
  /** What takes the values after the last parameter: `...rest`. */
  readonly rest: Pattern<Name> | undefined;
  /** The names of parameters that some code of the file can assign. */
  readonly assigned: ReadonlySet<string>;
  readonly body: Block;
}

export type FunctionTree = ReadFunction | UnreadFunction;

/** Another file or a library that a file needs, as it stands behind `from`. */
export interface Request extends Located {
  readonly specifier: string;
}

/** `import { imported as local } from 'specifier'`, or `import local from 'specifier'` for the export `default`. */
interface NamedImport extends Request {
  readonly kind: 'name';
  readonly local: string;
  readonly imported: string;
}

/** `import * as local from 'specifier'`. */
interface NamespaceImport extends Request {
  readonly kind: 'namespace';
  readonly local: string;
}

export type Import = NamedImport | NamespaceImport;

/** `export { local as exported }`, `export const exported = …`, or `export default …`, whose variable has the name `default`, as no other one can. */
interface LocalExport extends Located {
  readonly kind: 'local';
  readonly exported: string;
  readonly local: string;
}

/** `export { imported as exported } from 'specifier'`. */
interface ForwardedExport extends Request {
  readonly kind: 'forwarded';
  readonly exported: string;
  readonly imported: string;
}

/** `export * as exported from 'specifier'`. */
interface NamespaceExport extends Request {
  readonly kind: 'namespace';
  readonly exported: string;
}

/** `export * from 'specifier'`: every name but `default`. */
interface AllExport extends Request {
  readonly kind: 'all';
}

export type Export = LocalExport | ForwardedExport | NamespaceExport | AllExport;

/** One file of an app. */
export interface ModuleTree extends Located {
  /** In the order of the file. An import of no names, or of types alone inside its braces, is here too, because JavaScript runs that file. */
  readonly requests: readonly Request[];
  readonly imports: readonly Import[];
  readonly exports: readonly Export[];
  readonly statements: readonly Statement[];
  /** Every function of the file that the reader could not read, also one inside another function. */
  readonly unread: readonly UnreadFunction[];
}
