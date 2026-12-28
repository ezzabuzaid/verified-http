import { basename } from 'node:path';
import ts from 'typescript';
import { Refusal } from '../check/refusal.ts';
import { readParts, refuse } from './parts.ts';
import type { Parts, Syntax } from './parts.ts';
import { Line, namesIn } from './tree.ts';
import type {
  ArithmeticOperator, BinaryOperator, Block, Branch, Catch, Declaration, Export, Expression, FunctionDeclaration, FunctionTree, Import, ListPattern, Literal, LogicalOperator, LoopTarget,
  Member, ModuleTree, Name, ObjectPattern, Pattern, PatternPart, Property, PropertyPattern, ReadFunction, Request, Spread, Statement, SwitchClause, UnaryOperator, UnreadFunction, Update, Variable,
} from './tree.ts';

const K = ts.SyntaxKind;

/** The first name of each kind. TypeScript gives some kinds a second one, such as `FirstStatement` for `VariableStatement`. */
const KIND_NAMES = new Map<ts.SyntaxKind, string>();
for (const [name, kind] of Object.entries(K)) if (typeof kind === 'number' && !KIND_NAMES.has(kind)) KIND_NAMES.set(kind, name);

/** The operators that the interpreter has a meaning for. The reader refuses every other one by its sign. */
const BINARY_OPERATORS: ReadonlyMap<ts.SyntaxKind, BinaryOperator> = new Map<ts.SyntaxKind, BinaryOperator>([
  [K.PlusToken, '+'],
  [K.MinusToken, '-'],
  [K.AsteriskToken, '*'],
  [K.SlashToken, '/'],
  [K.PercentToken, '%'],
  [K.LessThanToken, '<'],
  [K.LessThanEqualsToken, '<='],
  [K.GreaterThanToken, '>'],
  [K.GreaterThanEqualsToken, '>='],
  [K.EqualsEqualsEqualsToken, '==='],
  [K.ExclamationEqualsEqualsToken, '!=='],
  [K.EqualsEqualsToken, '=='],
  [K.ExclamationEqualsToken, '!='],
]);

const LOGICAL_OPERATORS: ReadonlyMap<ts.SyntaxKind, LogicalOperator> = new Map<ts.SyntaxKind, LogicalOperator>([
  [K.AmpersandAmpersandToken, '&&'],
  [K.BarBarToken, '||'],
  [K.QuestionQuestionToken, '??'],
]);

const PREFIX_OPERATORS: ReadonlyMap<ts.SyntaxKind, UnaryOperator> = new Map<ts.SyntaxKind, UnaryOperator>([
  [K.MinusToken, '-'],
  [K.PlusToken, '+'],
  [K.ExclamationToken, '!'],
]);

const COMPOUND_ASSIGNMENTS: ReadonlyMap<ts.SyntaxKind, ArithmeticOperator> = new Map<ts.SyntaxKind, ArithmeticOperator>([
  [K.PlusEqualsToken, '+'],
  [K.MinusEqualsToken, '-'],
  [K.AsteriskEqualsToken, '*'],
  [K.SlashEqualsToken, '/'],
  [K.PercentEqualsToken, '%'],
]);

const LOGICAL_ASSIGNMENTS: ReadonlyMap<ts.SyntaxKind, LogicalOperator> = new Map<ts.SyntaxKind, LogicalOperator>([
  [K.AmpersandAmpersandEqualsToken, '&&'],
  [K.BarBarEqualsToken, '||'],
  [K.QuestionQuestionEqualsToken, '??'],
]);

const UPDATES: ReadonlyMap<ts.SyntaxKind, Update['operator']> = new Map<ts.SyntaxKind, Update['operator']>([
  [K.PlusPlusToken, '+'],
  [K.MinusMinusToken, '-'],
]);

/** Types that stand as a statement of their own. Node.js takes them away before the code runs. */
function isType(statement: ts.Statement): statement is ts.InterfaceDeclaration | ts.TypeAliasDeclaration {
  // An interface can be the default export, and then the file has no default that an import could find.
  return (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) && !statement.modifiers?.some(({ kind }) => kind === K.DefaultKeyword);
}

/** The variable behind `export default …`. No variable of an app can have this name. */
const DEFAULT = 'default';

/** Flags that say only which grammar the parser was in when it met the node: that of JavaScript for a `.js` file. */
const GRAMMAR_FLAGS =
  ts.NodeFlags.JavaScriptFile | ts.NodeFlags.DisallowInContext | ts.NodeFlags.YieldContext | ts.NodeFlags.DecoratorContext | ts.NodeFlags.AwaitContext | ts.NodeFlags.DisallowConditionalTypesContext;

/** What a node writes to: the left side of an assignment, the operand of `++`, or the target of a loop. Gives nothing for a node that writes to nothing. */
function writtenBy(node: ts.Node): ts.Node | undefined {
  if (ts.isBinaryExpression(node)) return node.operatorToken.kind >= K.FirstAssignment && node.operatorToken.kind <= K.LastAssignment ? node.left : undefined;
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) return UPDATES.has(node.operator) ? node.operand : undefined;
  return (ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer) ? node.initializer : undefined;
}

/**
 * Every name that some code of a file can assign, also code that the reader refuses. A name is here for each variable that has it, and also when it only stands inside a target, as `a` in `a[b] = 1`.
 * No other file can assign a variable of this one, and a module has no `with` and no `arguments` that write to a parameter.
 */
function namesAssignedIn(file: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  const add = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) names.add(node.text);
    ts.forEachChild(node, add);
  };
  const visit = (node: ts.Node): void => {
    const target = writtenBy(node);
    if (target) add(target);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names;
}

/** One parsed file of an app. */
export class ParsedFile implements Syntax<ts.Node> {
  readonly #file: ts.SourceFile;
  #assigned: ReadonlySet<string> | undefined;

