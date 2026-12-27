import ts from 'typescript';

const K = ts.SyntaxKind;
const OPERATORS = new Map<ts.SyntaxKind, string>([
  [K.PlusToken, '+'], [K.MinusToken, '-'], [K.AsteriskToken, '*'], [K.SlashToken, '/'], [K.PercentToken, '%'],
  [K.LessThanToken, '<'], [K.LessThanEqualsToken, '<='], [K.GreaterThanToken, '>'], [K.GreaterThanEqualsToken, '>='],
  [K.EqualsEqualsEqualsToken, '==='], [K.ExclamationEqualsEqualsToken, '!=='], [K.EqualsEqualsToken, '=='], [K.ExclamationEqualsToken, '!='],
]);
const COMPARISONS = new Set<ts.SyntaxKind>([
  K.LessThanToken, K.LessThanEqualsToken, K.GreaterThanToken, K.GreaterThanEqualsToken,
  K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken, K.ExclamationEqualsToken,
]);
const COMPOUND = new Map<ts.SyntaxKind, string>([[K.PlusEqualsToken, '+'], [K.MinusEqualsToken, '-'], [K.AsteriskEqualsToken, '*'], [K.SlashEqualsToken, '/']]);
/** Globals that reach outside the store. A handler that uses one cannot be followed. */
const OUTSIDE = new Set(['fetch', 'process', 'globalThis', 'require', 'eval', 'Function', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'crypto', 'navigator', 'WebSocket', 'XMLHttpRequest']);
/** Globals that only compute. The body of a loop over rows may call them. */
const PURE = new Set(['Date', 'Math', 'Number', 'String', 'Boolean']);
/** The error classes of JavaScript that make an error without `new` too. */
const ERRORS = new Set(['Error', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError', 'AggregateError']);
/** Modules that an app may import. Any other import becomes a stand-in that ends the run when it is used. */
const ALLOWED_IMPORT = /^(\.|hono$|hono\/|zod$|zod\/)/;

/** The leftmost name of `a.b.c(d)[e]`. */
function rootOf(node: ts.Node): ts.Identifier | undefined {
  if (ts.isIdentifier(node)) return node;
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isCallExpression(node) || ts.isNonNullExpression(node) || ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node)) {
    return rootOf(node.expression);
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

/** Whether an expression itself waits: `await` and `yield` must stay in the function that they stand in. */
function waits(node: ts.Node): boolean {
  // Of a function inside the expression, only a computed name runs with the expression.
  if (ts.isFunctionLike(node)) return node.name !== undefined && waits(node.name);
  return ts.isAwaitExpression(node) || ts.isYieldExpression(node) || (ts.forEachChild(node, waits) ?? false);
}

/** Whether the name `arguments` stands in a function. An inner function can have its own, but then one value too many is looked at, and no harm is done. */
function usesArguments(node: ts.Node): boolean {
  return (ts.isIdentifier(node) && node.text === 'arguments') || (ts.forEachChild(node, usesArguments) ?? false);
}

/** An expression without the parentheses and the types around it. */
function bare(expression: ts.Expression): ts.Expression {
  const isWrapped = ts.isParenthesizedExpression(expression) || ts.isNonNullExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression) || ts.isTypeAssertionExpression(expression);
  return isWrapped ? bare(expression.expression) : expression;
}

/** What an assignment, a `++` or a `--` writes to. */
function writtenBy(node: ts.Node): ts.Expression | undefined {
  if (ts.isBinaryExpression(node) && node.operatorToken.kind >= K.FirstAssignment && node.operatorToken.kind <= K.LastAssignment) return node.left;
  const isStep = (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken);
  return isStep ? node.operand : undefined;
}

/** What a loop such as `for (seen of list)` writes to in each turn. A loop that declares its own variable has no such target. */
function loopTarget(node: ts.Node): ts.Expression | undefined {
  if (!ts.isForOfStatement(node) && !ts.isForInStatement(node)) return undefined;
  return ts.isVariableDeclarationList(node.initializer) ? undefined : node.initializer;
}

/** Whether an expression stands where an assignment writes, also inside a pattern such as `[a, { b: c }] = …`. */
function isTarget(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isBinaryExpression(parent)) return parent.left === node && parent.operatorToken.kind === K.EqualsToken;
  if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) return parent.initializer === node;
  if (ts.isPropertyAssignment(parent)) return parent.initializer === node && isTarget(parent);
  const isPart =
    ts.isArrayLiteralExpression(parent) || ts.isObjectLiteralExpression(parent) || ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent) ||
    ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent) || ts.isTypeAssertionExpression(parent);
  return isPart && isTarget(parent);
}

