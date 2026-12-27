import { basename } from 'node:path';
import ts from 'typescript';
import { refuse } from '../check/execution.ts';
import { readParts } from './parts.ts';
import type { Parts, Syntax } from './parts.ts';
import { Line } from './tree.ts';
import type { Block, Declaration, Expression, FunctionTree, Literal, Parameter, Statement, Variable } from './tree.ts';

const K = ts.SyntaxKind;

/** The first name of each kind. TypeScript gives some kinds a second one, such as `FirstStatement` for `VariableStatement`. */
const KIND_NAMES = new Map<ts.SyntaxKind, string>();
for (const [name, kind] of Object.entries(K)) if (typeof kind === 'number' && !KIND_NAMES.has(kind)) KIND_NAMES.set(kind, name);

/** Flags that say only which grammar the parser was in when it met the node. */
const GRAMMAR_FLAGS =
  ts.NodeFlags.DisallowInContext | ts.NodeFlags.YieldContext | ts.NodeFlags.DecoratorContext | ts.NodeFlags.AwaitContext | ts.NodeFlags.DisallowConditionalTypesContext;

/** One parsed file of an app. */
export class ParsedFile implements Syntax<ts.Node> {
  readonly #file: ts.SourceFile;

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
      const parameters = parts.take('parameters').map((parameter) => this.#parameter(parameter));
      const body = parts.take('body');
      if (!body) return refuse(`a function must have a body${this.#describeLine(statement)}`);
      return { parameters, body: this.#block(body, parameters), line: this.#file.lineOf(statement) };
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

  #parameter(parameter: ts.ParameterDeclaration): Parameter {
    return this.#parts(parameter, (parts) => {
      parts.take('type');
      const name = this.#newName(parts.take('name'));
      // `this` in the place of a parameter is only a type. JavaScript gives the first value to the next parameter.
      if (name === 'this') return refuse(`the interpreter does not read a parameter with the name "this"${this.#describeLine(parameter)}`);
      return { name, line: this.#file.lineOf(parameter) };
    });
  }

  /** The name of a new variable. */
  #newName(name: ts.BindingName): string {
    return ts.isIdentifier(name) ? this.#text(name) : this.#unknown(name);
  }

  #text(name: ts.Identifier): string {
    return this.#parts(name, (parts) => ts.unescapeLeadingUnderscores(parts.take('escapedText')));
  }

  /** @param parameters those of the function whose body the block is. They share their names with the variables of the body. */
  #block(block: ts.Block, parameters: readonly Parameter[] = []): Block {
    return this.#parts(block, (parts) => {
      const statements = parts.take('statements').map((each) => this.#statement(each));
      const variables = statements.flatMap((each) => (each.kind === 'declaration' ? each.variables : []));
      const names = new Set<string>();
      for (const { name, line } of [...parameters, ...variables]) {
        // JavaScript does not load such a file, and the parser of TypeScript does not say so.
        if (names.has(name)) refuse(`the name "${name}" is declared twice in one block${line.describe()}`);
        names.add(name);
      }
      return { kind: 'block', statements, line: this.#file.lineOf(block) };
    });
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
    return this.#unknown(statement);
  }

  #declaration(list: ts.VariableDeclarationList): Declaration {
    return this.#parts(list, (parts) => {
      const isConst = parts.takeFlag('Const');
      // Neither flag is there for `var` and for `using`.
      if (!isConst && !parts.takeFlag('Let')) return refuse(`the interpreter does not read the declaration "${list.getText()}"${this.#describeLine(list)}`);
      return { kind: 'declaration', isConst, variables: parts.take('declarations').map((each) => this.#variable(each)), line: this.#file.lineOf(list) };
    });
  }

  #variable(variable: ts.VariableDeclaration): Variable {
    return this.#parts(variable, (parts) => {
      parts.take('type');
      const name = this.#newName(parts.take('name'));
      const initial = parts.take('initializer');
      if (!initial) return refuse(`the interpreter does not read a variable without an initial value${this.#describeLine(variable)}`);
      return { name, initial: this.#expression(initial), line: this.#file.lineOf(variable) };
    });
  }

  #expression(expression: ts.Expression): Expression {
    const line = this.#file.lineOf(expression);
    if (ts.isParenthesizedExpression(expression)) return this.#parts(expression, (parts) => this.#expression(parts.take('expression')));
    if (ts.isIdentifier(expression)) return { kind: 'name', name: this.#text(expression), line };
    // TypeScript writes the text of a number as JavaScript prints the number: `0x10` has the text `16`.
    if (ts.isNumericLiteral(expression)) return this.#parts(expression, (parts) => ({ kind: 'literal', value: Number(parts.take('text')), line }));
    if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) return this.#parts(expression, (parts) => ({ kind: 'literal', value: parts.take('text'), line }));
    if (expression.kind === K.TrueKeyword) return this.#keyword(expression, true);
    if (expression.kind === K.FalseKeyword) return this.#keyword(expression, false);
    if (expression.kind === K.NullKeyword) return this.#keyword(expression, null);
    return this.#unknown(expression);
  }

  /** A literal that is a word of the language. It has no part to take. */
  #keyword(expression: ts.Expression, value: boolean | null): Literal {
    return this.#parts(expression, () => ({ kind: 'literal', value, line: this.#file.lineOf(expression) }));
  }
}

/** Reads a file that has one handler and nothing else. It refuses, with the kind and the line, everything that the interpreter does not know. */
export function readHandler(source: string, path: string): FunctionTree {
  return new Reader(new ParsedFile(source, path)).handler();
}