  /** @param path the path of the file. Its last part stands in each reason. */
  constructor(source: string, path: string) {
    this.#file = ts.createSourceFile(path, source, ts.ScriptTarget.ESNext, true);
    // The parser goes on after an error and leaves out what it did not understand.
    const [error] = ts.transpileModule(source, { fileName: path, reportDiagnostics: true, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext } }).diagnostics ?? [];
    if (error) refuse(`the file has a syntax error: ${ts.flattenDiagnosticMessageText(error.messageText, ' ')}${this.#lineAt(error.start ?? 0).describe()}`);
  }

  get statements(): readonly ts.Statement[] {
    return this.#file.statements;
  }

  /** Whether some code of the file can assign a variable with this name after its declaration. */
  isAssigned(name: string): boolean {
    this.#assigned ??= namesAssignedIn(this.#file);
    return this.#assigned.has(name);
  }

  /** Where a reason points that is about the whole file. */
  get start(): Line {
    return this.#lineAt(0);
  }

  kindOf(node: ts.Node): string {
    return KIND_NAMES.get(node.kind) ?? `node of the kind ${node.kind}`;
  }

  lineOf(node: ts.Node): Line {
    return this.#lineAt(node.getStart(this.#file));
  }

  flagsOf(node: ts.Node): readonly string[] {
    const flags: string[] = [];
    for (let left = node.flags & ~GRAMMAR_FLAGS; left !== 0; left &= left - 1) {
      const lowest = left & -left;
      flags.push(ts.NodeFlags[lowest] ?? String(lowest));
    }
    return flags;
  }

  #lineAt(position: number): Line {
    return new Line(basename(this.#file.fileName), this.#file.getLineAndCharacterOfPosition(position).line + 1);
  }
}

/**
 * Turns the nodes of TypeScript into the tree of the interpreter. It refuses every node and every part of a node that it does not know.
 * It takes the type of a variable, a parameter or a result and drops it, as Node.js does.
 */
class Reader {
  readonly #file: ParsedFile;
  /** Whether the code that is read now stands in the body of an async function. */
  #mayAwait = false;
  /** The functions that are not read, when one of them does not end the reading. */
  #unread: UnreadFunction[] | undefined;

  constructor(file: ParsedFile) {
    this.#file = file;
  }

