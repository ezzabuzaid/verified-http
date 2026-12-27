import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { Refusal } from '../../src/check/refusal.ts';
import { loadApp } from '../../src/interpreter/modules.ts';
import { startSmt } from '../../src/smt/smt.ts';
import { SymbolicInteger } from '../../src/symbolic/symbolic-integer.ts';
import { loadTexts, mainOf, statePathsOf } from './module-apps.ts';

// It stands first, because no handler may have run in this process before it.
void test('module code: a file can read the message of its own error', async () => {
  const app = await loadTexts({ 'main.ts': "export let a = ''; try { throw new Error('mine'); } catch (error) { a = (error as Error).message; }" });

  assert.equal(app.exported('a'), 'mine');
});

void test('module code: a loop without an end refuses the whole app with its line', async () => {
  await assert.rejects(loadApp(mainOf('endless')), new Refusal('a loop in the code of a module ran for more than 1,000 turns (wait.ts:3)'));
});

void test.each(
  [
    { code: 'const f = (n: number): number => (n < 2 ? n : f(n - 1) + f(n - 2));\nf(30);', reason: 'the code of a module called the functions of the app more than 1,000 times (main.ts:1)' },
    { code: 'const f = (): number => f();\nf();', reason: 'the app called its functions more than 50 deep, as an endless recursion does (main.ts:1)' },
    { code: 'const f = async () => 1;\nvoid f();', reason: 'the interpreter follows a promise only in "await", in the "return" of an async function and in "await Promise.all(list)" (main.ts:2)' },
    { code: 'const f = async () => 1;\nf();', reason: 'a promise is neither awaited nor returned when its statement ends (main.ts:2)' },
    { code: 'const f = async () => 1;\nexport const a = f();', reason: 'the interpreter follows a promise only in "await", in the "return" of an async function and in "await Promise.all(list)" (main.ts:2)' },
    { code: '\nconst a = new Promise(() => {});', reason: 'the interpreter does not follow "new Promise" (main.ts:2)' },
    { code: '\nconst a = Date.now();', reason: 'code that belongs to no run of a handler asks for a value that changes each time (main.ts:2)' },
    { code: '\nsetTimeout(() => {}, 1);', reason: 'the interpreter does not follow setTimeout, which stands outside the app (main.ts:2)' },
    { code: '\nconst a = performance.now();', reason: 'the interpreter does not follow performance.now, which stands outside the app (main.ts:2)' },
    { code: '\nif (process.env.A) {}', reason: 'the interpreter does not follow process.env.A, which stands outside the app (main.ts:2)' },
    { code: '\nprocess.env.A = "1";', reason: 'the interpreter does not follow process.env, which stands outside the app (main.ts:2)' },
    { code: '\nconst { a = 1 } = process.env;', reason: 'the interpreter does not follow process.env.a, which stands outside the app (main.ts:2)' },
  ],
  ({ code, reason }) =>
    test(`module code: ${JSON.stringify(code)} refuses the whole app`, async () => {
      await assert.rejects(loadTexts({ 'main.ts': code }), new Refusal(reason));
    }),
);

void test('module code: each file has a count of steps of its own', async () => {
  const loop = 'export let sum = 0; for (let n = 0; n < 900; n += 1) sum += 1;';
  const app = await loadTexts({ 'a.ts': loop, 'b.ts': loop, 'main.ts': "import { sum as a } from './a.ts'; import { sum as b } from './b.ts'; export const both = a + b;" });

  assert.equal(app.exported('both'), 1_800);
});

/** The reason for a value of a library, without the line. */
function fromLibrary(name: string, library = 'zod'): string {
  return `the interpreter has no model for ${name}, which comes from the library "${library}"`;
}

void test.each(
  [
    { handler: 'callSchema', reason: `${fromLibrary('zod.object(…)')} (main.ts:14)` },
    { handler: 'callLibrary', reason: `${fromLibrary('z')} (main.ts:15)` },
    { handler: 'callImport', reason: `${fromLibrary('uptime', 'node:os')} (main.ts:16)` },
    { handler: 'makeNew', reason: `${fromLibrary('Hono', 'hono')} (main.ts:17)` },
    { handler: 'readResult', reason: `${fromLibrary('uptime(…)', 'node:os')} (main.ts:18)` },
    { handler: 'behindCondition', reason: `${fromLibrary('zod.array(…).max(…)')} (main.ts:19)` },
    { handler: 'behindObject', reason: `${fromLibrary('zod.array(…).max(…)')} (main.ts:20)` },
    { handler: 'behindPattern', reason: `${fromLibrary('zod.array(…).max(…)')} (main.ts:25)` },
    { handler: 'behindCallback', reason: `${fromLibrary('zod.array(…).max(…)')} (main.ts:27)` },
    { handler: 'behindCall', reason: `${fromLibrary('zod.array(…).max(…)')} (main.ts:28)` },
    { handler: 'useEnvironment', reason: 'the interpreter does not follow process.env, which stands outside the app (main.ts:30)' },
    { handler: 'usePort', reason: 'the interpreter does not follow process.env.PORT, which stands outside the app (main.ts:31)' },
    { handler: 'useTimer', reason: 'the interpreter does not follow setTimeout, which stands outside the app (main.ts:33)' },
    { handler: 'useProcess', reason: 'the interpreter does not know the name "process" (main.ts:35)' },
  ],
  ({ handler, reason }) =>
    test(`module code: ${handler} uses something from outside the app in a request, and is refused by its name`, async () => {
      const smt = await startSmt();
      const app = await loadApp(mainOf('library'));

      const [path] = statePathsOf(smt, app, handler, [new SymbolicInteger(smt, smt.int('v'), undefined)]);

      assert.equal(path?.ending, `refuses: ${reason}`);
    }),
);

