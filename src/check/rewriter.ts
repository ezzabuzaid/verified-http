import ts from 'typescript';
import { appCode } from './app-code.ts';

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
/**
 * Globals that reach outside the store. A handler that uses one cannot be followed.
 * The guard of calls does not make this list needless: it judges neither a read such as `process.env`, nor the load of the module, nor the replay, which must not send a real request to the network.
 */
const OUTSIDE = new Set(['fetch', 'process', 'globalThis', 'require', 'eval', 'Function', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'crypto', 'navigator', 'WebSocket', 'XMLHttpRequest']);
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

/** Whether a node is only parentheses or a type around an expression. */
function isWrapper(node: ts.Node): node is ts.ParenthesizedExpression | ts.NonNullExpression | ts.AsExpression | ts.SatisfiesExpression | ts.TypeAssertion {
  return ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node);
}

/** An expression without the parentheses and the types around it. */
function bare(expression: ts.Expression): ts.Expression {
  return isWrapper(expression) ? bare(expression.expression) : expression;
}

/** An expression with all the parentheses and the types around it. */
function outermost(expression: ts.Node): ts.Node {
  return isWrapper(expression.parent) ? outermost(expression.parent) : expression;
}

type Member = ts.PropertyAccessExpression | ts.ElementAccessExpression;

function isMember(node: ts.Node): node is Member {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

/** Whether a link of an optional chain is a call. A call inside a key or an argument is no link. */
function chainCalls(node: ts.Expression): boolean {
  if (ts.isNonNullExpression(node)) return chainCalls(node.expression);
  return ts.isOptionalChain(node) && (ts.isCallExpression(node) || (isMember(node) && chainCalls(node.expression)));
}

/** The function of a call as the user wrote it, without the types: `(a as any).b` is `a.b`. JavaScript names it so too, in `a.b is not a function`. */
function calleeText(callee: ts.Expression): string {
  const node = bare(callee);
  const dot = ts.isOptionalChain(node) && !ts.isNonNullExpression(node) && node.questionDotToken ? '?.' : '';
  if (ts.isPropertyAccessExpression(node)) return `${calleeText(node.expression)}${dot || '.'}${node.name.text}`;
  if (ts.isElementAccessExpression(node)) return `${calleeText(node.expression)}${dot}[${node.argumentExpression.getText()}]`;
  if (ts.isCallExpression(node)) return `${calleeText(node.expression)}${dot}(${node.arguments.map((each) => each.getText()).join(', ')})`;
  return ts.isIdentifier(node) ? node.text : callee.getText();
}

/** Code on one line. Of long code the start and the end stay, because the end has the name of the function. */
function shortened(code: string): string {
  const line = code.replace(/\s+/g, ' ');
  return line.length <= 80 ? line : `${line.slice(0, 30)} … ${line.slice(-45)}`;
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
  const isPart = ts.isArrayLiteralExpression(parent) || ts.isObjectLiteralExpression(parent) || ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent) || isWrapper(parent);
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

function isDerived(node: ts.ClassLikeDeclaration): boolean {
  return node.heritageClauses?.some((clause) => clause.token === K.ExtendsKeyword) ?? false;
}

/** The nearest function around a node. The value of a class field and a static block run as functions of their own. A node of the module itself has none. */
function functionAround(node: ts.Node): ts.Node | undefined {
  return ts.findAncestor(node.parent, (each) => ts.isFunctionLike(each) || ts.isPropertyDeclaration(each) || ts.isClassStaticBlockDeclaration(each));
}

/** Whether a property or an element is what an assignment, a step, a `delete` or a loop writes, also inside a pattern, in parentheses or with a type. */
function isWritten(member: ts.Node): boolean {
  const whole = outermost(member);
  return isTarget(whole) || writtenBy(whole.parent) === whole || ts.isDeleteExpression(whole.parent);
}

/** The places that are new in each turn of a loop: the code around a variable that decides how often the variable is made. */
type Scope = ts.SignatureDeclaration | ts.PropertyDeclaration | ts.ClassStaticBlockDeclaration | ts.ForOfStatement;

/**
 * The nearest function, or body of a `for…of` loop, around a node. The list that a loop reads is not in its body.
 * @param isInTurn whether a body of a loop counts. A `var` belongs to the function, so all turns share it.
 */
function scopeOf(node: ts.Node, isInTurn: boolean): Scope | undefined {
  for (let child = node, { parent } = node; parent; child = parent, { parent } = parent) {
    if (ts.isFunctionLike(parent) || ts.isPropertyDeclaration(parent) || ts.isClassStaticBlockDeclaration(parent)) return parent;
    if (isInTurn && ts.isForOfStatement(parent) && child !== parent.expression) return parent;
  }
  return undefined;
}

/** The statements of a scope, where a name that stands at their start can be read. An arrow function such as `(a) => a` has none. */
function bodyOf(scope: Scope): ts.Node | undefined {
  if (ts.isForOfStatement(scope)) return scope.statement;
  return ts.isFunctionLike(scope) && 'body' in scope && scope.body && ts.isBlock(scope.body) ? scope.body : undefined;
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

  /** The package that a name is imported from. A file of the app is no package. */
  packageOf(name: ts.Identifier): string | undefined {
    const [declaration] = this.#checker.getSymbolAtLocation(name)?.declarations ?? [];
    const from = declaration && ts.findAncestor(declaration, ts.isImportDeclaration)?.moduleSpecifier;
    return from && ts.isStringLiteral(from) && !from.text.startsWith('.') ? from.text : undefined;
  }

  /** Whether the function that uses a name declares the variable itself. Such a variable is new in each call. */
  isLocal(name: ts.Identifier): boolean {
    const declarations = this.#declarationsOf(name);
    const own = functionAround(name);
    return declarations.length > 0 && declarations.every((declaration) => !isOnlyType(declaration) && functionAround(declaration) === own);
  }

  /** The scope that makes a variable: a function for each call, and the body of a `for…of` loop for each turn. A variable of the file and a global have none. */
  scopeOf(name: ts.Identifier): Scope | undefined {
    const scopes = this.#declarationsOf(name).map((declaration) => {
      const isVar = (ts.isVariableDeclaration(declaration) || ts.isBindingElement(declaration)) && (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.BlockScoped) === 0;
      return scopeOf(declaration, !isVar);
    });
    return scopes.every((scope) => scope === scopes[0]) ? scopes[0] : undefined;
  }

  #declarationsOf(name: ts.Identifier): readonly ts.Declaration[] {
    // In `{ a } = …` the name stands for a property too, and TypeScript gives the property first.
    const symbol = ts.isShorthandPropertyAssignment(name.parent) ? this.#checker.getShorthandAssignmentValueSymbol(name.parent) : this.#checker.getSymbolAtLocation(name);
    return symbol?.declarations ?? [];
  }
}