  /** The handler of a file that has nothing else: `export default async function handler(…) { … }`. */
  handler(): FunctionTree {
    const [statement, other] = this.#file.statements;
    if (!statement) return refuse(`the file has no handler${this.#file.start.describe()}`);
    if (!ts.isFunctionDeclaration(statement)) return this.#unknown(statement);
    const handler = this.#parts(statement, (parts): FunctionTree => {
      const modifiers = (parts.take('modifiers') ?? []).map((modifier) => modifier.kind);
      if (modifiers.join() !== [K.ExportKeyword, K.DefaultKeyword, K.AsyncKeyword].join()) return refuse(`the interpreter reads only one function of a file, the async one that is its default export${this.#describeLine(statement)}`);
      // The function gets no variable for its own name yet, so a read of the name is refused, as the read of every unknown name.
      parts.take('name');
      parts.take('type');
      return this.#function(true, parts.take('parameters'), parts.take('body'), statement);
    });
    return other ? this.#unknown(other) : handler;
  }

  #parts<Node extends ts.Node, Result>(node: Node, read: (parts: Parts<Node>) => Result): Result {
    return readParts(node, this.#file, read);
  }

  #describeLine(node: ts.Node): string {
    return this.#file.lineOf(node).describe();
  }

  #unknown(node: ts.Node): never {
    return refuse(`the interpreter does not read ${this.#file.kindOf(node)}${this.#describeLine(node)}`);
  }

  /** Something in a function that the reader does not know costs only the innermost function around it. */
  #function(isAsync: boolean, parameterNodes: readonly ts.ParameterDeclaration[], body: ts.ConciseBody | undefined, node: ts.Node): FunctionTree {
    const outer = this.#mayAwait;
    try {
      return this.#wholeFunction(isAsync, parameterNodes, body, node);
    } catch (error) {
      if (!this.#unread || !(error instanceof Refusal)) throw error;
      const unread: UnreadFunction = { kind: 'unread', reason: error.message, line: this.#file.lineOf(node) };
      this.#unread.push(unread);
      return unread;
    } finally {
      this.#mayAwait = outer;
    }
  }

  /** @param body a block, or the expression that an arrow gives */
  #wholeFunction(isAsync: boolean, parameterNodes: readonly ts.ParameterDeclaration[], body: ts.ConciseBody | undefined, node: ts.Node): ReadFunction {
    const line = this.#file.lineOf(node);
    // No parameter may have an `await`, also those of an async function.
    this.#mayAwait = false;
    const parameters: PatternPart<Name>[] = [];
    let rest: Pattern<Name> | undefined;
    for (const parameter of parameterNodes) {
      // JavaScript does not load such a file, and the parser of TypeScript does not say so.
      if (rest) return refuse(`a parameter stands after the rest parameter${this.#describeLine(parameter)}`);
      this.#parts(parameter, (parts) => {
        parts.take('type');
        // `a?: number` says something about the type only.
        parts.take('questionToken');
        const isRest = this.#hasDots(parts.take('dotDotDotToken'));
        const pattern = this.#newNames(parts.take('name'));
        // `this` in the place of a parameter is only a type. JavaScript gives the first value to the next parameter.
        if (pattern.kind === 'single' && pattern.target.name === 'this') refuse(`the interpreter does not read a parameter with the name "this"${this.#describeLine(parameter)}`);
        const whenMissing = isRest ? undefined : this.#optional(parts.take('initializer'));
        if (isRest) rest = pattern;
        else parameters.push({ pattern, whenMissing, line: this.#file.lineOf(parameter) });
      });
    }
    if (!body) return refuse(`a function must have a body${line.describe()}`);
    const names = [...parameters.map(({ pattern }) => pattern), ...(rest ? [rest] : [])].flatMap(namesIn);
    this.#assertDeclaredOnce(names);
    this.#mayAwait = isAsync;
    const block = ts.isBlock(body) ? this.#block(body, names) : this.#result(body);
    const assigned = new Set(names.map(({ name }) => name).filter((name) => this.#file.isAssigned(name)));
    return { kind: 'read', isAsync, parameters, rest, assigned, body: block, line };
  }

  /** The expression that an arrow gives, as a body with one `return`. */
  #result(expression: ts.Expression): Block {
    const value = this.#expression(expression);
    return { kind: 'block', statements: [{ kind: 'return', value, line: value.line }], line: value.line };
  }

  /** Whether the word `async` stands in front of a function. Every other word there is refused. */
  #isAsync(modifiers: readonly ts.ModifierLike[] | undefined, node: ts.Node): boolean {
    const other = modifiers?.find(({ kind }) => kind !== K.AsyncKeyword);
    if (other) refuse(`the interpreter does not read the word "${other.getText()}" of ${this.#file.kindOf(node)}${this.#describeLine(node)}`);
    return modifiers?.some(({ kind }) => kind === K.AsyncKeyword) ?? false;
  }

  #hasDots(dots: ts.DotDotDotToken | undefined): boolean {
    return dots !== undefined && this.#token(dots) === K.DotDotDotToken;
  }

  #optional(expression: ts.Expression | undefined): Expression | undefined {
    return expression && this.#expression(expression);
  }

  /** The names of new variables: one, or a pattern of them. */
  #newNames(name: ts.BindingName): Pattern<Name> {
    const line = this.#file.lineOf(name);
    if (ts.isIdentifier(name)) return { kind: 'single', target: { kind: 'name', name: this.#text(name), line }, line };
    if (ts.isObjectBindingPattern(name)) {
      return this.#parts(name, (parts): ObjectPattern<Name> => {
        const properties: PropertyPattern<Name>[] = [];
        let rest: Pattern<Name> | undefined;
        for (const element of parts.take('elements')) {
          this.#assertRestIsLast(rest, element);
          this.#parts(element, (own) => {
            const isRest = this.#hasDots(own.take('dotDotDotToken'));
            const variable = own.take('name');
            const pattern = this.#newNames(variable);
            if (isRest) {
              rest = pattern;
              return;
            }
            const property = own.take('propertyName') ?? (ts.isIdentifier(variable) ? variable : this.#unknown(element));
            properties.push({ name: this.#propertyName(property), pattern, whenMissing: this.#optional(own.take('initializer')), line: this.#file.lineOf(element) });
          });
        }
        return { kind: 'object pattern', properties, rest, line };
      });
    }
    return this.#parts(name, (parts): ListPattern<Name> => {
      const elements: (PatternPart<Name> | undefined)[] = [];
      let rest: Pattern<Name> | undefined;
      for (const element of parts.take('elements')) {
        this.#assertRestIsLast(rest, element);
        if (ts.isOmittedExpression(element)) {
          elements.push(this.#parts(element, () => undefined));
          continue;
        }
        this.#parts(element, (own) => {
          const isRest = this.#hasDots(own.take('dotDotDotToken'));
          const pattern = this.#newNames(own.take('name'));
          if (isRest) rest = pattern;
          else elements.push({ pattern, whenMissing: this.#optional(own.take('initializer')), line: this.#file.lineOf(element) });
        });
      }
      return { kind: 'list pattern', elements, rest, line };
    });
  }

  /** What an assignment writes to: a name, a property, or a pattern of them. TypeScript reads a pattern here as the literal of a list or an object. */
  #target(expression: ts.Expression): Pattern<Name | Member> {
    const line = this.#file.lineOf(expression);
    if (ts.isObjectLiteralExpression(expression)) {
      return this.#parts(expression, (parts): ObjectPattern<Name | Member> => {
        const properties: PropertyPattern<Name | Member>[] = [];
        let rest: Pattern<Name | Member> | undefined;
        for (const each of parts.take('properties')) {
          this.#assertRestIsLast(rest, each);
          if (ts.isSpreadAssignment(each)) {
            rest = this.#parts(each, (own) => ({ kind: 'single', target: this.#place(own.take('expression')), line: this.#file.lineOf(each) }));
          } else if (ts.isShorthandPropertyAssignment(each)) {
            properties.push(this.#parts(each, (own) => this.#shorthandTarget(each, own.take('name'), own.take('equalsToken'), own.take('objectAssignmentInitializer'))));
          } else if (ts.isPropertyAssignment(each)) {
            properties.push(this.#parts(each, (own) => ({ name: this.#propertyName(own.take('name')), ...this.#targetWithDefault(own.take('initializer')) })));
          } else {
            this.#unknown(each);
          }
        }
        return { kind: 'object pattern', properties, rest, line };
      });
    }
    if (ts.isArrayLiteralExpression(expression)) {
      return this.#parts(expression, (parts): ListPattern<Name | Member> => {
        const elements: (PatternPart<Name | Member> | undefined)[] = [];
        let rest: Pattern<Name | Member> | undefined;
        for (const each of parts.take('elements')) {
          this.#assertRestIsLast(rest, each);
          if (ts.isOmittedExpression(each)) elements.push(this.#parts(each, () => undefined));
          else if (ts.isSpreadElement(each)) rest = this.#parts(each, (own) => this.#target(own.take('expression')));
          else elements.push(this.#targetWithDefault(each));
        }
        return { kind: 'list pattern', elements, rest, line };
      });
    }
    return { kind: 'single', target: this.#place(expression), line };
  }

  /** `{ a }` or `{ a = 1 }` as a target. */
  #shorthandTarget(node: ts.Node, name: ts.Identifier, equals: ts.EqualsToken | undefined, whenMissing: ts.Expression | undefined): PropertyPattern<Name> {
    if (equals) this.#token(equals);
    const line = this.#file.lineOf(node);
    const text = this.#text(name);
    return { name: { kind: 'literal', value: text, line }, pattern: { kind: 'single', target: { kind: 'name', name: text, line }, line }, whenMissing: this.#optional(whenMissing), line };
  }

  #targetWithDefault(expression: ts.Expression): PatternPart<Name | Member> {
    const line = this.#file.lineOf(expression);
    if (!ts.isBinaryExpression(expression) || expression.operatorToken.kind !== K.EqualsToken) return { pattern: this.#target(expression), whenMissing: undefined, line };
    return this.#parts(expression, (parts) => {
      this.#token(parts.take('operatorToken'));
      return { pattern: this.#target(parts.take('left')), whenMissing: this.#expression(parts.take('right')), line };
    });
  }

  /** One name or one property that is written. */
  #place(expression: ts.Expression): Name | Member {
    const place = this.#expression(expression);
    return place.kind === 'name' || place.kind === 'member' ? place : refuse(`the interpreter does not read a write to ${this.#file.kindOf(expression)}${this.#describeLine(expression)}`);
  }

  /** JavaScript does not load a file with something behind `...rest`, and the parser of TypeScript does not say so. */
  #assertRestIsLast(rest: object | undefined, next: ts.Node): void {
    if (rest) refuse(`something stands after the rest of a pattern${this.#describeLine(next)}`);
  }

  #text(name: ts.Identifier): string {
    return this.#parts(name, (parts) => ts.unescapeLeadingUnderscores(parts.take('escapedText')));
  }

  /** The name of a property as an expression: a word is a literal, and `[a]` is what stands in the brackets. */
  #propertyName(name: ts.PropertyName): Expression {
    const line = this.#file.lineOf(name);
    if (ts.isIdentifier(name)) return { kind: 'literal', value: this.#text(name), line };
    if (ts.isComputedPropertyName(name)) return this.#parts(name, (parts) => this.#expression(parts.take('expression')));
    return ts.isStringLiteral(name) || ts.isNumericLiteral(name) ? this.#expression(name) : this.#unknown(name);
  }

  #assertDeclaredOnce(declared: readonly Name[]): void {
    const names = new Set<string>();
    for (const { name, line } of declared) {
      // JavaScript does not load such a file, and the parser of TypeScript does not say so.
      if (names.has(name)) refuse(`the name "${name}" is declared twice in one block${line.describe()}`);
      names.add(name);
    }
  }

  /** The statements of one block. @param outer the names that the block shares: the parameters of its function, or what its `catch` declares */
  #statements(nodes: readonly ts.Statement[], outer: readonly Name[] = []): readonly Statement[] {
    const statements = nodes.map((each) => this.#statement(each));
    this.#assertDeclaredOnce([...outer, ...statements.flatMap((each) => this.#declaredBy(each))]);
    return statements;
  }

  /** The names that a statement gives to its block. */
  #declaredBy(statement: Statement): readonly Name[] {
    if (statement.kind === 'declaration') return statement.variables.flatMap(({ pattern }) => namesIn(pattern));
    return statement.kind === 'function declaration' ? [{ kind: 'name', name: statement.name, line: statement.line }] : [];
  }

  #block(block: ts.Block, outer?: readonly Name[]): Block {
    return this.#parts(block, (parts) => ({ kind: 'block', statements: this.#statements(parts.take('statements'), outer), line: this.#file.lineOf(block) }));
  }

  #statement(statement: ts.Statement): Statement {
    const line = this.#file.lineOf(statement);
    if (ts.isBlock(statement)) return this.#block(statement);
    if (ts.isVariableStatement(statement)) return this.#parts(statement, (parts) => this.#declaration(parts.take('declarationList')));
    if (ts.isReturnStatement(statement)) {
      return this.#parts(statement, (parts) => {
        const value = parts.take('expression');
        return { kind: 'return', value: value ? this.#expression(value) : { kind: 'literal', value: undefined, line }, line };
      });
    }
    if (ts.isExpressionStatement(statement)) return this.#parts(statement, (parts) => ({ kind: 'expression statement', expression: this.#expression(parts.take('expression')), line }));
    if (ts.isIfStatement(statement)) {
      return this.#parts(statement, (parts) => {
        const condition = this.#expression(parts.take('expression'));
        const whenTrue = this.#branch(parts.take('thenStatement'), 'an "if"');
        const otherwise = parts.take('elseStatement');
        return { kind: 'if', condition, whenTrue, whenFalse: otherwise && this.#branch(otherwise, 'an "if"'), line };
      });
    }
    if (ts.isWhileStatement(statement) || ts.isDoStatement(statement)) {
      const kind = ts.isDoStatement(statement) ? 'do' : 'while';
      return this.#parts<ts.WhileStatement | ts.DoStatement, Statement>(statement, (parts) => ({ kind, condition: this.#expression(parts.take('expression')), body: this.#loopBody(parts.take('statement')), line }));
    }
    if (ts.isForStatement(statement)) {
      return this.#parts(statement, (parts) => {
        const initial = parts.take('initializer');
        return {
          kind: 'for',
          initial: initial && (ts.isVariableDeclarationList(initial) ? this.#forDeclaration(initial) : { kind: 'expression statement', expression: this.#expression(initial), line }),
          condition: this.#optional(parts.take('condition')),
          update: this.#optional(parts.take('incrementor')),
          body: this.#loopBody(parts.take('statement')),
          line,
        };
      });
    }
    if (ts.isForOfStatement(statement) || ts.isForInStatement(statement)) {
      const over = ts.isForOfStatement(statement) ? 'elements' : 'names';
      return this.#parts<ts.ForInOrOfStatement, Statement>(statement, (parts) => ({ kind: 'for each', over, target: this.#loopTarget(parts.take('initializer')), source: this.#expression(parts.take('expression')), body: this.#loopBody(parts.take('statement')), line }));
    }
    if (ts.isBreakStatement(statement) || ts.isContinueStatement(statement)) {
      const kind = ts.isBreakStatement(statement) ? 'break' : 'continue';
      return this.#parts<ts.BreakOrContinueStatement, Statement>(statement, (parts) => {
        const label = parts.take('label');
        return { kind, label: label && this.#text(label), line };
      });
    }
    if (ts.isLabeledStatement(statement)) return this.#parts(statement, (parts) => ({ kind: 'labelled', label: this.#text(parts.take('label')), body: this.#branch(parts.take('statement'), 'a label'), line }));
    if (ts.isSwitchStatement(statement)) {
      return this.#parts(statement, (parts) => {
        // The type checker of TypeScript keeps a note of its own here, and the parser sets it to false.
        parts.take('possiblyExhaustive');
        const value = this.#expression(parts.take('expression'));
        return { kind: 'switch', value, clauses: this.#parts(parts.take('caseBlock'), (block) => this.#clauses(block.take('clauses'))), line };
      });
    }
    if (ts.isThrowStatement(statement)) return this.#parts(statement, (parts) => ({ kind: 'throw', value: this.#expression(parts.take('expression')), line }));
    if (ts.isTryStatement(statement)) {
      return this.#parts(statement, (parts) => {
        const body = this.#block(parts.take('tryBlock'));
        const handler = parts.take('catchClause');
        const last = parts.take('finallyBlock');
        return { kind: 'try', body, handler: handler && this.#catch(handler), last: last && this.#block(last), line };
      });
    }
    if (ts.isEmptyStatement(statement)) return this.#parts(statement, () => ({ kind: 'empty', line }));
    if (ts.isFunctionDeclaration(statement)) return this.#parts(statement, (parts) => this.#functionDeclaration(statement, parts, parts.take('modifiers'), undefined));
    if (isType(statement)) return { kind: 'empty', line };
    if (ts.isEnumDeclaration(statement)) return refuse(`the interpreter does not read EnumDeclaration${line.describe()}. Use a union of literals, or an object with "as const"`);
    return this.#unknown(statement);
  }

  /**
   * @param modifiers the words in front of the function, without those that export it
   * @param withoutName the name of the variable for a function that has no name of its own
   */
  #functionDeclaration(statement: ts.FunctionDeclaration, parts: Parts<ts.FunctionDeclaration>, modifiers: readonly ts.ModifierLike[] | undefined, withoutName: string | undefined): FunctionDeclaration {
    const isAsync = this.#isAsync(modifiers, statement);
    parts.take('typeParameters');
    parts.take('type');
    const own = parts.take('name');
    const name = own ? this.#text(own) : (withoutName ?? this.#unknown(statement));
    return { kind: 'function declaration', name, isAssigned: this.#file.isAssigned(name), function: this.#function(isAsync, parts.take('parameters'), parts.take('body'), statement), line: this.#file.lineOf(statement) };
  }

  /** A whole file of an app: what it imports and exports, and its code. */
  module(): ModuleTree {
    const unread: UnreadFunction[] = [];
    this.#unread = unread;
    const requests: Request[] = [];
    const imports: Import[] = [];
    const exports: Export[] = [];
    const statements: Statement[] = [];
    for (const statement of this.#file.statements) {
      if (ts.isImportDeclaration(statement)) {
        // Node.js takes an import of types alone away, and no file is read for it.
        if (!statement.importClause?.isTypeOnly) this.#import(statement, requests, imports);
      } else if (ts.isExportDeclaration(statement)) {
        if (!statement.isTypeOnly) this.#export(statement, requests, exports);
      } else if (ts.isExportAssignment(statement)) {
        statements.push(this.#exportedValue(statement));
        exports.push({ kind: 'local', exported: DEFAULT, local: DEFAULT, line: this.#file.lineOf(statement) });
      } else if (ts.isVariableStatement(statement) || ts.isFunctionDeclaration(statement)) {
        statements.push(this.#declarationOfFile(statement, exports));
      } else {
        statements.push(this.#statement(statement));
      }
    }
    this.#assertDeclaredOnce([...imports.map(({ local, line }): Name => ({ kind: 'name', name: local, line })), ...statements.flatMap((each) => this.#declaredBy(each))]);
    this.#assertExportedOnce(exports);
    return { requests, imports, exports, statements, unread, line: this.#file.start };
  }

  /** JavaScript does not load a file that exports one name twice, and the parser of TypeScript does not say so. */
  #assertExportedOnce(exports: readonly Export[]): void {
    const names = new Set<string>();
    for (const each of exports) {
      if (each.kind === 'all') continue;
      if (names.has(each.exported)) refuse(`the name "${each.exported}" is exported twice${each.line.describe()}`);
      names.add(each.exported);
    }
  }

  /** Variables or a function that stand directly in the file, with or without `export`. */
  #declarationOfFile(statement: ts.VariableStatement | ts.FunctionDeclaration, exports: Export[]): Declaration | FunctionDeclaration {
    const line = this.#file.lineOf(statement);
    const isExported = statement.modifiers?.some(({ kind }) => kind === K.ExportKeyword) ?? false;
    const isDefault = statement.modifiers?.some(({ kind }) => kind === K.DefaultKeyword) ?? false;
    const others = statement.modifiers?.filter(({ kind }) => kind !== K.ExportKeyword && kind !== K.DefaultKeyword);
    if (ts.isFunctionDeclaration(statement)) {
      const declared = this.#parts(statement, (parts) => {
        parts.take('modifiers');
        return this.#functionDeclaration(statement, parts, others, isDefault ? DEFAULT : undefined);
      });
      if (isExported) exports.push({ kind: 'local', exported: isDefault ? DEFAULT : declared.name, local: declared.name, line });
      return declared;
    }
    const declared = this.#parts(statement, (parts) => {
      parts.take('modifiers');
      const [other] = others ?? [];
      if (other) refuse(`the interpreter does not read the word "${other.getText()}" of ${this.#file.kindOf(statement)}${line.describe()}`);
      return this.#declaration(parts.take('declarationList'));
    });
    if (isExported) for (const { name, line: at } of this.#declaredBy(declared)) exports.push({ kind: 'local', exported: name, local: name, line: at });
    return declared;
  }

  /** `export default value;` as a constant. */
  #exportedValue(statement: ts.ExportAssignment): Declaration {
    const line = this.#file.lineOf(statement);
    return this.#parts(statement, (parts) => {
      const initial = this.#expression(parts.take('expression'));
      const pattern: Pattern<Name> = { kind: 'single', target: { kind: 'name', name: DEFAULT, line }, line };
      return { kind: 'declaration', isConst: true, variables: [{ pattern, initial, line }], line };
    });
  }

  #specifier(expression: ts.Expression): string {
    return ts.isStringLiteral(expression) ? this.#parts(expression, (parts) => parts.take('text')) : this.#unknown(expression);
  }

  /** The name of an export: a word, or a text as in `export { a as 'b c' }`. */
  #exportName(name: ts.ModuleExportName): string {
    return ts.isIdentifier(name) ? this.#text(name) : this.#specifier(name);
  }

  #import(statement: ts.ImportDeclaration, requests: Request[], imports: Import[]): void {
    this.#parts(statement, (parts) => {
      const line = this.#file.lineOf(statement);
      const specifier = this.#specifier(parts.take('moduleSpecifier'));
      requests.push({ specifier, line });
      const clause = parts.take('importClause');
      if (!clause) return;
      this.#parts(clause, (own) => {
        own.take('isTypeOnly');
        const name = own.take('name');
        if (name) imports.push({ kind: 'name', local: this.#text(name), imported: DEFAULT, specifier, line });
        const bindings = own.take('namedBindings');
        if (!bindings) return;
        if (ts.isNamespaceImport(bindings)) {
          imports.push({ kind: 'namespace', local: this.#parts(bindings, (namespace) => this.#text(namespace.take('name'))), specifier, line });
          return;
        }
        for (const element of this.#parts(bindings, (named) => named.take('elements'))) {
          if (element.isTypeOnly) continue;
          this.#parts(element, (one) => {
            one.take('isTypeOnly');
            const local = this.#text(one.take('name'));
            const imported = one.take('propertyName');
            imports.push({ kind: 'name', local, imported: imported ? this.#exportName(imported) : local, specifier, line: this.#file.lineOf(element) });
          });
        }
      });
    });
  }

  #export(statement: ts.ExportDeclaration, requests: Request[], exports: Export[]): void {
    this.#parts(statement, (parts) => {
      const line = this.#file.lineOf(statement);
      parts.take('isTypeOnly');
      const from = parts.take('moduleSpecifier');
      const specifier = from && this.#specifier(from);
      if (specifier !== undefined) requests.push({ specifier, line });
      const clause = parts.take('exportClause');
      if (!clause || ts.isNamespaceExport(clause)) {
        if (specifier === undefined) return this.#unknown(statement);
        const exported = clause && this.#parts(clause, (namespace) => this.#exportName(namespace.take('name')));
        exports.push(exported === undefined ? { kind: 'all', specifier, line } : { kind: 'namespace', exported, specifier, line });
        return;
      }
      for (const element of this.#parts(clause, (named) => named.take('elements'))) {
        if (element.isTypeOnly) continue;
        this.#parts(element, (one) => {
          one.take('isTypeOnly');
          const at = this.#file.lineOf(element);
          const exported = this.#exportName(one.take('name'));
          const property = one.take('propertyName');
          const name = property ? this.#exportName(property) : exported;
          exports.push(specifier === undefined ? { kind: 'local', exported, local: name, line: at } : { kind: 'forwarded', exported, imported: name, specifier, line: at });
        });
      }
    });
  }

  /** @param owner what the statement stands behind, such as `an "if"` */
  #branch(statement: ts.Statement, owner: string): Branch {
    // Without the type the next statement would stand there.
    if (isType(statement)) return this.#unknown(statement);
    const branch = this.#statement(statement);
    // JavaScript does not load such a file, and the parser of TypeScript does not say so.
    return branch.kind === 'declaration' || branch.kind === 'function declaration' ? refuse(`a declaration stands behind ${owner} without a block${branch.line.describe()}`) : branch;
  }

  #loopBody(statement: ts.Statement): Branch {
    return this.#branch(statement, 'a loop');
  }

  #forDeclaration(list: ts.VariableDeclarationList): Declaration {
    const declaration = this.#declaration(list);
    this.#assertDeclaredOnce(declaration.variables.flatMap(({ pattern }) => namesIn(pattern)));
    return declaration;
  }

  /** What stands before `of` or `in`. */
  #loopTarget(initial: ts.ForInitializer): LoopTarget {
    if (!ts.isVariableDeclarationList(initial)) return { kind: 'assigned', pattern: this.#target(initial) };
    return this.#parts(initial, (parts): LoopTarget => {
      const isConst = this.#isConst(parts, initial);
      const [variable, other] = parts.take('declarations');
      if (!variable || other) return refuse(`a loop over a list declares one variable or one pattern${this.#describeLine(initial)}`);
      const pattern = this.#withoutInitial(variable);
      this.#assertDeclaredOnce(namesIn(pattern));
      return { kind: 'declared', isConst, pattern };
    });
  }

  /** The names of a variable that gets its value from a loop or a `catch`. An initial value is a part that nobody takes, so it is refused. */
  #withoutInitial(variable: ts.VariableDeclaration): Pattern<Name> {
    return this.#parts(variable, (parts) => {
      parts.take('type');
      return this.#newNames(parts.take('name'));
    });
  }

  #clauses(nodes: readonly ts.CaseOrDefaultClause[]): readonly SwitchClause[] {
    // JavaScript does not load a file with two, and the parser of TypeScript does not say so.
    if (nodes.filter(ts.isDefaultClause).length > 1) refuse(`a "switch" has more than one "default"${nodes[0] ? this.#describeLine(nodes[0]) : ''}`);
    const clauses = nodes.map((node): SwitchClause => {
      const line = this.#file.lineOf(node);
      if (ts.isDefaultClause(node)) return this.#parts(node, (parts) => ({ test: undefined, statements: this.#statements(parts.take('statements')), line }));
      return this.#parts(node, (parts) => ({ test: this.#expression(parts.take('expression')), statements: this.#statements(parts.take('statements')), line }));
    });
    // All the clauses are one block.
    this.#assertDeclaredOnce(clauses.flatMap(({ statements }) => statements.flatMap((each): readonly Name[] => this.#declaredBy(each))));
    return clauses;
  }

  #catch(clause: ts.CatchClause): Catch {
    return this.#parts(clause, (parts) => {
      const variable = parts.take('variableDeclaration');
      const pattern = variable && this.#withoutInitial(variable);
      const names = pattern ? namesIn(pattern) : [];
      this.#assertDeclaredOnce(names);
      return { pattern, body: this.#block(parts.take('block'), names), line: this.#file.lineOf(clause) };
    });
  }

  #declaration(list: ts.VariableDeclarationList): Declaration {
    return this.#parts(list, (parts) => {
      const isConst = this.#isConst(parts, list);
      return { kind: 'declaration', isConst, variables: parts.take('declarations').map((each) => this.#variable(each, isConst)), line: this.#file.lineOf(list) };
    });
  }

  /** Whether a list of variables is `const`, and not `let`. */
  #isConst(parts: Parts<ts.VariableDeclarationList>, list: ts.VariableDeclarationList): boolean {
    const isConst = parts.takeFlag('Const');
    // Neither flag is there for `var` and for `using`.
    if (!isConst && !parts.takeFlag('Let')) refuse(`the interpreter does not read the declaration "${list.getText()}"${this.#describeLine(list)}`);
    return isConst;
  }

  #variable(variable: ts.VariableDeclaration, isConst: boolean): Variable {
    return this.#parts(variable, (parts) => {
      parts.take('type');
      const pattern = this.#newNames(parts.take('name'));
      const initial = parts.take('initializer');
      const line = this.#file.lineOf(variable);
      if (initial) return { pattern, initial: this.#expression(initial), line };
      // JavaScript does not load such a file, and the parser of TypeScript does not say so.
      if (isConst || pattern.kind !== 'single') return refuse(`a constant or a pattern has no initial value${line.describe()}`);
      return { pattern, initial: { kind: 'literal', value: undefined, line }, line };
    });
  }

  /** An optional chain is one expression around all its links, because a missing value ends all of them. */
  #expression(expression: ts.Expression): Expression {
    return ts.isOptionalChain(expression) ? { kind: 'chain', links: this.#link(expression), line: this.#file.lineOf(expression) } : this.#outsideChain(expression);
  }

  /** What stands in front of a link of a chain, or in front of a plain `.`: the link before it, or an expression of its own. */
  #link(expression: ts.Expression): Expression {
    if (!ts.isOptionalChain(expression)) return this.#expression(expression);
    const line = this.#file.lineOf(expression);
    if (ts.isPropertyAccessExpression(expression)) {
      return this.#parts(expression, (parts) => {
        parts.takeFlag('OptionalChain');
        const object = this.#asked(this.#link(parts.take('expression')), parts.take('questionDotToken'));
        const name = parts.take('name');
        return { kind: 'member', object, name: ts.isIdentifier(name) ? this.#propertyName(name) : this.#unknown(name), line };
      });
    }
    if (ts.isElementAccessExpression(expression)) {
      return this.#parts(expression, (parts) => {
        parts.takeFlag('OptionalChain');
        const object = this.#asked(this.#link(parts.take('expression')), parts.take('questionDotToken'));
        return { kind: 'member', object, name: this.#expression(parts.take('argumentExpression')), line };
      });
    }
    if (ts.isCallExpression(expression)) {
      return this.#parts(expression, (parts) => {
        parts.takeFlag('OptionalChain');
        parts.take('typeArguments');
        const callee = this.#asked(this.#link(parts.take('expression')), parts.take('questionDotToken'));
        return { kind: 'call', callee, values: parts.take('arguments').map((each) => this.#element(each)), line };
      });
    }
    return this.#parts(expression, (parts) => {
      parts.takeFlag('OptionalChain');
      return this.#link(parts.take('expression'));
    });
  }

  /** `value?.`, or the value alone when no `?.` stands behind it. */
  #asked(value: Expression, question: ts.QuestionDotToken | undefined): Expression {
    if (!question) return value;
    this.#token(question);
    return { kind: 'present', value, line: value.line };
  }

  #outsideChain(expression: ts.Expression): Expression {
    const line = this.#file.lineOf(expression);
    if (ts.isParenthesizedExpression(expression)) return this.#parts(expression, (parts) => this.#expression(parts.take('expression')));
    if (ts.isIdentifier(expression)) return { kind: 'name', name: this.#text(expression), line };
    // TypeScript writes the text of a number as JavaScript prints the number: `0x10` has the text `16`.
    if (ts.isNumericLiteral(expression)) return this.#parts(expression, (parts) => ({ kind: 'literal', value: Number(parts.take('text')), line }));
    if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) return this.#parts(expression, (parts) => ({ kind: 'literal', value: parts.take('text'), line }));
    if (ts.isBinaryExpression(expression)) return this.#binary(expression);
    if (ts.isPrefixUnaryExpression(expression)) {
      return this.#parts(expression, (parts) => {
        const sign = parts.take('operator');
        const update = UPDATES.get(sign);
        if (update) return { kind: 'update', operator: update, gives: 'new', target: this.#place(parts.take('operand')), line };
        const operator = PREFIX_OPERATORS.get(sign) ?? this.#unknownOperator(sign, expression);
        return { kind: 'unary', operator, operand: this.#expression(parts.take('operand')), line };
      });
    }
    if (ts.isPostfixUnaryExpression(expression)) {
      return this.#parts(expression, (parts) => {
        const sign = parts.take('operator');
        return { kind: 'update', operator: UPDATES.get(sign) ?? this.#unknownOperator(sign, expression), gives: 'old', target: this.#place(parts.take('operand')), line };
      });
    }
    // Node.js takes these types away before the code runs.
    if (ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) {
      return this.#parts<ts.AsExpression | ts.SatisfiesExpression, Expression>(expression, (parts) => {
        parts.take('type');
        return this.#expression(parts.take('expression'));
      });
    }
    if (ts.isNonNullExpression(expression)) return this.#parts(expression, (parts) => this.#expression(parts.take('expression')));
    if (ts.isArrayLiteralExpression(expression)) return this.#parts(expression, (parts) => ({ kind: 'list', elements: parts.take('elements').map((each) => this.#element(each)), line }));
    if (ts.isObjectLiteralExpression(expression)) return this.#parts(expression, (parts) => ({ kind: 'object', parts: parts.take('properties').map((each) => this.#property(each)), line }));
    if (ts.isPropertyAccessExpression(expression)) {
      return this.#parts(expression, (parts) => {
        const object = this.#expression(parts.take('expression'));
        const name = parts.take('name');
        return { kind: 'member', object, name: ts.isIdentifier(name) ? this.#propertyName(name) : this.#unknown(name), line };
      });
    }
    if (ts.isElementAccessExpression(expression)) return this.#parts(expression, (parts) => ({ kind: 'member', object: this.#expression(parts.take('expression')), name: this.#expression(parts.take('argumentExpression')), line }));
    if (ts.isCallExpression(expression)) {
      return this.#parts(expression, (parts) => {
        parts.take('typeArguments');
        return { kind: 'call', callee: this.#expression(parts.take('expression')), values: parts.take('arguments').map((each) => this.#element(each)), line };
      });
    }
    if (ts.isNewExpression(expression)) {
      return this.#parts(expression, (parts) => {
        parts.take('typeArguments');
        // `new Date` has no list of arguments at all.
        return { kind: 'new', callee: this.#expression(parts.take('expression')), values: (parts.take('arguments') ?? []).map((each) => this.#element(each)), line };
      });
    }
    if (ts.isTemplateExpression(expression)) {
      return this.#parts(expression, (parts) => {
        const start = this.#parts(parts.take('head'), (head) => head.take('text'));
        const spans = parts.take('templateSpans').map((span) =>
          this.#parts(span, (own) => ({ value: this.#expression(own.take('expression')), text: this.#parts(own.take('literal'), (literal) => literal.take('text')) })),
        );
        return { kind: 'template', start, parts: spans, line };
      });
    }
    if (ts.isArrowFunction(expression)) {
      return this.#parts(expression, (parts) => {
        const isAsync = this.#isAsync(parts.take('modifiers'), expression);
        this.#token(parts.take('equalsGreaterThanToken'));
        parts.take('typeParameters');
        parts.take('type');
        return { kind: 'function', name: undefined, function: this.#function(isAsync, parts.take('parameters'), parts.take('body'), expression), line };
      });
    }
    if (ts.isFunctionExpression(expression)) {
      return this.#parts(expression, (parts) => {
        const isAsync = this.#isAsync(parts.take('modifiers'), expression);
        parts.take('typeParameters');
        parts.take('type');
        const name = parts.take('name');
        return { kind: 'function', name: name && this.#text(name), function: this.#function(isAsync, parts.take('parameters'), parts.take('body'), expression), line };
      });
    }
    if (ts.isAwaitExpression(expression)) {
      // JavaScript does not load such a file, and the parser of TypeScript does not say so.
      if (!this.#mayAwait) return refuse(`an "await" stands outside the body of an async function${line.describe()}`);
      return this.#parts(expression, (parts) => ({ kind: 'await', operand: this.#expression(parts.take('expression')), line }));
    }
    if (ts.isDeleteExpression(expression)) {
      return this.#parts(expression, (parts) => {
        const target = this.#place(parts.take('expression'));
        return target.kind === 'member' ? { kind: 'delete', target, line } : refuse(`the interpreter does not read "delete" of a name${line.describe()}`);
      });
    }
    if (ts.isTypeOfExpression(expression)) return this.#parts(expression, (parts) => ({ kind: 'unary', operator: 'typeof', operand: this.#expression(parts.take('expression')), line }));
    if (ts.isVoidExpression(expression)) return this.#parts(expression, (parts) => ({ kind: 'unary', operator: 'void', operand: this.#expression(parts.take('expression')), line }));
    if (ts.isConditionalExpression(expression)) {
      return this.#parts(expression, (parts) => {
        this.#token(parts.take('questionToken'));
        this.#token(parts.take('colonToken'));
        const condition = this.#expression(parts.take('condition'));
        const whenTrue = this.#expression(parts.take('whenTrue'));
        const whenFalse = this.#expression(parts.take('whenFalse'));
        return { kind: 'conditional', condition, whenTrue, whenFalse, line };
      });
    }
    if (expression.kind === K.TrueKeyword) return this.#keyword(expression, true);
    if (expression.kind === K.FalseKeyword) return this.#keyword(expression, false);
    if (expression.kind === K.NullKeyword) return this.#keyword(expression, null);
    return this.#unknown(expression);
  }

  /** An element of a list, or an argument of a call. */
  #element(node: ts.Expression): Expression | Spread {
    if (ts.isOmittedExpression(node)) return refuse(`the interpreter does not read a list with a hole${this.#describeLine(node)}`);
    if (!ts.isSpreadElement(node)) return this.#expression(node);
    return this.#parts(node, (parts) => ({ kind: 'spread', value: this.#expression(parts.take('expression')), line: this.#file.lineOf(node) }));
  }

  #property(node: ts.ObjectLiteralElementLike): Property | Spread {
    const line = this.#file.lineOf(node);
    if (ts.isSpreadAssignment(node)) return this.#parts(node, (parts) => ({ kind: 'spread', value: this.#expression(parts.take('expression')), line }));
    if (ts.isPropertyAssignment(node)) return this.#parts(node, (parts) => ({ kind: 'property', name: this.#propertyName(parts.take('name')), value: this.#expression(parts.take('initializer')), line }));
    if (!ts.isShorthandPropertyAssignment(node)) return this.#unknown(node);
    return this.#parts(node, (parts) => {
      const name = parts.take('name');
      return { kind: 'property', name: this.#propertyName(name), value: this.#expression(name), line };
    });
  }

  #binary(expression: ts.BinaryExpression): Expression {
    const line = this.#file.lineOf(expression);
    return this.#parts(expression, (parts): Expression => {
      const token = this.#token(parts.take('operatorToken'));
      const left = parts.take('left');
      const right = parts.take('right');
      if (token === K.EqualsToken) return { kind: 'assignment', target: this.#target(left), value: this.#expression(right), line };
      const compound = COMPOUND_ASSIGNMENTS.get(token);
      if (compound) return { kind: 'compound assignment', operator: compound, target: this.#place(left), value: this.#expression(right), line };
      const logicalAssignment = LOGICAL_ASSIGNMENTS.get(token);
      if (logicalAssignment) return { kind: 'logical assignment', operator: logicalAssignment, target: this.#place(left), value: this.#expression(right), line };
      if (token === K.CommaToken) return { kind: 'sequence', first: this.#expression(left), second: this.#expression(right), line };
      if (token === K.InKeyword) return { kind: 'in', name: this.#expression(left), object: this.#expression(right), line };
      if (token === K.InstanceOfKeyword) return { kind: 'instanceof', value: this.#expression(left), type: this.#expression(right), line };
      const logical = LOGICAL_OPERATORS.get(token);
      if (logical) {
        // JavaScript does not load such a file, and the parser of TypeScript does not say so.
        const isMixed = [left, right].some((side) => {
          const inner = ts.isBinaryExpression(side) ? LOGICAL_OPERATORS.get(side.operatorToken.kind) : undefined;
          return inner !== undefined && (inner === '??') !== (logical === '??');
        });
        if (isMixed) return refuse(`"??" stands beside "&&" or "||" without parentheses${line.describe()}`);
        return { kind: 'logical', operator: logical, left: this.#expression(left), right: this.#expression(right), line };
      }
      const operator = BINARY_OPERATORS.get(token) ?? this.#unknownOperator(token, expression);
      return { kind: 'binary', operator, left: this.#expression(left), right: this.#expression(right), line };
    });
  }

  /** A sign such as `+` or `?`. It is a node with no part to take. */
  #token<Kind extends ts.SyntaxKind>(token: ts.Token<Kind>): Kind {
    return this.#parts(token, () => token.kind);
  }

  #unknownOperator(operator: ts.SyntaxKind, node: ts.Node): never {
    return refuse(`the interpreter does not read the operator "${ts.tokenToString(operator) ?? K[operator]}"${this.#describeLine(node)}`);
  }

  /** A literal that is a word of the language. It has no part to take. */
  #keyword(expression: ts.Expression, value: boolean | null): Literal {
    return this.#parts(expression, () => ({ kind: 'literal', value, line: this.#file.lineOf(expression) }));
  }
}

/** Reads a file of an app. It refuses, with the kind and the line, everything that the interpreter does not know. Inside a function it only marks that function as unread. */
export function readModule(source: string, path: string): ModuleTree {
  return new Reader(new ParsedFile(source, path)).module();
}

/** Reads a file that has one handler and nothing else. It refuses, with the kind and the line, everything that the interpreter does not know. */
export function readHandler(source: string, path: string): FunctionTree {
  return new Reader(new ParsedFile(source, path)).handler();
}
