import assert from 'node:assert/strict';
import { glob, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import ts from 'typescript';
import { Refusal } from '../../src/check/refusal.ts';
import { readParts } from '../../src/interpreter/parts.ts';
import { ParsedFile, readHandler } from '../../src/interpreter/reader.ts';

/** A file with one handler. The first line of the body is line 2. */
function handlerOf(body: string): string {
  return `export default async function handler(v: any, w: any, c: any): Promise<any> {\n${body}\n}\n`;
}

/** The first node of a file that the test looks for. */
function firstNode<Node extends ts.Node>(file: ParsedFile, isWanted: (node: ts.Node) => node is Node): Node {
  const find = (node: ts.Node): Node | undefined => (isWanted(node) ? node : ts.forEachChild(node, find));
  const found = file.statements.map(find).find((node) => node !== undefined);
  assert.ok(found);
  return found;
}

void test('parts: a node with a child that the reader forgot is refused with its kind and its line', () => {
  const file = new ParsedFile('\nconst { a, ...rest } = b;', 'orders.ts');
  const element = firstNode(file, (node): node is ts.BindingElement => ts.isBindingElement(node) && node.dotDotDotToken !== undefined);

  // This reader knows only the name, as the first probe of the interpreter did.
  const read = (): string => readParts(element, file, (parts) => parts.take('name').getText());

  assert.throws(read, new Refusal('the interpreter does not read the part "dotDotDotToken" of BindingElement (orders.ts:2)'));
});

void test('parts: a fact that is no child, such as the operator, is a part too', () => {
  const file = new ParsedFile('-a;', 'orders.ts');
  const negation = firstNode(file, ts.isPrefixUnaryExpression);

  const read = (): string => readParts(negation, file, (parts) => parts.take('operand').getText());

  assert.throws(read, new Refusal('the interpreter does not read the part "operator" of PrefixUnaryExpression (orders.ts:1)'));
});

void test('parts: a flag that the reader did not take is refused', () => {
  const file = new ParsedFile('const a = 1;', 'orders.ts');
  const list = firstNode(file, ts.isVariableDeclarationList);

  const read = (): number => readParts(list, file, (parts) => parts.take('declarations').length);

  assert.throws(read, new Refusal('the interpreter does not read the flag "Const" of VariableDeclarationList (orders.ts:1)'));
});

void test('parts: a node whose parts are all taken is read', () => {
  const file = new ParsedFile('-a;', 'orders.ts');
  const negation = firstNode(file, ts.isPrefixUnaryExpression);

  const operand = readParts(negation, file, (parts) => {
    parts.take('operator');
    return parts.take('operand').getText();
  });

  assert.equal(operand, 'a');
});

void test.each(
  [
    { code: 'a + b;', kind: ts.SyntaxKind.BinaryExpression, parts: ['left', 'operatorToken', 'right'] },
    { code: '!a;', kind: ts.SyntaxKind.PrefixUnaryExpression, parts: ['operator', 'operand'] },
    { code: 'typeof a;', kind: ts.SyntaxKind.TypeOfExpression, parts: ['expression'] },
    { code: 'void a;', kind: ts.SyntaxKind.VoidExpression, parts: ['expression'] },
    { code: 'a ? b : c;', kind: ts.SyntaxKind.ConditionalExpression, parts: ['condition', 'questionToken', 'whenTrue', 'colonToken', 'whenFalse'] },
    { code: 'if (a) b; else c;', kind: ts.SyntaxKind.IfStatement, parts: ['expression', 'thenStatement', 'elseStatement'] },
    { code: 'a++;', kind: ts.SyntaxKind.PostfixUnaryExpression, parts: ['operator', 'operand'] },
    { code: 'delete a.b;', kind: ts.SyntaxKind.DeleteExpression, parts: ['expression'] },
    { code: 'a.b;', kind: ts.SyntaxKind.PropertyAccessExpression, parts: ['expression', 'name'] },
    { code: 'a[b];', kind: ts.SyntaxKind.ElementAccessExpression, parts: ['expression', 'argumentExpression'] },
    { code: 'a<string>(b);', kind: ts.SyntaxKind.CallExpression, parts: ['expression', 'typeArguments', 'arguments'] },
    { code: 'new A<string>(b);', kind: ts.SyntaxKind.NewExpression, parts: ['expression', 'typeArguments', 'arguments'] },
    { code: '`a${b}c`;', kind: ts.SyntaxKind.TemplateExpression, parts: ['head', 'templateSpans'] },
    { code: '`a${b}c`;', kind: ts.SyntaxKind.TemplateSpan, parts: ['expression', 'literal'] },
    { code: '`a${b}c`;', kind: ts.SyntaxKind.TemplateHead, parts: ['text'] },
    { code: '[...a];', kind: ts.SyntaxKind.SpreadElement, parts: ['expression'] },
    { code: '({ ...a });', kind: ts.SyntaxKind.SpreadAssignment, parts: ['expression'] },
    { code: '({ a: b });', kind: ts.SyntaxKind.PropertyAssignment, parts: ['name', 'initializer'] },
    { code: '({ [a]: b });', kind: ts.SyntaxKind.ComputedPropertyName, parts: ['expression'] },
    { code: '({ a = 1 } = b);', kind: ts.SyntaxKind.ShorthandPropertyAssignment, parts: ['name', 'objectAssignmentInitializer', 'equalsToken'] },
    { code: 'const { a: b = 1 } = c;', kind: ts.SyntaxKind.BindingElement, parts: ['propertyName', 'name', 'initializer'] },
    { code: 'function f<T>(a: T): T {}', kind: ts.SyntaxKind.FunctionDeclaration, parts: ['name', 'typeParameters', 'parameters', 'type', 'body'] },
    { code: '(a?: number) => a;', kind: ts.SyntaxKind.Parameter, parts: ['name', 'questionToken', 'type'] },
    { code: 'async <T>(a): T => a;', kind: ts.SyntaxKind.ArrowFunction, parts: ['modifiers', 'typeParameters', 'parameters', 'type', 'equalsGreaterThanToken', 'body'] },
    { code: '(async function* a() {});', kind: ts.SyntaxKind.FunctionExpression, parts: ['modifiers', 'asteriskToken', 'name', 'parameters', 'body'] },
    { code: 'while (a) b;', kind: ts.SyntaxKind.WhileStatement, parts: ['expression', 'statement'] },
    { code: 'do a; while (b);', kind: ts.SyntaxKind.DoStatement, parts: ['statement', 'expression'] },
    { code: 'for (a; b; c) d;', kind: ts.SyntaxKind.ForStatement, parts: ['initializer', 'condition', 'incrementor', 'statement'] },
    { code: 'for (a of b) c;', kind: ts.SyntaxKind.ForOfStatement, parts: ['initializer', 'expression', 'statement'] },
    { code: 'for (a in b) c;', kind: ts.SyntaxKind.ForInStatement, parts: ['initializer', 'expression', 'statement'] },
    { code: 'a: for (;;) break a;', kind: ts.SyntaxKind.BreakStatement, parts: ['label'] },
    { code: 'a: for (;;) continue a;', kind: ts.SyntaxKind.ContinueStatement, parts: ['label'] },
    { code: 'a: b;', kind: ts.SyntaxKind.LabeledStatement, parts: ['label', 'statement'] },
    { code: 'switch (a) { case b: c; }', kind: ts.SyntaxKind.CaseClause, parts: ['expression', 'statements'] },
    { code: 'throw a;', kind: ts.SyntaxKind.ThrowStatement, parts: ['expression'] },
    { code: 'try {} catch (a) {} finally {}', kind: ts.SyntaxKind.TryStatement, parts: ['tryBlock', 'catchClause', 'finallyBlock'] },
    { code: 'try {} catch (a) {}', kind: ts.SyntaxKind.CatchClause, parts: ['variableDeclaration', 'block'] },
  ],
  ({ code, kind, parts }) =>
    test(`parts: a reader that takes nothing of ${code} is refused with every part`, () => {
      const file = new ParsedFile(code, 'orders.ts');
      const node = firstNode(file, (each): each is ts.Node => each.kind === kind);

      const read = (): number => readParts(node, file, () => 0);

      const list = parts.map((part) => `the part "${part}"`).join(' and ');
      assert.throws(read, new Refusal(`the interpreter does not read ${list} of ${ts.SyntaxKind[kind]} (orders.ts:1)`));
    }),
);

// Each body has one thing that the reader does not know, on line 3.
void test.each(
  [
    ...['**', '&', '|', '^', '<<', '>>', '>>>', '**=', '&=', '|=', '^=', '<<=', '>>=', '>>>='].map((operator) => ({ body: `return v ${operator} 1;`, what: `the operator "${operator}"` })),
    { body: 'return ~v;', what: 'the operator "~"' },
    // The reader reads each side, also the one that never runs.
    { body: 'return false && v?.a(~v);', what: 'the operator "~"' },
    { body: 'if (false) throw ~v;', what: 'the operator "~"' },
    { body: 'if (v) return 1; else throw ~v;', what: 'the operator "~"' },
    // An optional chain is read, and what stands in one is refused as elsewhere.
    { body: 'return v?.a[~v];', what: 'the operator "~"' },
    { body: 'return v.a?.b(async function* () {}).c;', what: 'the part "asteriskToken" of FunctionExpression' },
    { body: 'return v?.[~v];', what: 'the operator "~"' },
    { body: 'return v?.(~v);', what: 'the operator "~"' },
    { body: 'return delete v?.a;', what: 'a write to PropertyAccessExpression' },
    { body: 'return v.#a;', what: 'PrivateIdentifier' },
    { body: 'return new v(~v);', what: 'the operator "~"' },
    { body: 'return new (class {})();', what: 'ClassExpression' },
    { body: 'return new.target;', what: 'MetaProperty' },
    { body: "return import('a');", what: 'ImportKeyword' },
    { body: 'return v`a`;', what: 'TaggedTemplateExpression' },
    { body: 'return delete v;', what: '"delete" of a name' },
    { body: 'return await ~v;', what: 'the operator "~"' },
    { body: 'return <any>v;', what: 'TypeAssertionExpression' },
    { body: 'return `${1}${~v}`;', what: 'the operator "~"' },
    { body: 'return v`a${1}`;', what: 'TaggedTemplateExpression' },
    { body: 'return [1, , 2];', what: 'a list with a hole' },
    { body: 'return { a() {} };', what: 'MethodDeclaration' },
    { body: 'return { get a() { return 1; } };', what: 'GetAccessor' },
    { body: 'return { set a(b) {} };', what: 'SetAccessor' },
    { body: 'return { a = 1 };', what: 'the part "objectAssignmentInitializer" and the part "equalsToken" of ShorthandPropertyAssignment' },
    { body: 'return 1n;', what: 'BigIntLiteral' },
    { body: 'return /a/;', what: 'RegularExpressionLiteral' },
    { body: 'return this;', what: 'ThisKeyword' },
    { body: 'return () => this;', what: 'ThisKeyword' },
    { body: 'return function () { return this; };', what: 'ThisKeyword' },
    { body: 'return async () => ~v;', what: 'the operator "~"' },
    { body: 'return async function* () {};', what: 'the part "asteriskToken" of FunctionExpression' },
    { body: 'async function* f() {}', what: 'the part "asteriskToken" of FunctionDeclaration' },
    { body: 'declare async function f() {}', what: 'the word "declare" of FunctionDeclaration' },
    { body: 'function* f() {}', what: 'the part "asteriskToken" of FunctionDeclaration' },
    { body: 'return function* () {};', what: 'the part "asteriskToken" of FunctionExpression' },
    { body: 'return (public a) => 1;', what: 'the part "modifiers" of Parameter' },
    { body: 'return (...a = 1) => 1;', what: 'the part "initializer" of Parameter' },
    { body: 'class A {}', what: 'ClassDeclaration' },
    { body: 'const [...a = 1] = v;', what: 'the part "initializer" of BindingElement' },
    { body: 'try {} catch (a = 1) {}', what: 'the part "initializer" of VariableDeclaration' },
    { body: 'for await (const a of v) {}', what: 'the part "awaitModifier" of ForOfStatement' },
    { body: 'for (const a = 1 of v) {}', what: 'the part "initializer" of VariableDeclaration' },
    { body: 'for (var a = 0; ; ) {}', what: 'the declaration "var a = 0"' },
    { body: 'for (var a of v) {}', what: 'the declaration "var a"' },
    { body: 'v() = 1;', what: 'a write to CallExpression' },
    { body: '[v] += 1;', what: 'a write to ArrayLiteralExpression' },
    { body: '({ v }) = 1;', what: 'a write to ParenthesizedExpression' },
    { body: 'let a; ({ a() {} } = v);', what: 'MethodDeclaration' },
    { body: 'debugger;', what: 'DebuggerStatement' },
    { body: 'var a = 1;', what: 'the declaration "var a = 1"' },
    { body: 'let a!: any = 1;', what: 'the part "exclamationToken" of VariableDeclaration' },
    { body: 'declare const a: any;', what: 'the flag "Ambient" of Identifier' },
    { body: 'declare const a = 1;', what: 'the flag "Ambient" of Identifier' },
    { body: 'using a = null;', what: 'the declaration "using a = null"' },
    { body: 'await using a = null;', what: 'the flag "Using" of VariableDeclarationList' },
  ],
  ({ body, what }) =>
    test(`reader: ${body} is refused with its name and its line`, () => {
      assert.throws(() => readHandler(handlerOf(`\n${body}`), 'src/orders.ts'), new Refusal(`the interpreter does not read ${what} (orders.ts:3)`));
    }),
);

void test.each(
  [
    { source: 'export default async function handler(...v: any[], w: any) {}', reason: 'a parameter stands after the rest parameter (orders.ts:1)' },
    { source: 'export default async function handler(v = ~1) {}', reason: 'the interpreter does not read the operator "~" (orders.ts:1)' },
    { source: 'export default async function handler({ v, ...w, x }: any) {}', reason: 'something stands after the rest of a pattern (orders.ts:1)' },
    // JavaScript has no such parameter: the first value goes to `v`.
    { source: 'export default async function handler(this: any, v: any) {}', reason: 'the interpreter does not read a parameter with the name "this" (orders.ts:1)' },
    { source: 'export default async function* handler() {}', reason: 'the interpreter does not read the part "asteriskToken" of FunctionDeclaration (orders.ts:1)' },
    { source: 'export default function handler() {}', reason: 'the interpreter reads only one function of a file, the async one that is its default export (orders.ts:1)' },
    { source: 'function helper() {}\nexport default async function handler() {}', reason: 'the interpreter reads only one function of a file, the async one that is its default export (orders.ts:1)' },
    { source: 'export default async function handler(): Promise<any>;', reason: 'a function must have a body (orders.ts:1)' },
    { source: 'let count = 0;\nexport default async function handler() {}', reason: 'the interpreter does not read VariableStatement (orders.ts:1)' },
    { source: 'export default async function handler() {}\nlet count = 0;', reason: 'the interpreter does not read VariableStatement (orders.ts:2)' },
    { source: '', reason: 'the file has no handler (orders.ts:1)' },
    // The parser reads this as `return (v);` and only reports the error.
    { source: 'export default async function handler(v: any) {\nreturn (v; }', reason: "the file has a syntax error: ')' expected. (orders.ts:2)" },
    { source: 'export default async function handler() { let a = 1;\nlet a = 2; }', reason: 'the name "a" is declared twice in one block (orders.ts:2)' },
    { source: 'export default async function handler(a: any) {\nlet a = 2; }', reason: 'the name "a" is declared twice in one block (orders.ts:2)' },
    { source: 'export default async function handler(a: any,\na: any) {}', reason: 'the name "a" is declared twice in one block (orders.ts:2)' },
    // JavaScript does not load the next ones, and the parser of TypeScript reports nothing.
    { source: 'export default async function handler(v: any) {\nreturn v ?? 1 || 2; }', reason: '"??" stands beside "&&" or "||" without parentheses (orders.ts:2)' },
    { source: 'export default async function handler(v: any) {\nreturn v && 1 ?? 2; }', reason: '"??" stands beside "&&" or "||" without parentheses (orders.ts:2)' },
    { source: 'export default async function handler(v: any) {\nif (v) const a = 1; }', reason: 'a declaration stands behind an "if" without a block (orders.ts:2)' },
    ...[
      { body: 'if (v) function f() {}', reason: 'a declaration stands behind an "if" without a block' },
      { body: 'while (v) let a = 1;', reason: 'a declaration stands behind a loop without a block' },
      { body: 'here: function f() {}', reason: 'a declaration stands behind a label without a block' },
      { body: 'const a;', reason: 'a constant or a pattern has no initial value' },
      { body: 'let [a];', reason: 'a constant or a pattern has no initial value' },
      { body: 'function f(): void;', reason: 'a function must have a body' },
      { body: 'let a; function a() {}', reason: 'the name "a" is declared twice in one block' },
      { body: 'const { a, b: [a] } = v;', reason: 'the name "a" is declared twice in one block' },
      { body: 'const f = (a, ...a) => 1;', reason: 'the name "a" is declared twice in one block' },
      { body: 'const f = ({ a }) => { let a; };', reason: 'the name "a" is declared twice in one block' },
      { body: 'try {} catch (a) { let a; }', reason: 'the name "a" is declared twice in one block' },
      { body: 'for (let a, a; ; ) {}', reason: 'the name "a" is declared twice in one block' },
      { body: 'for (const [a, a] of v) {}', reason: 'the name "a" is declared twice in one block' },
      { body: 'switch (v) { case 1: let a; case 2: let a; }', reason: 'the name "a" is declared twice in one block' },
      { body: 'switch (v) { default: default: }', reason: 'a "switch" has more than one "default"' },
      { body: 'for (const a, b of v) {}', reason: 'a loop over a list declares one variable or one pattern' },
      { body: 'const [...a, b] = v;', reason: 'something stands after the rest of a pattern' },
      { body: 'let a, b; [...a, b] = v;', reason: 'something stands after the rest of a pattern' },
      { body: 'let a, b; ({ ...a, b } = v);', reason: 'something stands after the rest of a pattern' },
      { body: 'const f = () => await v;', reason: 'an "await" stands outside the body of an async function' },
      { body: 'function f() { return await v; }', reason: 'an "await" stands outside the body of an async function' },
      { body: 'const f = async (a = await v) => a;', reason: 'an "await" stands outside the body of an async function' },
      { body: 'const f = (a = await v) => a;', reason: 'an "await" stands outside the body of an async function' },
    ].map(({ body, reason }) => ({ source: `export default async function handler(v: any) {\n${body} }`, reason: `${reason} (orders.ts:2)` })),
  ],
  ({ source, reason }) =>
    test(`reader: a file is refused: ${JSON.stringify(source)}`, () => {
      assert.throws(() => readHandler(source, 'src/orders.ts'), new Refusal(reason));
    }),
);

void test('reader: the types of an app change nothing about its tree', () => {
  const typed = `const f = <T,>(a: T, b?: number, ...c: readonly number[]): T => a; function g<T>(a: T): T { return f<T>(a as T); }
    for (const [d] of v as number[][]) (g(d!) satisfies any); try { throw v; } catch (error: unknown) { (v as any).e = [1] as const; }`;
  const plain = `const f = (a, b, ...c) => a; function g(a) { return f(a); }
    for (const [d] of v) g(d); try { throw v; } catch (error) { v.e = [1]; }`;

  assert.deepEqual(readHandler(handlerOf(typed), 'orders.ts'), readHandler(handlerOf(plain), 'orders.ts'));
});

/** Whether a text is the module name in the one import of `node:module` that is allowed: modules.ts asks Node.js which package a file finds, and that runs no code. */
function asksForPackages(file: string, { parent }: ts.StringLiteralLike): boolean {
  return file === 'modules.ts' && ts.isImportDeclaration(parent) && parent.importClause?.getText() === '{ findPackageJSON }';
}

/** Each way in a file of the interpreter to run text as code, to load a module at run time, or to get TypeScript. */
function waysToCode(file: string, text: string): readonly string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && ['eval', 'Function'].includes(node.text)) found.push(`${file} uses ${node.text}`);
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) found.push(`${file} imports at run time`);
    if (ts.isStringLiteralLike(node) && /^(node:)?(vm|module)$/.test(node.text) && !(node.text === 'node:module' && asksForPackages(file, node))) found.push(`${file} names ${node.text}`);
    if (ts.isStringLiteralLike(node) && node.text === 'typescript') found.push(`${file} imports typescript`);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true));
  return found;
}