/** Rewrites one file. */
class FileRewrite {
  readonly #context: ts.TransformationContext;
  readonly #factory: ts.NodeFactory;
  readonly #names: Names;
  /** The name of the checker's object in this file. The printer writes a name that the file has nowhere, so no code of the app can hide it. */
  readonly #operators: ts.Identifier;
  /** The name that holds the turn of a loop over rows, for the statements of each scope that need one. */
  readonly #turns = new Map<ts.Node, ts.Identifier>();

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
    const node = this.#calling(original) ?? ts.visitEachChild(original, this.visit, this.#context);
    return this.#counted(original, this.#announced(original, this.#rewritten(original, node)));
  };

  /**
   * Says a write before it happens: `seen = true` becomes `($.writes('changes the variable "seen"'), seen = true)`.
   * A loop such as `for (seen of list)` writes too, and there the call stands in front of the list.
   */
  #announced(original: ts.Node, node: ts.Node): ts.Node {
    const f = this.#factory;
    const write = this.#outerWrite(original);
    const calls = [...(write === undefined ? [] : [this.#call('writes', [f.createStringLiteral(write)])]), ...this.#outerChanges(original)];
    if (calls.length === 0) return node;
    // Each call has the place of the write in the source map, so a reason can name the line.
    const announcing = (expression: ts.Expression): ts.Expression =>
      f.createParenthesizedExpression([...calls.map((call) => ts.setSourceMapRange(call, original)), expression].reduce((before, next) => f.createComma(before, next)));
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

  /**
   * Says each change of a node that a loop over rows can make to something older than its turn: `$.changes('changes the variable "count"', turn)`.
   * A variable that is made as often as the write runs says nothing. The object of a property is asked where it stands: `#changedObject`.
   */
  #outerChanges(node: ts.Node): ts.CallExpression[] {
    const f = this.#factory;
    if (ts.isDeleteExpression(node)) {
      const place = bare(node.expression);
      return isMember(place) && !this.#hasObject(place) ? [this.#call('changes', [f.createStringLiteral(`deletes ${this.#place(place)}`)])] : [];
    }
    const target = loopTarget(node) ?? writtenBy(node);
    if (!target || (ts.isBinaryExpression(node) && isTarget(node))) return [];
    return placesOf(target).flatMap((place) => {
      const write = f.createStringLiteral(`changes ${this.#place(place)}`);
      if (!ts.isIdentifier(place)) return isMember(place) && this.#hasObject(place) ? [] : [this.#call('changes', [write])];
      const scope = this.#names.scopeOf(place);
      if (scope === scopeOf(node, true)) return [];
      const turn = scope && this.#turnOf(scope, node);
      return [this.#call('changes', turn ? [write, turn] : [write])];
    });
  }

  /** The name that holds the turn which made a scope. A write outside the statements of the scope, such as one in the default value of a parameter, cannot read it. */
  #turnOf(scope: Scope, write: ts.Node): ts.Identifier | undefined {
    const body = bodyOf(scope);
    if (!body || !ts.findAncestor(write, (each) => each === body)) return undefined;
    const known = this.#turns.get(body);
    if (known) return known;
    const turn = this.#factory.createUniqueName('turn', ts.GeneratedIdentifierFlags.Optimistic | ts.GeneratedIdentifierFlags.FileLevel);
    this.#turns.set(body, turn);
    return turn;
  }

  /** `const turn = $.turn();` at the start of the statements of a scope, when a write asks for it. The write stands inside, so it was rewritten before. */
  #rememberedTurn(body: ts.Node): ts.Statement[] {
    const f = this.#factory;
    const turn = this.#turns.get(body);
    return turn ? [f.createVariableStatement(undefined, f.createVariableDeclarationList([f.createVariableDeclaration(turn, undefined, undefined, this.#call('turn', []))], ts.NodeFlags.Const))] : [];
  }

  /** A `var` in the body of a loop is one variable for all turns, and its declaration writes to it. So the start of the body says that write. */
  #sharedVariable(loop: ts.ForOfStatement): ts.Statement[] {
    const f = this.#factory;
    const findVar = (node: ts.Node): ts.VariableDeclarationList | undefined => {
      if (ts.isFunctionLike(node) || ts.isClassLike(node)) return undefined;
      return ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.BlockScoped) === 0 ? node : ts.forEachChild(node, findVar);
    };
    const list = findVar(loop.statement);
    const [name] = list?.declarations.flatMap((declaration) => boundNames(declaration.name)) ?? [];
    if (!list || name === undefined) return [];
    return [f.createExpressionStatement(ts.setSourceMapRange(this.#call('changes', [f.createStringLiteral(`changes the variable "${name}"`)]), list))];
  }

  /** Whether the object of a property stands as a value of its own. `super` is no value, and a part of an optional chain cannot leave the chain. */
  #hasObject(member: Member): boolean {
    return member.expression.kind !== K.SuperKeyword && !ts.isOptionalChain(member);
  }

  /** The object of a property or an element that is written: `o.a = 1` becomes `$.changed('changes the property "a"', o).a = 1`. */
  #changedObject(original: Member, node: ts.Node): ts.Node {
    const f = this.#factory;
    if (!isMember(node) || !this.#hasObject(original) || !isWritten(original)) return node;
    const isDeleted = ts.isDeleteExpression(outermost(original).parent);
    const object = ts.setSourceMapRange(this.#call('changed', [f.createStringLiteral(`${isDeleted ? 'deletes' : 'changes'} ${this.#place(original)}`), node.expression]), original);
    return ts.isPropertyAccessExpression(node) ? f.updatePropertyAccessExpression(node, object, node.name) : f.updateElementAccessExpression(node, object, node.argumentExpression);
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
      // The object of a class that extends no other one exists from the start. The constructor of any other class gets it from `super()`.
      const isFirst = ts.isConstructorDeclaration(original.parent) && !isDerived(original.parent.parent);
      const made = isFirst ? [f.createExpressionStatement(this.#call('made', [f.createThis()]))] : [];
      return f.updateBlock(node, [f.createExpressionStatement(this.#marked(this.#call('enter', this.#received(original.parent)))), ...this.#rememberedTurn(original), ...made, ...node.statements]);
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
      const first = [...this.#sharedVariable(original), ...this.#rememberedTurn(original.statement)];
      const body = first.length === 0 ? node.statement : f.createBlock([...first, ...(ts.isBlock(node.statement) ? node.statement.statements : [node.statement])], true);
      return f.updateForOfStatement(node, node.awaitModifier, node.initializer, this.#call('iterate', [node.expression]), body);
    }
    if (ts.isClassLike(original) && ts.isClassLike(node)) return this.#classOfApp(original, node);
    if (this.#isMemberOfGlobal(original, 'Math', 'random')) return this.#call('outside', [f.createStringLiteral('Math.random')]);
    if (isMember(original)) return this.#changedObject(original, node);
    if (ts.isThrowStatement(node)) return f.updateThrowStatement(node, this.#call('thrown', [node.expression]));
    // A list of the module itself is older than every run, so only a list in a function is told.
    if ((ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) && !isTarget(original) && functionAround(original)) return this.#call('made', [node]);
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

  #visited(expression: ts.Expression): ts.Expression {
    return ts.visitNode(expression, this.visit, ts.isExpression);
  }

  /** The arguments of a call as one list: `[a, ...b]`. */
  #list(parameters: readonly ts.Expression[] | undefined): ts.Expression {
    return this.#factory.createArrayLiteralExpression((parameters ?? []).map((each) => this.#visited(each)));
  }

  /**
   * Sends each call, each `new` and each tagged template through the checker's object, which decides whether the function may run.
   * The parts keep their order: receiver, key, function, arguments. Gives nothing for a node that calls nothing.
   */
  #calling(node: ts.Node): ts.Expression | undefined {
    const f = this.#factory;
    if (ts.isDeleteExpression(node)) {
      const chain = bare(node.expression);
      // `delete a?.b().c` is true when the chain ends early.
      return ts.isOptionalChain(chain) && chainCalls(chain) ? this.#chain(chain, (value) => f.createDeleteExpression(value), () => f.createTrue()) : undefined;
    }
    if (ts.isExpression(node) && ts.isOptionalChain(node)) return chainCalls(node) ? this.#chain(node, (value) => value, () => f.createVoidZero()) : undefined;
    if (ts.isTaggedTemplateExpression(node)) {
      // `$.strings` is a tag itself, so JavaScript still makes the strings, once for each place.
      const strings = f.createTaggedTemplateExpression(f.createPropertyAccessExpression(this.#operators, 'strings'), undefined, ts.visitNode(node.template, this.visit, ts.isTemplateLiteral));
      return this.#guarded('call', node, node.tag, [this.#callee(node.tag), strings]);
    }
    if (ts.isNewExpression(node)) {
      if (this.#isGlobal(node.expression, 'Date')) return this.#call('date', (node.arguments ?? []).map((each) => this.#visited(each)));
      return this.#guarded('construct', node, node.expression, [this.#visited(node.expression), this.#list(node.arguments)]);
    }
    if (!ts.isCallExpression(node)) return undefined;
    const { expression, arguments: parameters } = node;
    if (expression.kind === K.SuperKeyword) {
      const checked = this.#guarded('parent', node, expression, [f.createMetaProperty(K.NewKeyword, f.createIdentifier('target')), this.#list(parameters)]);
      return f.updateCallExpression(node, expression, undefined, [f.createSpreadElement(checked)]);
    }
    if (expression.kind === K.ImportKeyword) {
      const [specifier, ...options] = parameters.map((each) => this.#visited(each));
      return specifier && f.updateCallExpression(node, expression, undefined, [this.#guarded('imported', node, expression, [specifier]), ...options]);
    }
    if (this.#isMemberOfGlobal(expression, 'Date', 'now')) return this.#call('now', []);
    return this.#guarded('call', node, expression, [this.#callee(expression), this.#list(parameters)]);
  }

  /**
   * One call of the checker's object that stands for a call of the app, with the words of the user first.
   * It has the place of the name of the function in the source map, so a reason names that line and not the one where a chain over many lines starts.
   */
  #guarded(method: string, node: ts.CallExpression | ts.NewExpression | ts.TaggedTemplateExpression, callee: ts.Expression, parameters: readonly ts.Expression[]): ts.Expression {
    const inner = bare(callee);
    const named = ts.isPropertyAccessExpression(inner) ? inner.name : node;
    const call = this.#call(method, [this.#factory.createStringLiteral(this.#wordsOf(node, callee)), ...parameters]);
    return ts.setSourceMapRange(call, { pos: named.getStart(), end: node.end });
  }

  /** A call as the user wrote it, without its arguments: `a.b(…)`. A function of a package also gets the name of the package. */
  #wordsOf(node: ts.CallExpression | ts.NewExpression | ts.TaggedTemplateExpression, callee: ts.Expression): string {
    const name = shortened(calleeText(callee));
    if (ts.isTaggedTemplateExpression(node)) return `${name}\`…\``;
    const root = rootOf(callee);
    const module = root && this.#names.packageOf(root);
    const parameters = node.arguments?.length ? '(…)' : '()';
    return `${ts.isNewExpression(node) ? 'new ' : ''}${name}${parameters}${module === undefined ? '' : ` of "${module}"`}`;
  }

  /** The function of a call with its receiver: `$.method(a, "b")` for `a.b(…)`, and `$.callee(f)` for a function without a receiver. */
  #callee(expression: ts.Expression): ts.Expression {
    const f = this.#factory;
    const inner = bare(expression);
    // The parentheses of `(a?.b)(…)` end the chain, and the call still has the receiver `a`.
    if (ts.isOptionalChain(inner)) return this.#chainCallee(inner, (callee) => callee, () => this.#call('callee', [f.createVoidZero()]));
    if (!isMember(inner) || this.#isMemberOfGlobal(inner, 'Math', 'random')) return this.#call('callee', [this.#visited(expression)]);
    if (inner.expression.kind === K.SuperKeyword) return this.#call('superMethod', [f.createThis(), ts.visitEachChild(inner, this.visit, this.#context)]);
    return this.#member(inner, this.#visited(inner.expression));
  }

  #member(access: Member, receiver: ts.Expression): ts.Expression {
    const f = this.#factory;
    if (ts.isElementAccessExpression(access)) return this.#call('method', [receiver, this.#visited(access.argumentExpression)]);
    const { name } = access;
    if (!ts.isPrivateIdentifier(name)) return this.#call('method', [receiver, f.createStringLiteral(name.text)]);
    const read = f.createArrowFunction(undefined, undefined, [f.createParameterDeclaration(undefined, undefined, 'part')], undefined, undefined, f.createPropertyAccessExpression(f.createIdentifier('part'), name));
    return this.#call('privateMethod', [receiver, read]);
  }

  /**
   * An optional chain with a call in it: `a?.b(c).d` becomes `($.isMissing(a) ? undefined : $.call("a?.b(…)", $.method($.kept(), "b"), [c]).d)`.
   * @param then makes the rest of the expression from the value of the chain
   * @param missing the value when the chain ends early
   */
  #chain(node: ts.Expression, then: (value: ts.Expression) => ts.Expression, missing: () => ts.Expression): ts.Expression {
    const f = this.#factory;
    // `a?.b!.c` is one chain: the `!` is only a type.
    if (ts.isNonNullExpression(node)) return this.#chain(node.expression, then, missing);
    if (!ts.isOptionalChain(node)) return then(this.#visited(node));
    if (ts.isCallExpression(node)) {
      const called = (callee: ts.Expression): ts.Expression => then(this.#guarded('call', node, node.expression, [callee, this.#list(node.arguments)]));
      const unlessMissing = (callee: ts.Expression): ts.Expression => this.#unless(this.#guarded('isMissingCallee', node, node.expression, [callee]), called, missing);
      return this.#chainCallee(node.expression, node.questionDotToken ? unlessMissing : called, missing);
    }
    if (!isMember(node)) return then(this.#visited(node));
    const read = (value: ts.Expression): ts.Expression =>
      then(ts.isElementAccessExpression(node) ? f.createElementAccessExpression(value, this.#visited(node.argumentExpression)) : f.createPropertyAccessExpression(value, node.name));
    return this.#chainObject(node, read, missing);
  }

  /** The function of a call inside a chain. It keeps the receiver, as in `a?.b.c(…)`. */
  #chainCallee(node: ts.Expression, then: (callee: ts.Expression) => ts.Expression, missing: () => ts.Expression): ts.Expression {
    if (ts.isNonNullExpression(node)) return this.#chainCallee(node.expression, then, missing);
    if (!ts.isOptionalChain(node)) return then(this.#callee(node));
    if (!isMember(node)) return this.#chain(node, (value) => then(this.#call('callee', [value])), missing);
    return this.#chainObject(node, (object) => then(this.#member(node, object)), missing);
  }

  /** The object of a property or an element inside a chain. With `?.` the chain ends when the object is missing. */
  #chainObject(member: Member, then: (object: ts.Expression) => ts.Expression, missing: () => ts.Expression): ts.Expression {
    const unlessMissing = (object: ts.Expression): ts.Expression => this.#unless(this.#call('isMissing', [object]), then, missing);
    return this.#chain(member.expression, member.questionDotToken ? unlessMissing : then, missing);
  }

  /** The value is read again as the first thing after the test, so one place in the checker's object holds it, also around an `await` or a `yield`. */
  #unless(isMissing: ts.Expression, then: (value: ts.Expression) => ts.Expression, missing: () => ts.Expression): ts.Expression {
    const f = this.#factory;
    return f.createParenthesizedExpression(f.createConditionalExpression(isMissing, undefined, missing(),undefined, then(this.#call('kept', []))));
  }

  /** Puts the mark of the app into the text of a function or a class. */
  #marked<Node extends ts.Node>(node: Node): Node {
    return ts.addSyntheticLeadingComment(node, K.MultiLineCommentTrivia, ` ${appCode.mark} `, false);
  }

  /**
   * Marks a class as code of the app. An empty static block carries the mark, because a class can have no function.
   * A class that extends another one and has no constructor passes all its arguments on without a word. So it gets that constructor in writing, and the call of it is guarded.
   */
  #classOfApp(original: ts.ClassLikeDeclaration, node: ts.ClassLikeDeclaration): ts.ClassLikeDeclaration {
    const f = this.#factory;
    const members: ts.ClassElement[] = [this.#marked(f.createClassStaticBlockDeclaration(f.createBlock([])))];
    if (isDerived(original) && !original.members.some(ts.isConstructorDeclaration)) {
      const checked = this.#call('parent', [f.createStringLiteral('super(…)'), f.createMetaProperty(K.NewKeyword, f.createIdentifier('target')), f.createIdentifier('all')]);
      const call = f.createCallExpression(f.createSuper(), undefined, [f.createSpreadElement(ts.setSourceMapRange(checked, original))]);
      members.push(f.createConstructorDeclaration(undefined, [f.createParameterDeclaration(undefined, f.createToken(K.DotDotDotToken), 'all')], f.createBlock([f.createExpressionStatement(call)])));
    }
    members.push(...node.members);
    return ts.isClassDeclaration(node)
      ? f.updateClassDeclaration(node, node.modifiers, node.name, node.typeParameters, node.heritageClauses, members)
      : f.updateClassExpression(node, node.modifiers, node.name, node.typeParameters, node.heritageClauses, members);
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

  #call(method: string, parameters: readonly ts.Expression[]): ts.CallExpression {
    return this.#factory.createCallExpression(this.#factory.createPropertyAccessExpression(this.#operators, method), undefined, parameters);
  }

  /** `() => expression`. */
  #later(expression: ts.Expression): ts.Expression {
    return this.#factory.createArrowFunction(undefined, undefined, [], undefined, undefined, expression);
  }

  /** `($.enter(), expression)`: an expression that runs as a function does, with its entry counted first. */
  #entering(expression: ts.Expression, received: readonly ts.Expression[]): ts.Expression {
    return this.#factory.createParenthesizedExpression(this.#factory.createComma(this.#marked(this.#call('enter', received)), expression));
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
 * It does more than that, and each job closes a way in which a run could say something wrong:
 * - it counts each step of a loop and each entry of a function, so that code without an end ends the run;
 * - it sends each call, each `new` and each tagged template through the guard, which decides whether the checker can follow the function;
 * - it puts a call in front of each write that can outlive its function, because a filter and an invariant may not write;
 * - it asks at each write which turn of a loop made the variable or the object, because a loop over rows may change only what its turn made;
 * - it tells of each list and each object that a function writes out, so the guard knows them from those that are older than the run;
 * - it gives the error of a `throw`, and each error that reaches a `catch` or a `finally`, to the checker before the app can drop it;
 * - it replaces the clock and everything from outside the store, such as `fetch` and the imports of other modules.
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