/** Each variable, property and element that the target of an assignment names. A pattern can name many, each with a default value. */
function placesOf(target: ts.Expression): ts.Expression[] {
  const node = bare(target);
  if (ts.isOmittedExpression(node)) return [];
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(placesOf);
  if (ts.isSpreadElement(node)) return placesOf(node.expression);
  if (ts.isBinaryExpression(node)) return placesOf(node.left);
  if (!ts.isObjectLiteralExpression(node)) return [node];
  return node.properties.flatMap((property) => {
    if (ts.isShorthandPropertyAssignment(property)) return [property.name];
    if (ts.isPropertyAssignment(property)) return placesOf(property.initializer);
    return ts.isSpreadAssignment(property) ? placesOf(property.expression) : [];
  });
}

/** The nearest function around a node. The value of a class field and a static block run as functions of their own. A node of the module itself has none. */
function functionAround(node: ts.Node): ts.Node | undefined {
  return ts.findAncestor(node.parent, (each) => ts.isFunctionLike(each) || ts.isPropertyDeclaration(each) || ts.isClassStaticBlockDeclaration(each));
}

/** Whether a write stands in an expression. A function in it counts too, because the expression can call it. */
function writes(node: ts.Node): boolean {
  return writtenBy(node) !== undefined || ts.isDeleteExpression(node) || (ts.forEachChild(node, writes) ?? false);
}

/** Whether an expression is made only of comparisons, `!`, `&&`, `||`, names, properties of names and literals. Every other form counts as one that can act. */
function onlyCompares(expression: ts.Expression): boolean {
  const node = bare(expression);
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind;
    const isCondition = COMPARISONS.has(operator) || operator === K.AmpersandAmpersandToken || operator === K.BarBarToken;
    return isCondition && onlyCompares(node.left) && onlyCompares(node.right);
  }
  if (ts.isPrefixUnaryExpression(node)) {
    if (node.operator === K.ExclamationToken) return onlyCompares(node.operand);
    return node.operator === K.MinusToken && ts.isNumericLiteral(node.operand);
  }
  return isNameOrProperty(node) || ts.isNumericLiteral(node) || ts.isBigIntLiteral(node) || ts.isStringLiteralLike(node) || node.kind === K.TrueKeyword || node.kind === K.FalseKeyword || node.kind === K.NullKeyword;
}

/** `a` and `a.b.c`. */
function isNameOrProperty(expression: ts.Expression): boolean {
  const node = bare(expression);
  return ts.isIdentifier(node) || (ts.isPropertyAccessExpression(node) && isNameOrProperty(node.expression));
}

/** `declare const x` and `import type { x }` make no variable. They only give a type to one that exists already. */
function isOnlyType(declaration: ts.Declaration): boolean {
  return ts.isTypeOnlyImportDeclaration(declaration) || ts.findAncestor(declaration, (node) => ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === K.DeclareKeyword)) !== undefined;
}

/** Tells a global of JavaScript from a variable of the app with the same name. TypeScript finds the variable that a name means. */
class Names {
  readonly #checker: ts.TypeChecker;

