import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { Refusal } from '../../src/check/refusal.ts';
import { callHandler, isAppFunction } from '../../src/interpreter/functions.ts';
import { loadApp } from '../../src/interpreter/modules.ts';
import { startSmt } from '../../src/smt/smt.ts';
import { SymbolicInteger } from '../../src/symbolic/symbolic-integer.ts';
import { symbolicRecord } from '../../src/symbolic/symbolic.ts';
import { loadTexts, mainOf, realModule, runHandler, statePathsOf } from './module-apps.ts';
import { followPaths } from './paths.ts';

void test.each(
  [
    { app: 'helpers', handler: 'helper', values: [11], what: 'a function, a default, a renamed import and a constant of another file' },
    { app: 'helpers', handler: 'helper', values: [10], what: 'the other side of a condition in another file' },
    { app: 'helpers', handler: 'computed', values: [], what: 'what the code of another file computed, also with patterns' },
    { app: 'helpers', handler: 'star', values: [11], what: 'the names that a star passes on, through a namespace' },
    { app: 'helpers', handler: 'renamed', values: [2], what: 'names that another file passes on under a new name' },
    { app: 'helpers', handler: 'namespace', values: [], what: 'a namespace that another file passes on' },
    { app: 'helpers', handler: 'plain', values: [11], what: 'a handler that is not async' },
    { app: 'helpers', handler: 'default', values: [11], what: 'the default export' },
    { app: 'live', handler: 'seen', values: [], what: 'a variable that its file changes after others imported it' },
    { app: 'loops', handler: 'result', values: [], what: 'loops and a recursion in the code of a file' },
    { app: 'state', handler: 'readAll', values: [], what: 'an object of the module' },
  ],
  ({ app, handler, values, what }) =>
    test(`modules: ${what}: ${handler} of ${app} gives what Node.js gives`, async () => {
      const smt = await startSmt();
      const real = await realModule(app);

      const found = runHandler(smt, await loadApp(mainOf(app)), handler, values);

      assert.deepStrictEqual(found, await real[handler]?.(...values));
    }),
);

void test('modules: a helper in another file is entered with an unknown value, and takes both sides', async () => {
  const smt = await startSmt();
  const app = await loadApp(mainOf('helpers'));

  const paths = statePathsOf(smt, app, 'plain', [new SymbolicInteger(smt, smt.int('v'), undefined)]);

  assert.deepEqual(paths.map(({ ending }) => ending), ['returns "large"', 'returns "small"']);
});

void test('modules: a refusal in a helper of another file names that file and its line', async () => {
  const smt = await startSmt();
  const app = await loadApp(mainOf('helpers'));

  const paths = statePathsOf(smt, app, 'failing', [symbolicRecord([['size', 1]])]);

  assert.deepEqual(paths.map(({ ending }) => ending), ['refuses: the interpreter has no model for the property "note" of a row or a body (rules.ts:20)']);
});

void test('modules: a handler can be a function that stands in an object', async () => {
  const smt = await startSmt();
  const app = await loadTexts({ 'main.ts': 'const add = (n: number) => n + 1; export const routes = { add };' });
  const { add } = app.exported('routes') as { readonly add: unknown };
  assert.ok(isAppFunction(add));

  const [found] = followPaths(smt, () => callHandler(add, [2]));

  assert.equal(found?.path.ending, 'returns 3');
});

void test('modules: two files that import each other are refused with both paths', async () => {
  const loading = loadApp(mainOf('cycle'));

  await assert.rejects(loading, new Refusal('the files parts/other.ts and main.ts import each other, and the interpreter follows no such cycle (other.ts:2)'));
});

void test('modules: an import of types alone runs no file, and an import with types in its braces does', async () => {
  const types = { 'types.ts': 'export type A = 1; missing();' };
  const erased = await loadTexts({ ...types, 'main.ts': "import type { A } from './types.ts'; export type { A } from './types.ts'; export const a: A = 1;" });

  const kept = loadTexts({ ...types, 'main.ts': "import { type A } from './types.ts'; export const a: A = 1;" });

  assert.equal(erased.exported('a'), 1);
  await assert.rejects(kept, new Refusal('the interpreter does not know the name "missing" (types.ts:1)'));
});

void test('modules: a file is evaluated once, after the files that it imports and in their order', async () => {
  const app = await loadTexts({
    'log.ts': 'export const log: string[] = [];',
    'a.ts': "import './c.ts'; import { log } from './log.ts'; log.push('a');",
    'b.ts': "import { log } from './log.ts'; import './c.ts'; log.push('b');",
    'c.ts': "import { log } from './log.ts'; log.push('c');",
    'main.ts': "log.push('main'); export { log } from './log.ts'; import './a.ts'; import './b.ts'; import { log } from './log.ts';",
  });

  assert.deepEqual(app.exported('log'), ['c', 'a', 'b', 'main']);
});

