import ts from 'typescript';

const K = ts.SyntaxKind;
const OPERATORS = new Map<ts.SyntaxKind, string>([
  [K.PlusToken, '+'], [K.MinusToken, '-'], [K.AsteriskToken, '*'], [K.SlashToken, '/'], [K.PercentToken, '%'],
  [K.LessThanToken, '<'], [K.LessThanEqualsToken, '<='], [K.GreaterThanToken, '>'], [K.GreaterThanEqualsToken, '>='],
  [K.EqualsEqualsEqualsToken, '==='], [K.ExclamationEqualsEqualsToken, '!=='], [K.EqualsEqualsToken, '=='], [K.ExclamationEqualsToken, '!='],
]);
const COMPOUND = new Map<ts.SyntaxKind, string>([[K.PlusEqualsToken, '+'], [K.MinusEqualsToken, '-'], [K.AsteriskEqualsToken, '*'], [K.SlashEqualsToken, '/']]);
/** Globals that reach outside the store. A handler that uses one cannot be followed. */
const OUTSIDE = new Set(['fetch', 'process', 'globalThis', 'require', 'eval', 'Function', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'crypto', 'navigator', 'WebSocket', 'XMLHttpRequest']);
/** Globals that only compute. The body of a loop over rows may call them. */
const PURE = new Set(['Date', 'Math', 'Number', 'String', 'Boolean']);
/** Modules that an app may import. Any other import becomes a stand-in that ends the run when it is used. */
const ALLOWED_IMPORT = /^(\.|hono$|hono\/|zod$|zod\/)/;

/** The leftmost name of `a.b.c(d)[e]`. */
function rootName(node: ts.Node): string | undefined {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isCallExpression(node) || ts.isNonNullExpression(node) || ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node)) {
    return rootName(node.expression);
  }
  return undefined;
}

function boundNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : boundNames(element.name)));
}

/** Whether an expression itself calls something. The calls inside a function or a class in it do not count: they belong to that function. */
function makesCall(node: ts.Node): boolean {
  if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
  return ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node) || (ts.forEachChild(node, makesCall) ?? false);
}

/** Rewrites one file. It keeps the parameters of the functions around the current node. */
class FileRewrite {
  readonly #context: ts.TransformationContext;
  readonly #factory: ts.NodeFactory;
  readonly #parameters: string[][] = [];

  constructor(context: ts.TransformationContext) {
    this.#context = context;
    this.#factory = context.factory;
  }