  constructor(file: ts.SourceFile) {
    const host: ts.CompilerHost = {
      getSourceFile: () => file,
      getDefaultLibFileName: () => '',
      getCurrentDirectory: () => '',
      getCanonicalFileName: (name) => name,
      getNewLine: () => '\n',
      useCaseSensitiveFileNames: () => true,
      fileExists: () => false,
      readFile: () => undefined,
      writeFile: () => {},
    };
    // The file is the whole program. So a name without a declaration in it is a global.
    this.#checker = ts.createProgram([file.fileName], { noLib: true, noResolve: true, types: [], target: ts.ScriptTarget.ESNext }, host).getTypeChecker();
  }

  isGlobal(name: ts.Identifier): boolean {
    return (this.#checker.getSymbolAtLocation(name)?.declarations ?? []).every(isOnlyType);
  }

  /** Whether the function that uses a name declares the variable itself. Such a variable is new in each call. */
  isLocal(name: ts.Identifier): boolean {
    // In `{ a } = …` the name stands for a property too, and TypeScript gives the property first.
    const symbol = ts.isShorthandPropertyAssignment(name.parent) ? this.#checker.getShorthandAssignmentValueSymbol(name.parent) : this.#checker.getSymbolAtLocation(name);
    const declarations = symbol?.declarations ?? [];
    const own = functionAround(name);
    return declarations.length > 0 && declarations.every((declaration) => !isOnlyType(declaration) && functionAround(declaration) === own);
  }
}

/** Rewrites one file. It keeps the parameters of the functions around the current node. */
class FileRewrite {
  readonly #context: ts.TransformationContext;
  readonly #factory: ts.NodeFactory;
  readonly #names: Names;
  /** The name of the checker's object in this file. The printer writes a name that the file has nowhere, so no code of the app can hide it. */
  readonly #operators: ts.Identifier;
  readonly #parameters: string[][] = [];

  constructor(context: ts.TransformationContext, names: Names) {
    this.#context = context;
    this.#factory = context.factory;
    this.#names = names;
    this.#operators = context.factory.createUniqueName('$', ts.GeneratedIdentifierFlags.Optimistic | ts.GeneratedIdentifierFlags.FileLevel);
  }