void test.each(
  [
    { code: 'export interface A { a: 1 } type B = A; const b: B = { a: 1 }; export { b };', name: 'b', value: { a: 1 } },
    { code: 'export function f() { interface A { a: 1 } type B = A; return 1; } export const a = f();', name: 'a', value: 1 },
    { code: 'export default { a: 1 };', name: 'default', value: { a: 1 } },
    { code: 'export let a = 1; export default a; a = 2;', name: 'default', value: 1 },
    { code: 'export default function f() { return 1; } export const a = f();', name: 'a', value: 1 },
    { code: 'export const a = f(); export default function f() { return 1; }', name: 'a', value: 1 },
    { code: 'const a = 1; export { a as b, a as "c d" };', name: 'c d', value: 1 },
    { code: 'export let a = 1; { a = 2; }', name: 'a', value: 2 },
    { code: 'export let a = 0; if (a === 0) a = 5; else a = 6;', name: 'a', value: 5 },
    { code: "export let a = ''; try { JSON.parse('{'); } catch { a = 'caught'; }", name: 'a', value: 'caught' },
  ],
  ({ code, name, value }) =>
    test(`modules: the export "${name}" of ${code}`, async () => {
      const app = await loadTexts({ 'main.ts': code });

      assert.deepEqual(app.exported(name), value);
    }),
);

void test('modules: a file of JavaScript has no types, so `a<b>(c)` is two comparisons', async () => {
  const app = await loadTexts({ 'plain.js': 'const a = 1, b = 2, c = 3; export const d = a<b>(c);', 'main.ts': "export { d } from './plain.js';" });

  assert.equal(app.exported('d'), false);
});

// Each app is refused as a whole.
void test.each(
  [
    { files: { 'main.ts': '\nexport class A {}' }, reason: 'the interpreter does not read ClassDeclaration (main.ts:2)' },
    { files: { 'main.ts': '\nenum A { B }' }, reason: 'the interpreter does not read EnumDeclaration (main.ts:2). Use a union of literals, or an object with "as const"' },
    { files: { 'main.ts': 'namespace A { export const b = 1; }' }, reason: 'the interpreter does not read ModuleDeclaration (main.ts:1)' },
    { files: { 'main.ts': "import a = require('zod');" }, reason: 'the interpreter does not read ImportEqualsDeclaration (main.ts:1)' },
    { files: { 'main.ts': 'const a = 1; export = a;' }, reason: 'the interpreter does not read the part "isExportEquals" of ExportAssignment (main.ts:1)' },
    { files: { 'main.ts': "const a = require('zod');" }, reason: 'the interpreter does not know the name "require" (main.ts:1)' },
    { files: { 'main.ts': 'const a = import.meta.url;' }, reason: 'the interpreter does not read MetaProperty (main.ts:1)' },
    { files: { 'main.ts': 'const a = await 1;' }, reason: 'an "await" stands outside the body of an async function (main.ts:1)' },
    { files: { 'main.ts': "import a from './a.json' with { type: 'json' };" }, reason: 'the interpreter does not read the part "assertClause" and the part "attributes" of ImportDeclaration (main.ts:1)' },
    { files: { 'main.ts': "import defer * as a from './other.ts';", 'other.ts': '' }, reason: 'the interpreter does not read the part "phaseModifier" of ImportClause (main.ts:1)' },
    { files: { 'main.ts': 'declare const a: any;' }, reason: 'the interpreter does not read the word "declare" of VariableStatement (main.ts:1)' },
    { files: { 'main.ts': 'export var a = 1;' }, reason: 'the interpreter does not read the declaration "var a = 1" (main.ts:1)' },
    { files: { 'main.ts': 'if (true) type A = 1;' }, reason: 'the interpreter does not read TypeAliasDeclaration (main.ts:1)' },
    { files: { 'main.ts': 'return 1;' }, reason: 'a "return" stands outside a function (main.ts:1)' },
    { files: { 'main.ts': "import { a } from './other.ts'; let a = 1;", 'other.ts': 'export const a = 1;' }, reason: 'the name "a" is declared twice in one block (main.ts:1)' },
    { files: { 'main.ts': 'const a = 1; export { a };\nexport { a };' }, reason: 'the name "a" is exported twice (main.ts:2)' },
    { files: { 'main.ts': 'type A = 1; export { A };' }, reason: 'the file exports the name "A", and it has no such variable (main.ts:1)' },
    { files: { 'main.ts': "import { b } from './other.ts';", 'other.ts': 'export const a = 1;' }, reason: '"./other.ts" has no export "b" (main.ts:1)' },
    { files: { 'main.ts': "\nimport './missing.ts';" }, reason: 'the file "./missing.ts" is not there (main.ts:2)' },
    { files: { 'main.ts': "import './other';", other: '' }, reason: 'the interpreter reads only files with the end .ts, .mts, .js or .mjs, and not "./other" (main.ts:1)' },
    { files: { 'main.ts': "import './other.ts?again';", 'other.ts': '' }, reason: 'the interpreter does not read "./other.ts?again", because a "?" or a "#" makes a second module of one file (main.ts:1)' },
    { files: { 'main.ts': "import './main.ts';" }, reason: 'the files main.ts and main.ts import each other, and the interpreter follows no such cycle (main.ts:1)' },
    { files: { 'main.ts': "import { a } from './both.ts';", 'both.ts': "export * from './a.ts'; export * from './b.ts';", 'a.ts': 'export const a = 1;', 'b.ts': 'export const a = 2;' }, reason: '"./both.ts" gets the export "a" from two files (main.ts:1)' },
    { files: { 'main.ts': "import { default as a } from './star.ts';", 'star.ts': "export * from './a.ts';", 'a.ts': 'export default 1;' }, reason: '"./star.ts" has no export "default" (main.ts:1)' },
    { files: { 'main.ts': "import { a } from './a.ts';\na = 2;", 'a.ts': 'export let a = 1;' }, reason: 'main.ts ends with an error while it loads (TypeError: Assignment to constant variable.)' },
    { files: { 'main.ts': "throw new Error('no');" }, reason: 'main.ts ends with an error while it loads (Error: no)' },
    { files: { 'main.ts': "import * as a from './a.ts';\nfor (const name in a) {}", 'a.ts': 'export let a = 1;' }, reason: 'the interpreter does not ask which names a module has (main.ts:2)' },
  ],
  ({ files, reason }) =>
    test(`modules: refused: ${JSON.stringify(files)}`, async () => {
      await assert.rejects(loadTexts(files), new Refusal(reason));
    }),
);