  readonly visit = (original: ts.Node): ts.VisitResult<ts.Node> => {
    if (ts.isImportDeclaration(original)) return this.#import(original);
    if (ts.isIdentifier(original)) return this.#identifier(original);
    if (ts.isFunctionLike(original)) this.#parameters.push(original.parameters.flatMap((parameter) => boundNames(parameter.name)));
    const node = ts.visitEachChild(original, this.visit, this.#context);
    if (ts.isFunctionLike(original)) this.#parameters.pop();
    return this.#counted(original, this.#rewritten(original, node));
  };

  /**
   * Counts the entry of each function at the start of its body.
   * The default value of a parameter and the first value of a class field run before any body, so a recursion through one never reaches a count there.
   * Each of them that makes a call counts as a function of its own.
   */
  #counted(original: ts.Node, node: ts.Node): ts.Node {
    const f = this.#factory;
    if (ts.isBlock(node) && ts.isFunctionLike(original.parent)) return f.updateBlock(node, [f.createExpressionStatement(this.#entry()), ...node.statements]);
    if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) {
      return f.updateArrowFunction(node, node.modifiers, node.typeParameters, node.parameters, node.type, node.equalsGreaterThanToken, this.#entering(node.body));
    }
    const runsBeforeBody =
      ts.isParameter(original) ||
      ts.isPropertyDeclaration(original) ||
      (ts.isBindingElement(original) && ts.isParameter(ts.walkUpBindingElementsAndPatterns(original)));
    if (!runsBeforeBody || !original.initializer || !makesCall(original.initializer)) return node;
    if (ts.isParameter(node) && node.initializer) return f.updateParameterDeclaration(node, node.modifiers, node.dotDotDotToken, node.name, node.questionToken, node.type, this.#entering(node.initializer));
    if (ts.isPropertyDeclaration(node) && node.initializer) return f.updatePropertyDeclaration(node, node.modifiers, node.name, node.questionToken ?? node.exclamationToken, node.type, this.#entering(node.initializer));
    if (ts.isBindingElement(node) && node.initializer) return f.updateBindingElement(node, node.dotDotDotToken, node.propertyName, node.name, this.#entering(node.initializer));
    return node;
  }

  #rewritten(original: ts.Node, node: ts.Node): ts.Node {
    const f = this.#factory;
    if (ts.isBinaryExpression(node)) {
      const operator = OPERATORS.get(node.operatorToken.kind);
      if (operator) return this.#call('op', [f.createStringLiteral(operator), node.left, node.right]);
      const compound = COMPOUND.get(node.operatorToken.kind);
      if (compound) return f.createAssignment(node.left, this.#call('op', [f.createStringLiteral(compound), node.left, node.right]));
      if (node.operatorToken.kind === K.AmpersandAmpersandToken) return this.#call('and', [node.left, this.#later(node.right)]);
      if (node.operatorToken.kind === K.BarBarToken) return this.#call('or', [node.left, this.#later(node.right)]);
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.ExclamationToken) return this.#call('not', [node.operand]);
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.MinusToken && !ts.isNumericLiteral(node.operand)) {
      return this.#call('op', [f.createStringLiteral('-'), f.createNumericLiteral(0), node.operand]);
    }
    if (ts.isIfStatement(node)) return f.updateIfStatement(node, this.#call('branch', [node.expression]), node.thenStatement, node.elseStatement);
    if (ts.isConditionalExpression(node)) return f.updateConditionalExpression(node, this.#call('branch', [node.condition]), node.questionToken, node.whenTrue, node.colonToken, node.whenFalse);
    if (ts.isWhileStatement(node)) return f.updateWhileStatement(node, this.#call('branch', [node.expression]), this.#ticking(node.statement));
    if (ts.isDoStatement(node)) return f.updateDoStatement(node, this.#ticking(node.statement), this.#call('branch', [node.expression]));
    if (ts.isForStatement(node)) return f.updateForStatement(node, node.initializer, node.condition && this.#call('branch', [node.condition]), node.incrementor, this.#ticking(node.statement));
    if (ts.isForOfStatement(node) && ts.isForOfStatement(original)) {
      return f.updateForOfStatement(node, node.awaitModifier, node.initializer, this.#call('iterate', [node.expression, this.#loopFacts(original)]), node.statement);
    }
    if (ts.isCallExpression(original) && original.expression.getText() === 'Date.now' && ts.isCallExpression(node)) return this.#call('now', []);
    if (ts.isNewExpression(original) && original.expression.getText() === 'Date' && ts.isNewExpression(node)) return this.#call('date', [...(node.arguments ?? [])]);
    if (ts.isPropertyAccessExpression(original) && original.getText() === 'Math.random') return this.#call('outside', [f.createStringLiteral('Math.random')]);
    return node;
  }

  /** `fetch(…)`, `process.env` and `new WebSocket(…)` reach outside the store. */
  #identifier(identifier: ts.Identifier): ts.Node {
    const parent = identifier.parent;
    const isUsedAsValue =
      (ts.isCallExpression(parent) && parent.expression === identifier) ||
      (ts.isNewExpression(parent) && parent.expression === identifier) ||
      (ts.isPropertyAccessExpression(parent) && parent.expression === identifier);
    return OUTSIDE.has(identifier.text) && isUsedAsValue ? this.#call('outside', [this.#factory.createStringLiteral(identifier.text)]) : identifier;
  }

  /** An import of a module that the checker does not follow becomes a stand-in for each imported name. */
  #import(declaration: ts.ImportDeclaration): ts.VisitResult<ts.Node> {
    const f = this.#factory;
    const specifier = ts.isStringLiteral(declaration.moduleSpecifier) ? declaration.moduleSpecifier.text : '';
    const clause = declaration.importClause;
    if (ALLOWED_IMPORT.test(specifier) || !clause || clause.isTypeOnly) return declaration;
    const standIn = (name: string, imported: string): ts.Statement =>
      f.createVariableStatement(undefined, f.createVariableDeclarationList([f.createVariableDeclaration(name, undefined, undefined, this.#call('outside', [f.createStringLiteral(`${specifier}.${imported}`)]))], ts.NodeFlags.Const));
    const statements: ts.Statement[] = [];
    if (clause.name) statements.push(standIn(clause.name.text, 'default'));
    if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) statements.push(standIn(clause.namedBindings.name.text, '*'));
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const element of clause.namedBindings.elements) if (!element.isTypeOnly) statements.push(standIn(element.name.text, (element.propertyName ?? element.name).text));
    }
    return statements;
  }

  /**
   * What the body of a `for…of` loop does that a loop over the rows of a table must not do.
   * Such a loop runs its body on one row that stands for all rows, so the body must depend on its own row only.
   */
  #loopFacts(loop: ts.ForOfStatement): ts.Expression {
    const declared = new Set<string>(ts.isVariableDeclarationList(loop.initializer) ? loop.initializer.declarations.flatMap((declaration) => boundNames(declaration.name)) : []);
    const parameters = new Set(this.#parameters.flat());
    const collectDeclared = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node)) for (const name of boundNames(node.name)) declared.add(name);
      if (ts.isFunctionDeclaration(node) && node.name) declared.add(node.name.text);
      if (ts.isParameter(node)) for (const name of boundNames(node.name)) declared.add(name);
      ts.forEachChild(node, collectDeclared);
    };
    collectDeclared(loop.statement);
    const isStoreCall = (callee: ts.Expression): boolean => {
      const [root, env, ...rest] = callee.getText().split('.');
      return root !== undefined && parameters.has(root) && env === 'env' && rest.length === 2;
    };
    let assignsOuter = false;
    let exitsEarly = false;
    let callsOutside = false;
    const inspect = (node: ts.Node): void => {
      const isAssignment = ts.isBinaryExpression(node) && node.operatorToken.kind >= K.FirstAssignment && node.operatorToken.kind <= K.LastAssignment;
      const isStep = (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken);
      const target = isAssignment ? node.left : isStep ? node.operand : undefined;
      if (target && !declared.has(rootName(target) ?? '')) assignsOuter = true;
      if (ts.isReturnStatement(node) || ts.isBreakStatement(node) || ts.isThrowStatement(node)) exitsEarly = true;
      if (ts.isCallExpression(node) && !isStoreCall(node.expression)) {
        const root = rootName(node.expression) ?? '';
        if (!declared.has(root) && !PURE.has(root)) callsOutside = true;
      }
      ts.forEachChild(node, inspect);
    };
    inspect(loop.statement);
    const f = this.#factory;
    const flag = (value: boolean): ts.Expression => (value ? f.createTrue() : f.createFalse());
    return f.createObjectLiteralExpression([
      f.createPropertyAssignment('assignsOuter', flag(assignsOuter)),
      f.createPropertyAssignment('exitsEarly', flag(exitsEarly)),
      f.createPropertyAssignment('callsOutside', flag(callsOutside)),
    ]);
  }

  #call(method: string, parameters: readonly ts.Expression[]): ts.CallExpression {
    return this.#factory.createCallExpression(this.#factory.createPropertyAccessExpression(this.#factory.createIdentifier('$'), method), undefined, parameters);
  }

  /** `() => expression`: the right side of `&&` and `||` runs only when it is needed. */
  #later(expression: ts.Expression): ts.Expression {
    return this.#factory.createArrowFunction(undefined, undefined, [], undefined, undefined, expression);
  }

  /** `$calls.enter()`. A function can have a `$` of its own, and the entry must count there too, so it goes through a second name. */
  #entry(): ts.CallExpression {
    return this.#factory.createCallExpression(this.#factory.createPropertyAccessExpression(this.#factory.createIdentifier('$calls'), 'enter'), undefined, []);
  }

  /** `($calls.enter(), expression)`: an expression that runs as a function does, with its entry counted first. */
  #entering(expression: ts.Expression): ts.Expression {
    return this.#factory.createParenthesizedExpression(this.#factory.createComma(this.#entry(), expression));
  }

  /** The body of a loop, with one step counted at its start. */
  #ticking(body: ts.Statement): ts.Statement {
    const tick = this.#factory.createExpressionStatement(this.#call('tick', []));
    return this.#factory.createBlock([tick, ...(ts.isBlock(body) ? body.statements : [body])], true);
  }
}

/**
 * Rewrites the source of an app so that its operators and conditions go through `$`.
 * It also counts each step of a loop and each entry of a function, so that code without an end ends the run.
 * The result is plain JavaScript that also runs on plain values, where `$` does what the operator did.
 */
export class Rewriter {
  readonly #operatorsUrl: string;

  constructor(operatorsUrl: string) {
    this.#operatorsUrl = operatorsUrl;
  }

  rewrite(source: string, fileName: string): string {
    const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
    const result = ts.transform(file, [(context) => (root) => ts.visitEachChild(root, new FileRewrite(context).visit, context)]);
    const [transformed] = result.transformed;
    if (!transformed) throw new TypeError(`could not rewrite ${fileName}`);
    const typed = ts.createPrinter().printFile(transformed);
    const plain = ts.transpileModule(typed, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, verbatimModuleSyntax: true } }).outputText;
    return `import { operators as $, operators as $calls } from ${JSON.stringify(this.#operatorsUrl)};\n${plain}`;
  }
}