void test.each(['const other = z;', 'if (size > 1 && z === z) return 1;'], (code) =>
  test(`module code: ${code} is refused in a request, also when the value of the library is only moved or compared`, async () => {
    const smt = await startSmt();
    const app = await loadTexts({ 'main.ts': `import { z } from 'zod';\nexport const handler = async (size: number) => { ${code} };` });

    const [path] = statePathsOf(smt, app, 'handler', [new SymbolicInteger(smt, smt.int('v'), undefined)]);

    assert.equal(path?.ending, `refuses: ${fromLibrary('z')} (main.ts:2)`);
  }),
);

void test('module code: an app with another copy of a package than the check has is refused', async () => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'module-code-')));
  try {
    await mkdir(join(folder, 'node_modules/zod'), { recursive: true });
    await writeFile(join(folder, 'main.ts'), "import 'zod';");

    await assert.rejects(loadApp(join(folder, 'main.ts')), new Refusal('the interpreter does not find the package of "zod", or finds another one than the app does (main.ts:1)'));
  } finally {
    await rm(folder, { recursive: true });
  }
});

void test('module code: a list that a library got can still be read in a request', async () => {
  const smt = await startSmt();
  const app = await loadApp(mainOf('library'));

  const [path] = statePathsOf(smt, app, 'readKnown');

  assert.equal(path?.ending, 'returns 2');
});

// Each code uses a library as Node.js does, and the check loads the real one.
void test.each(
  [
    { code: "import { join } from 'node:path';\nif (join('a', 'b') === 'a/b') {}", reason: `${fromLibrary('join(…)', 'node:path')} (main.ts:2)` },
    { code: "import * as z from 'zod';\nz.string().refine((text) => text.length > 1);", reason: 'the interpreter does not give a function to zod.string(…).refine (main.ts:2)' },
    { code: "import * as z from 'zod';\nz.object({ a: { b: [() => 1] } });", reason: 'the interpreter does not give a function to zod.object (main.ts:2)' },
    { code: "import * as z from 'zod';\nz.literal(Math);", reason: 'the interpreter does not give an object that it cannot look into to zod.literal (main.ts:2)' },
    { code: "import * as z from 'zod';\nz.missing();", reason: 'main.ts ends with an error while it loads (TypeError: ' },
    { code: "import { join } from 'node:path';\njoin(1);", reason: 'main.ts ends with an error while it loads (TypeError: ' },
    { code: "import * as z from 'zod'; const list = ['a']; z.enum(list);\nlist.push('b');", reason: 'the code changes the object in "list" of the module (main.ts:1), which zod.enum got before (main.ts:2)' },
    { code: "import { setTimeout } from 'node:timers/promises';\nsetTimeout(1);", reason: 'setTimeout gives a promise, and the code of a module cannot wait for it (main.ts:2)' },
    { code: "import * as z from 'zod';\nconst all = [z.enum(['a']).options].flat();", reason: 'the interpreter does not call Array.prototype.flat with an object that it cannot look into (main.ts:2)' },
    { code: "import * as z from 'zod';\nconst all = [1].concat(z.enum(['a']).options);", reason: 'the interpreter does not call Array.prototype.concat with an object that it cannot look into (main.ts:2)' },
    { code: "import * as z from 'zod';\nconst all = [1].flatMap(() => z.enum(['a']).options);", reason: `${fromLibrary('zod.enum(…).options')} (main.ts:2)` },
    { code: "import * as z from 'zod';\nconst all = [...z.enum(['a']).options];", reason: `${fromLibrary('zod.enum(…).options')} (main.ts:2)` },
    { code: "import * as z from 'zod';\nconst box = { make: z.string }; box.make();", reason: `${fromLibrary('zod.string')} (main.ts:2)` },
    { code: "\nimport { missing } from 'node:util';", reason: '"node:util" has no export "missing" (main.ts:2)' },
    { code: "import 'no-such-package';", reason: 'the interpreter does not find the package of "no-such-package", or finds another one than the app does (main.ts:1)' },
    { code: "import '#internal';", reason: 'the interpreter does not load "#internal", which is no file of the app and no package (main.ts:1)' },
    { code: "import '/etc/hosts';", reason: 'the interpreter does not load "/etc/hosts", which is no file of the app and no package (main.ts:1)' },
    { code: "import 'data:text/javascript,1';", reason: 'the interpreter does not load "data:text/javascript,1", which is no file of the app and no package (main.ts:1)' },
  ],
  ({ code, reason }) =>
    test(`module code: ${JSON.stringify(code)} refuses the whole app`, async () => {
      await assert.rejects(loadTexts({ 'main.ts': code }), (error) => {
        assert.ok(error instanceof Refusal);
        assert.equal(error.message.slice(0, reason.length), reason);
        return true;
      });
    }),
);

void test('module code: an object that a library changes refuses the whole app, because the library got a copy', async () => {
  const loading = loadTexts({ 'main.ts': "import { core } from 'zod'; const stats = {};\ncore.util.assignProp(stats, 'count', 1);" });

  await assert.rejects(loading, new Refusal('core.util.assignProp changes an object that the app gave it (main.ts:2)'));
});