// The rest of the file is followed, and the app knows of the function, because nobody can say what it does.
void test.each(
  [
    { code: 'export async function f() {\nenum A { B } }', reason: 'the interpreter does not read EnumDeclaration (main.ts:2). Use a union of literals, or an object with "as const"' },
    { code: "export const f = async () => import('./other.ts');", reason: 'the interpreter does not read ImportKeyword (main.ts:1)' },
    { code: 'export const f = () => {\nclass A {} };', reason: 'the interpreter does not read ClassDeclaration (main.ts:2)' },
    { code: 'export const f = (a = /x/) => a;', reason: 'the interpreter does not read RegularExpressionLiteral (main.ts:1)' },
    { code: 'export const f = () => { const g = async () => { var a = 1; };\nreturn g(); };', reason: 'the interpreter does not read the declaration "var a = 1" (main.ts:1)' },
    { code: 'export const f = () => { if (true) { const a = 1; let a = 2; } };', reason: 'the name "a" is declared twice in one block (main.ts:1)' },
  ],
  ({ code, reason }) =>
    test(`modules: ${JSON.stringify(code)} costs only the function that has it`, async () => {
      const smt = await startSmt();

      const app = await loadTexts({ 'main.ts': `${code}\nexport const a = 1;` });

      assert.equal(app.exported('a'), 1);
      assert.deepEqual(app.unread.map((each) => each.reason), [reason]);
      assert.deepEqual(statePathsOf(smt, app, 'f').map(({ ending }) => ending), [`refuses: ${reason}`]);
    }),
);

void test('modules: a function that is not read refuses the whole app when the code of a file calls it', async () => {
  await assert.rejects(loadTexts({ 'main.ts': 'const f = () => { class A {} };\nf();' }), new Refusal('the interpreter does not read ClassDeclaration (main.ts:1)'));
});

void test('modules: the same variable that comes through two stars is one variable', async () => {
  const app = await loadTexts({
    'main.ts': "export { a } from './both.ts';",
    'both.ts': "export * from './one.ts'; export * from './two.ts'; export * from './three.ts';",
    'one.ts': "export { a } from './a.ts';",
    'two.ts': "export * from './a.ts';",
    'three.ts': "import { a } from './a.ts'; export { a };",
    'a.ts': 'export const a = 1;',
  });

  assert.equal(app.exported('a'), 1);
});