  /** The whole file, with the import of the checker's object at its start. */
  file(original: ts.SourceFile, operatorsUrl: string): ts.SourceFile {
    const f = this.#factory;
    const specifier = f.createImportSpecifier(false, f.createIdentifier('operators'), this.#operators);
    const declaration = f.createImportDeclaration(undefined, f.createImportClause(undefined, undefined, f.createNamedImports([specifier])), f.createStringLiteral(operatorsUrl));
    const rewritten = ts.visitEachChild(original, this.visit, this.#context);
    return f.updateSourceFile(rewritten, [declaration, ...rewritten.statements]);
  }

  readonly visit = (original: ts.Node): ts.VisitResult<ts.Node> => {
    if (ts.isImportDeclaration(original)) return this.#import(original);
    if (ts.isIdentifier(original)) return this.#identifier(original);
    if (ts.isFunctionLike(original)) this.#parameters.push(original.parameters.flatMap((parameter) => boundNames(parameter.name)));
    const node = ts.visitEachChild(original, this.visit, this.#context);
    if (ts.isFunctionLike(original)) this.#parameters.pop();
    return this.#counted(original, this.#announced(original, this.#rewritten(original, node)));
  };

  /**
   * Says a write before it happens: `seen = true` becomes `($.writes('changes the variable "seen"'), seen = true)`.
   * A loop such as `for (seen of list)` writes too, and there the call stands in front of the list.
   */
  #announced(original: ts.Node, node: ts.Node): ts.Node {
    const f = this.#factory;
    const write = this.#outerWrite(original);
    if (write === undefined) return node;
    // The call has the place of the write in the source map, so a reason can name the line.
    const call = ts.setSourceMapRange(this.#call('writes', [f.createStringLiteral(write)]), original);
    const announcing = (expression: ts.Expression): ts.Expression => f.createParenthesizedExpression(f.createComma(call, expression));
    if (ts.isForOfStatement(node)) return f.updateForOfStatement(node, node.awaitModifier, node.initializer, announcing(node.expression), node.statement);
    if (ts.isForInStatement(node)) return f.updateForInStatement(node, node.initializer, announcing(node.expression), node.statement);
    return ts.isExpression(node) ? announcing(node) : node;
  }

  /** What a node writes that can outlive the function around it. A variable that this function declares itself does not count. Every object counts, because another function can hold it. */
  #outerWrite(node: ts.Node): string | undefined {
    if (ts.isDeleteExpression(node)) return `deletes ${this.#place(bare(node.expression))}`;
    const target = loopTarget(node) ?? writtenBy(node);
    // The `=` of a default value inside a pattern is no assignment of its own. The pattern around it names its place.
    if (!target || (ts.isBinaryExpression(node) && isTarget(node))) return undefined;
    const outer = placesOf(target).find((place) => !ts.isIdentifier(place) || !this.#names.isLocal(place));
    return outer && `changes ${this.#place(outer)}`;
  }

  /** A variable, a property or an element, as a reason names it. */
  #place(target: ts.Expression): string {
    if (ts.isIdentifier(target)) return `the variable "${target.text}"`;
    return ts.isPropertyAccessExpression(target) ? `the property "${target.name.text}"` : 'an element of an object';
  }

  /**
   * Counts the entry of each function at the start of its body.
   * The default value of a parameter and the first value of a class field run before any body, so a recursion through one never reaches a count there.
   * Each of them that makes a call counts as a function of its own.
   */
  #counted(original: ts.Node, node: ts.Node): ts.Node {
    const f = this.#factory;
    if (ts.isBlock(node) && ts.isFunctionLike(original.parent)) {
      return f.updateBlock(node, [f.createExpressionStatement(this.#call('enter', this.#received(original.parent))), ...node.statements]);
    }
    if (ts.isArrowFunction(node) && ts.isArrowFunction(original) && !ts.isBlock(node.body)) {
      return f.updateArrowFunction(node, node.modifiers, node.typeParameters, node.parameters, node.type, node.equalsGreaterThanToken, this.#entering(node.body, this.#received(original)));
    }
    const runsBeforeBody =
      ts.isParameter(original) ||
      ts.isPropertyDeclaration(original) ||
      (ts.isBindingElement(original) && ts.isParameter(ts.walkUpBindingElementsAndPatterns(original)));
    if (!runsBeforeBody || !original.initializer || !makesCall(original.initializer)) return node;
    if (ts.isParameter(node) && node.initializer) return f.updateParameterDeclaration(node, node.modifiers, node.dotDotDotToken, node.name, node.questionToken, node.type, this.#entering(node.initializer, []));
    if (ts.isPropertyDeclaration(node) && node.initializer) return f.updatePropertyDeclaration(node, node.modifiers, node.name, node.questionToken ?? node.exclamationToken, node.type, this.#entering(node.initializer, []));
    if (ts.isBindingElement(node) && node.initializer) return f.updateBindingElement(node, node.dotDotDotToken, node.propertyName, node.name, this.#entering(node.initializer, []));
    return node;
  }

  #rewritten(original: ts.Node, node: ts.Node): ts.Node {
    const f = this.#factory;
    if (ts.isBinaryExpression(node) && ts.isBinaryExpression(original)) {
      const operator = OPERATORS.get(node.operatorToken.kind);
      if (operator) return this.#call('op', [f.createStringLiteral(operator), node.left, node.right]);
      const compound = COMPOUND.get(node.operatorToken.kind);
      if (compound) return this.#compound(bare(node.left), compound, node.right);
      if (node.operatorToken.kind === K.AmpersandAmpersandToken) return this.#logical('&&', original.right, node);
      if (node.operatorToken.kind === K.BarBarToken) return this.#logical('||', original.right, node);
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.ExclamationToken) return this.#call('not', [node.operand]);
    if (ts.isPrefixUnaryExpression(node) && node.operator === K.MinusToken && !ts.isNumericLiteral(node.operand)) {
      return this.#call('negate', [node.operand]);
    }
    if (ts.isIfStatement(node)) return f.updateIfStatement(node, this.#call('branch', [node.expression]), node.thenStatement, node.elseStatement);
    if (ts.isConditionalExpression(node)) return f.updateConditionalExpression(node, this.#call('branch', [node.condition]), node.questionToken, node.whenTrue, node.colonToken, node.whenFalse);
    if (ts.isWhileStatement(node)) return f.updateWhileStatement(node, this.#call('branch', [node.expression]), this.#ticking(node.statement));
    if (ts.isDoStatement(node)) return f.updateDoStatement(node, this.#ticking(node.statement), this.#call('branch', [node.expression]));
    if (ts.isForStatement(node)) return f.updateForStatement(node, node.initializer, node.condition && this.#call('branch', [node.condition]), node.incrementor, this.#ticking(node.statement));
    if (ts.isForOfStatement(node) && ts.isForOfStatement(original)) {
      return f.updateForOfStatement(node, node.awaitModifier, node.initializer, this.#call('iterate', [node.expression, this.#loopFacts(original)]), node.statement);
    }
    if (ts.isCallExpression(original) && this.#isMemberOfGlobal(original.expression, 'Date', 'now')) return this.#call('now', []);
    if (ts.isNewExpression(original) && this.#isGlobal(original.expression, 'Date') && ts.isNewExpression(node)) return this.#call('date', [...(node.arguments ?? [])]);
    if (this.#isMemberOfGlobal(original, 'Math', 'random')) return this.#call('outside', [f.createStringLiteral('Math.random')]);
    if (ts.isThrowStatement(node)) return f.updateThrowStatement(node, this.#call('thrown', [node.expression]));
    if (ts.isNewExpression(node) || (ts.isCallExpression(node) && ts.isCallExpression(original) && this.#isErrorClass(original.expression))) return this.#call('made', [node]);
    if (ts.isCatchClause(node)) return this.#judgingCatch(node);
    if (ts.isTryStatement(node) && node.finallyBlock) return this.#judgingFinally(node, node.finallyBlock);
    return node;
  }

  /**
   * `catch (error) { … }` becomes `catch (error) { $.caught(error); … }`, and a `catch` without a name for the error gets one.
   * `catch ({ message }) { … }` takes the error apart after the call, outside the block of the app, so each name keeps its place.
   */
  #judgingCatch(clause: ts.CatchClause): ts.CatchClause {
    const f = this.#factory;
    const { variableDeclaration: declaration, block } = clause;
    if (declaration && ts.isIdentifier(declaration.name)) return f.updateCatchClause(clause, declaration, f.updateBlock(block, [this.#judged(declaration.name), ...block.statements]));
    const error = this.#errorName();
    const judged = this.#judged(error);
    if (!declaration) return f.updateCatchClause(clause, f.createVariableDeclaration(error), f.updateBlock(block, [judged, ...block.statements]));
    const parts = f.createVariableStatement(undefined, f.createVariableDeclarationList([f.createVariableDeclaration(declaration.name, undefined, declaration.type, error)], ts.NodeFlags.Let));
    return f.updateCatchClause(clause, f.createVariableDeclaration(error), f.updateBlock(block, [judged, parts, block]));
  }

  /**
   * A `finally` drops the error when it returns, breaks or throws, also in a function that it calls. So the error is judged before it, and then it goes on:
   * `try { … } finally { … }` becomes `try { … } catch (error) { $.caught(error); throw error; } finally { … }`.
   * A `catch` can fail too, so a `try` that has one becomes a block of its own inside the new one.
   */
  #judgingFinally(statement: ts.TryStatement, last: ts.Block): ts.TryStatement {
    const f = this.#factory;
    const work = statement.catchClause ? f.createBlock([f.createTryStatement(statement.tryBlock, statement.catchClause, undefined)], true) : statement.tryBlock;
    const error = this.#errorName();
    return f.updateTryStatement(statement, work, f.createCatchClause(f.createVariableDeclaration(error), f.createBlock([this.#judged(error), f.createThrowStatement(error)], true)), last);
  }

  #judged(error: ts.Identifier): ts.Statement {
    return this.#factory.createExpressionStatement(this.#call('caught', [error]));
  }

  /** A name that the file has nowhere. */
  #errorName(): ts.Identifier {
    return this.#factory.createUniqueName('error', ts.GeneratedIdentifierFlags.Optimistic | ts.GeneratedIdentifierFlags.FileLevel);
  }

  /** `Error('…')` makes an error as `new Error('…')` does. */
  #isErrorClass(node: ts.Expression): boolean {
    return ts.isIdentifier(node) && ERRORS.has(node.text) && this.#names.isGlobal(node);
  }

  #isGlobal(node: ts.Node, name: string): boolean {
    return ts.isIdentifier(node) && node.text === name && this.#names.isGlobal(node);
  }

  #isMemberOfGlobal(node: ts.Node, global: string, member: string): boolean {
    return ts.isPropertyAccessExpression(node) && node.name.text === member && this.#isGlobal(node.expression, global);
  }

  /**
   * `a && b` and `a || b`. The right side runs only when it is needed, so it becomes a function: `$.and(a, () => b)`.
   * A right side that only compares goes to `$.quietAnd`, where both sides stay one condition.
   * An `await` or a `yield` cannot move into a function. A right side with one stays in its place: `($.goesOn("&&", a) ? await b : $.kept())`.
   * That form always takes a decision. A right side that writes has it too, because an invariant and a filter refuse a decision.
   */
  #logical(operator: '&&' | '||', right: ts.Expression, node: ts.BinaryExpression): ts.Expression {
    const f = this.#factory;
    if (onlyCompares(right)) return this.#call(operator === '&&' ? 'quietAnd' : 'quietOr', [node.left, this.#later(node.right)]);
    if (!waits(right) && !writes(right)) return this.#call(operator === '&&' ? 'and' : 'or', [node.left, this.#later(node.right)]);
    const goesOn = this.#call('goesOn', [f.createStringLiteral(operator), node.left]);
    return f.createParenthesizedExpression(f.createConditionalExpression(goesOn, undefined, node.right, undefined, this.#call('kept', [])));
  }

  /**
   * `target += value`. The parts of the target run once: `f().a += 1` becomes `$.write($.ref(f(), "a"), "+", 1)`.
   * A variable and `super.a` have no part that runs, so they stay an assignment.
   */
  #compound(target: ts.Expression, operator: string, value: ts.Expression): ts.Expression {
    const f = this.#factory;
    const reference = this.#reference(target);
    if (reference) return this.#call('write', [reference, f.createStringLiteral(operator), value]);
    return f.createAssignment(target, this.#call('op', [f.createStringLiteral(operator), target, value]));
  }

  #reference(target: ts.Expression): ts.Expression | undefined {
    const f = this.#factory;
    if (ts.isPropertyAccessExpression(target)) {
      const { expression: object, name } = target;
      if (ts.isPrivateIdentifier(name)) return this.#referenceBy(object, (each) => f.createPropertyAccessExpression(each, name));
      return object.kind === K.SuperKeyword ? undefined : this.#call('ref', [object, f.createStringLiteral(name.text)]);
    }
    if (!ts.isElementAccessExpression(target)) return undefined;
    if (target.expression.kind === K.SuperKeyword) return this.#referenceBy(target.argumentExpression, (key) => f.createElementAccessExpression(f.createSuper(), key));
    return this.#call('ref', [target.expression, target.argumentExpression]);
  }

  /** `o.#a` and `super[k]` exist only in the code of their class. So the code reads and writes them itself: `$.refBy(o, (part) => part.#a, (part, value) => part.#a = value)`. */
  #referenceBy(part: ts.Expression, member: (part: ts.Expression) => ts.Expression): ts.Expression {
    const f = this.#factory;
    const parameter = (name: string): ts.ParameterDeclaration => f.createParameterDeclaration(undefined, undefined, name);
    const place = member(f.createIdentifier('part'));
    const read = f.createArrowFunction(undefined, undefined, [parameter('part')], undefined, undefined, place);
    const write = f.createArrowFunction(undefined, undefined, [parameter('part'), parameter('value')], undefined, undefined, f.createAssignment(place, f.createIdentifier('value')));
    return this.#call('refBy', [part, read, write]);
  }

  /** `fetch(…)`, `process.env` and `new WebSocket(…)` reach outside the store. */
  #identifier(identifier: ts.Identifier): ts.Node {
    const parent = identifier.parent;
    const isUsedAsValue =
      (ts.isCallExpression(parent) && parent.expression === identifier) ||
      (ts.isNewExpression(parent) && parent.expression === identifier) ||
      (ts.isPropertyAccessExpression(parent) && parent.expression === identifier);
    return OUTSIDE.has(identifier.text) && isUsedAsValue && this.#names.isGlobal(identifier) ? this.#call('outside', [this.#factory.createStringLiteral(identifier.text)]) : identifier;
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
      const target = writtenBy(node);
      if (target && !declared.has(rootOf(target)?.text ?? '')) assignsOuter = true;
      if (ts.isReturnStatement(node) || ts.isBreakStatement(node) || ts.isThrowStatement(node)) exitsEarly = true;
      if (ts.isCallExpression(node) && !isStoreCall(node.expression)) {
        const root = rootOf(node.expression);
        const isPure = root !== undefined && PURE.has(root.text) && this.#names.isGlobal(root);
        if (!declared.has(root?.text ?? '') && !isPure) callsOutside = true;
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
    return this.#factory.createCallExpression(this.#factory.createPropertyAccessExpression(this.#operators, method), undefined, parameters);
  }

  /** `() => expression`. */
  #later(expression: ts.Expression): ts.Expression {
    return this.#factory.createArrowFunction(undefined, undefined, [], undefined, undefined, expression);
  }

  /** `($.enter(), expression)`: an expression that runs as a function does, with its entry counted first. */
  #entering(expression: ts.Expression, received: readonly ts.Expression[]): ts.Expression {
    return this.#factory.createParenthesizedExpression(this.#factory.createComma(this.#call('enter', received), expression));
  }

  /** Everything that a function gets from its caller: its parameters by name, and `...arguments` when it uses that. */
  #received(called: ts.SignatureDeclaration): ts.Expression[] {
    const f = this.#factory;
    const parameters = called.parameters.flatMap((parameter) => boundNames(parameter.name)).filter((name) => name !== 'this');
    const received: ts.Expression[] = parameters.map((name) => f.createIdentifier(name));
    if (!ts.isArrowFunction(called) && usesArguments(called)) received.push(f.createSpreadElement(f.createIdentifier('arguments')));
    return received;
  }

  /** The body of a loop, with one step counted at its start. */
  #ticking(body: ts.Statement): ts.Statement {
    const tick = this.#factory.createExpressionStatement(this.#call('tick', []));
    return this.#factory.createBlock([tick, ...(ts.isBlock(body) ? body.statements : [body])], true);
  }
}

/**
 * Rewrites the source of an app so that its operators and conditions go through `$`, the checker's object.
 * In a file that uses the name `$` itself, the object gets another name.
 * It also counts each step of a loop and each entry of a function, so that code without an end ends the run.
 * The result is plain JavaScript that also runs on plain values, where `$` does what the operator did.
 */
export class Rewriter {
  readonly #operatorsUrl: string;

  constructor(operatorsUrl: string) {
    this.#operatorsUrl = operatorsUrl;
  }

  rewrite(source: string, fileName: string): string {
    const rewrite: ts.TransformerFactory<ts.SourceFile> = (context) => (root) => new FileRewrite(context, new Names(root)).file(root, this.#operatorsUrl);
    // The map in the result leads back to the lines of the app, so a reason can name them.
    const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, verbatimModuleSyntax: true, inlineSourceMap: true };
    return ts.transpileModule(source, { fileName, transformers: { before: [rewrite] }, compilerOptions }).outputText;
  }
}