void test('interpreter: only the reader imports typescript, only modules.ts loads a library, and no file runs text as code', async () => {
  const folder = join(import.meta.dirname, '../../src/interpreter');
  const files = await Array.fromAsync(glob('**/*.ts', { cwd: folder }));

  const found = await Promise.all(files.map(async (file) => waysToCode(file, await readFile(join(folder, file), 'utf8'))));

  assert.deepEqual(found.flat().toSorted(), ['modules.ts imports at run time', 'reader.ts imports typescript']);
});

void test.each(
  [
    { file: 'modules.ts', text: "import { findPackageJSON } from 'node:module';", found: [] },
    { file: 'calls.ts', text: "import { findPackageJSON } from 'node:module';", found: ['calls.ts names node:module'] },
    { file: 'modules.ts', text: "import { findPackageJSON } from 'module';", found: ['modules.ts names module'] },
    { file: 'modules.ts', text: "import { findPackageJSON } from 'node:vm';", found: ['modules.ts names node:vm'] },
    { file: 'modules.ts', text: "import { runInThisContext } from 'vm';", found: ['modules.ts names vm'] },
    ...[
      "import module from 'node:module';",
      "import module, { findPackageJSON } from 'node:module';",
      "import * as module from 'node:module';",
      "import { createRequire } from 'node:module';",
      "import { register } from 'node:module';",
      "import { registerHooks } from 'node:module';",
      "import { Module } from 'node:module';",
      "import { findPackageJSON, createRequire } from 'node:module';",
      "import { createRequire as findPackageJSON } from 'node:module';",
      "import 'node:module';",
      "import module = require('node:module');",
      "export { createRequire } from 'node:module';",
      "export * from 'node:module';",
      "const module = require('node:module');",
      "const module = process.getBuiltinModule('node:module');",
      'const module = process.getBuiltinModule(`node:module`);',
    ].map((text) => ({ file: 'modules.ts', text, found: ['modules.ts names node:module'] })),
    { file: 'modules.ts', text: "const module = await import('node:module');", found: ['modules.ts imports at run time', 'modules.ts names node:module'] },
    { file: 'modules.ts', text: "eval('1');", found: ['modules.ts uses eval'] },
    { file: 'modules.ts', text: "new Function('return 1');", found: ['modules.ts uses Function'] },
  ],
  ({ file, text, found }) =>
    test(`interpreter: the rule about code gives ${found.length} findings for ${JSON.stringify(text)} in ${file}`, () => {
      assert.deepEqual(waysToCode(file, text), found);
    }),
);
