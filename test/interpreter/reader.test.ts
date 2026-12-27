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
    ...['**', '&', '|', '^', '<<', '>>', '>>>', '=', '+=', '&&=', '||=', '??=', 'instanceof', 'in'].map((operator) => ({ body: `return v ${operator} 1;`, what: `the operator "${operator}"` })),
    { body: 'return (v, 1);', what: 'the operator ","' },
    { body: 'return ~v;', what: 'the operator "~"' },
    { body: 'return ++v;', what: 'the operator "++"' },
    { body: 'return --v;', what: 'the operator "--"' },
    { body: 'return v++;', what: 'PostfixUnaryExpression' },
    { body: 'return delete v.a;', what: 'DeleteExpression' },
    { body: 'switch (v) {}', what: 'SwitchStatement' },
    { body: 'while (v) {}', what: 'WhileStatement' },
    // The reader reads each side, also the one that never runs.
    { body: 'return false && v.a;', what: 'PropertyAccessExpression' },
    { body: 'if (false) throw v;', what: 'ThrowStatement' },
    { body: 'if (v) return 1; else throw v;', what: 'ThrowStatement' },
    { body: 'return v.a;', what: 'PropertyAccessExpression' },
    { body: 'return v();', what: 'CallExpression' },
    { body: 'return await v;', what: 'AwaitExpression' },
    { body: 'return v as any;', what: 'AsExpression' },
    { body: 'return v!;', what: 'NonNullExpression' },
    { body: 'return `${v}`;', what: 'TemplateExpression' },
    { body: 'return [v];', what: 'ArrayLiteralExpression' },
    { body: 'return { v };', what: 'ObjectLiteralExpression' },
    { body: 'return 1n;', what: 'BigIntLiteral' },
    { body: 'return /a/;', what: 'RegularExpressionLiteral' },
    { body: 'return this;', what: 'ThisKeyword' },
    { body: 'return () => 1;', what: 'ArrowFunction' },
    { body: 'throw v;', what: 'ThrowStatement' },
    { body: ';', what: 'EmptyStatement' },
    { body: 'function f() {}', what: 'FunctionDeclaration' },
    { body: 'class A {}', what: 'ClassDeclaration' },
    { body: 'const { a } = v;', what: 'ObjectBindingPattern' },
    { body: 'const [a] = v;', what: 'ArrayBindingPattern' },
    { body: 'var a = 1;', what: 'the declaration "var a = 1"' },
    { body: 'let a;', what: 'a variable without an initial value' },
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
    { source: 'export default async function handler(...v: any[]) {}', reason: 'the interpreter does not read the part "dotDotDotToken" of Parameter (orders.ts:1)' },
    { source: 'export default async function handler(v = 1) {}', reason: 'the interpreter does not read the part "initializer" of Parameter (orders.ts:1)' },
    { source: 'export default async function handler({ v }: any) {}', reason: 'the interpreter does not read ObjectBindingPattern (orders.ts:1)' },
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
  ],
  ({ source, reason }) =>
    test(`reader: a file is refused: ${JSON.stringify(source)}`, () => {
      assert.throws(() => readHandler(source, 'src/orders.ts'), new Refusal(reason));
    }),
);

void test('interpreter: only the reader imports typescript, and no file runs text as code', async () => {
  const folder = join(import.meta.dirname, '../../src/interpreter');
  const files = await Array.fromAsync(glob('**/*.ts', { cwd: folder }));
  const found: string[] = [];

  for (const file of files) {
    const source = ts.createSourceFile(file, await readFile(join(folder, file), 'utf8'), ts.ScriptTarget.ESNext, true);
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && ['eval', 'Function'].includes(node.text)) found.push(`${file} uses ${node.text}`);
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) found.push(`${file} imports at run time`);
      if (ts.isStringLiteralLike(node) && /^(node:)?(vm|module)$/.test(node.text)) found.push(`${file} names ${node.text}`);
      if (ts.isStringLiteralLike(node) && node.text === 'typescript') found.push(`${file} imports typescript`);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  assert.deepEqual(found, ['reader.ts imports typescript']);
});
