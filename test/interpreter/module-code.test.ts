import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { Refusal } from '../../src/check/refusal.ts';
import { loadApp } from '../../src/interpreter/modules.ts';
import { proveApp } from '../../src/interpreter/prove-app.ts';
import { startSmt } from '../../src/smt/smt.ts';
import { SymbolicInteger } from '../../src/symbolic/symbolic-integer.ts';
import { loadTexts, mainOf, statePathsOf } from './module-apps.ts';
import { describeProof, HEAD } from './text-apps.ts';

const REPOSITORY = join(import.meta.dirname, '../..');

/** Proves an app on the disk that finds the packages of the check. Its folder is gone afterwards. The proof names that folder `<app>`. */
async function proofOnDisk(files: Readonly<Record<string, string>>): Promise<ReturnType<typeof describeProof>> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'module-code-')));
  try {
    await symlink(join(REPOSITORY, 'node_modules'), join(folder, 'node_modules'));
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(folder, name)), { recursive: true });
      await writeFile(join(folder, name), text.replace('../../../../src/index.ts', relative(folder, join(REPOSITORY, 'src/index.ts'))));
    }
    const proof = describeProof(await proveApp(join(folder, 'main.ts')));
    return typeof proof === 'string' ? proof.replaceAll(folder, '<app>') : proof;
  } finally {
    await rm(folder, { recursive: true });
  }
}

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
    { handler: 'readResult', reason: `${fromLibrary('z.string(…).parse(…)')} (main.ts:18)` },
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

    await assert.rejects(loadApp(join(folder, 'main.ts')), new Refusal(`the file main.ts finds the package of "zod" in ${join(folder, 'node_modules/zod')}, and the checker finds it in ${join(REPOSITORY, 'node_modules/zod')} (main.ts:1)`));
  } finally {
    await rm(folder, { recursive: true });
  }
});

/** An app of two files that both import `HTTPException`. */
const exceptionApp = {
  'main.ts': [
    HEAD,
    "import { HTTPException } from 'hono/http-exception'; import { conflict, broken } from './errors/errors.ts';",
    "app.post('/undo', async (c: any) => { await wrong(c); try { throw broken(); } catch (error) { if (error instanceof HTTPException) return c.json({}, error.status); return c.json({}); } });",
    "app.post('/conflict', async (c: any) => { await wrong(c); throw conflict(); });",
  ].join('\n'),
  'errors/errors.ts': "import { HTTPException } from 'hono/http-exception'; export const conflict = () => new HTTPException(409); export const broken = () => new HTTPException(503);",
};

/** An app of two files that both import `zod`. */
const schemaApp = {
  'main.ts': `${HEAD}\nimport { body } from './lib/body.ts'; app.post('/a', input(body), async (c: any) => { await c.env.tasks.insert({ total: 5, done: c.req.valid('json').size }); return c.json({}); });`,
  'lib/body.ts': "import * as z from 'zod'; export const body = z.object({ size: z.int32().min(0).max(5) });",
};

/** Another hono, whose class is not the one of the framework. */
const otherHono = {
  'package.json': JSON.stringify({ name: 'hono', type: 'module', exports: { './http-exception': './http-exception.js' } }),
  'http-exception.js': 'export class HTTPException extends Error { constructor(status) { super(); this.status = status; } }',
};

/** Another zod, which lets every number through. */
const otherZod = {
  'package.json': JSON.stringify({ name: 'zod', type: 'module', exports: './index.js' }),
  'index.js': 'const any = { min: () => any, max: () => any }; export const int32 = () => any; export const object = () => ({ safeParse: (data) => ({ success: true, data }) });',
};

function inFolder(folder: string, files: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  return Object.fromEntries(Object.entries(files).map(([name, text]) => [`${folder}/${name}`, text]));
}

// The main file finds the package of the check, and the second file finds another one. A real request uses both.
void test.each(
  [
    { what: 'a hono below it', files: { ...exceptionApp, ...inFolder('errors/node_modules/hono', otherHono) }, specifier: 'hono/http-exception', file: 'errors/errors.ts', other: 'errors/node_modules/hono', own: 'hono' },
    { what: 'a zod below it', files: { ...schemaApp, ...inFolder('lib/node_modules/zod', otherZod) }, specifier: 'zod', file: 'lib/body.ts', other: 'lib/node_modules/zod', own: 'zod' },
    // In a package, Node.js finds the package itself by its own name.
    { what: 'the hono that it is a part of', files: { ...exceptionApp, ...inFolder('errors', otherHono) }, specifier: 'hono/http-exception', file: 'errors/errors.ts', other: 'errors', own: 'hono' },
  ],
  ({ what, files, specifier, file, other, own }) =>
    test(`module code: a second file that finds ${what} makes the whole app UNKNOWN`, async () => {
      const proof = await proofOnDisk(files);

      assert.equal(proof, `the file ${file} finds the package of "${specifier}" in <app>/${other}, and the checker finds it in ${join(REPOSITORY, 'node_modules', own)} (${file.split('/')[1]}:1)`);
    }),
);

void test.each(
  [
    { specifier: 'hono/http-exception', files: exceptionApp, labels: { 'POST /undo': 'PROVED', 'POST /conflict': 'VIOLATED' } },
    { specifier: 'zod', files: schemaApp, labels: { 'POST /a': 'PROVED' } },
  ],
  ({ specifier, files, labels }) =>
    test(`module code: an app whose two files find the same package of "${specifier}" is followed`, async () => {
      const proof = await proofOnDisk(files);

      assert.deepEqual(proof, labels);
    }),
);

// Node.js passes over each of these and takes the zod of the check.
void test.each(
  [
    { what: 'a file where a package would be', files: { 'lib/node_modules/zod': '' } },
    { what: 'a package of the same name without "exports"', files: { 'lib/package.json': JSON.stringify({ name: 'zod' }) } },
    { what: 'a package of the same name whose "exports" is false', files: { 'lib/package.json': JSON.stringify({ name: 'zod', exports: false }) } },
  ],
  ({ what, files }) =>
    test(`module code: an app with ${what} finds the package of the check and is followed`, async () => {
      const proof = await proofOnDisk({ ...schemaApp, ...files });

      assert.deepEqual(proof, { 'POST /a': 'PROVED' });
    }),
);

void test.each(['', '{ "name": ', '[1]'], (manifest) =>
  test(`module code: an app whose package.json is ${JSON.stringify(manifest)} is UNKNOWN, because Node.js does not load it`, async () => {
    const proof = await proofOnDisk({ ...schemaApp, 'lib/package.json': manifest });

    assert.equal(proof, 'Node.js cannot read a package.json (Error: Invalid package config <app>/lib/package.json.) (body.ts:1)');
  }),
);

void test('module code: a list that a library got can still be read in a request', async () => {
  const smt = await startSmt();
  const app = await loadApp(mainOf('library'));

  const [path] = statePathsOf(smt, app, 'readKnown');

  assert.equal(path?.ending, 'returns 2');
});

// Each code uses a library as Node.js does, and the check loads the real one.
void test.each(
  [
    { code: "import * as z from 'zod';\nif (z.string().parse('a') === 'a') {}", reason: `${fromLibrary('zod.string(…).parse(…)')} (main.ts:2)` },
    { code: "import * as z from 'zod';\nz.string().parse(1);", reason: 'main.ts ends with an error while it loads (ZodError: ' },
    { code: "import * as z from 'zod';\nz.string().parseAsync('a');", reason: 'zod.string(…).parseAsync gives a promise, and the code of a module cannot wait for it (main.ts:2)' },
    { code: "import * as z from 'zod';\nz.string().refine((text) => text.length > 1);", reason: 'the interpreter does not give a function to zod.string(…).refine (main.ts:2)' },
    { code: "import * as z from 'zod';\nz.object({ a: { b: [() => 1] } });", reason: 'the interpreter does not give a function to zod.object (main.ts:2)' },
    { code: "import * as z from 'zod';\nz.literal(Math);", reason: 'the interpreter does not give an object that it cannot look into to zod.literal (main.ts:2)' },
    { code: "import * as z from 'zod';\nz.missing();", reason: 'main.ts ends with an error while it loads (TypeError: ' },
    { code: "import * as z from 'zod'; const list = ['a']; z.enum(list);\nlist.push('b');", reason: 'the code changes the object in "list" of the module (main.ts:1), which zod.enum got before (main.ts:2)' },
    { code: "import * as z from 'zod';\nconst all = [z.enum(['a']).options].flat();", reason: 'the interpreter does not call Array.prototype.flat with an object that it cannot look into (main.ts:2)' },
    { code: "import * as z from 'zod';\nconst all = [1].concat(z.enum(['a']).options);", reason: 'the interpreter does not call Array.prototype.concat with an object that it cannot look into (main.ts:2)' },
    { code: "import * as z from 'zod';\nconst all = [1].flatMap(() => z.enum(['a']).options);", reason: `${fromLibrary('zod.enum(…).options')} (main.ts:2)` },
    { code: "import * as z from 'zod';\nconst all = [...z.enum(['a']).options];", reason: `${fromLibrary('zod.enum(…).options')} (main.ts:2)` },
    { code: "import * as z from 'zod';\nconst box = { make: z.string }; box.make();", reason: `${fromLibrary('zod.string')} (main.ts:2)` },
    { code: "\nimport { missing } from 'node:util';", reason: '"node:util" has no export "missing" (main.ts:2)' },
    { code: "import 'no-such-package';", reason: 'the interpreter does not find the package of "no-such-package", or finds another one than the app does (main.ts:1)' },
    { code: "import '@zod';", reason: 'the interpreter does not find the package of "@zod", or finds another one than the app does (main.ts:1)' },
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

/** The reason for a call of a function of Node.js. */
function notCalled(name: string, module: string): string {
  return `the interpreter does not call ${name} of the module "${module}" of Node.js, because a check would do for real what it does`;
}

// A check runs the code of a module. So a call that reaches the machine would happen for real. No call here does harm when the rule is broken and it does happen.
void test.each(
  [
    { code: "import { join } from 'node:path';\nif (join('a', 'b') === 'a/b') {}", reason: `${notCalled('join', 'node:path')} (main.ts:2)` },
    { code: "import { join } from 'node:path';\njoin(1);", reason: `${notCalled('join', 'node:path')} (main.ts:2)` },
    { code: "import { setTimeout } from 'node:timers/promises';\nsetTimeout(1);", reason: `${notCalled('setTimeout', 'node:timers/promises')} (main.ts:2)` },
    { code: "import { uptime } from 'os';\nuptime();", reason: `${notCalled('uptime', 'os')} (main.ts:2)` },
    { code: "import * as files from 'node:fs';\nfiles.promises.rm();", reason: `${notCalled('node:fs.promises.rm', 'node:fs')} (main.ts:2)` },
    { code: "import files from 'node:fs';\nconst { writeFileSync: write } = files; const [other] = [write]; other();", reason: `${notCalled('default.writeFileSync', 'node:fs')} (main.ts:2)` },
    { code: "import { execSync } from 'node:child_process';\nexecSync('true');", reason: `${notCalled('execSync', 'node:child_process')} (main.ts:2)` },
    { code: "import { connect } from 'node:net';\nconnect(1);", reason: `${notCalled('connect', 'node:net')} (main.ts:2)` },
    { code: "import { createServer } from 'node:http';\ncreateServer();", reason: `${notCalled('createServer', 'node:http')} (main.ts:2)` },
    { code: "import { Worker } from 'node:worker_threads';\nnew Worker('a.js');", reason: `${notCalled('Worker', 'node:worker_threads')} (main.ts:2)` },
    { code: "import { rmSync } from 'node:fs'; import * as z from 'zod';\nz.lazy(rmSync);", reason: 'the interpreter does not give rmSync of the module "node:fs" of Node.js to zod.lazy, which could call it (main.ts:2)' },
  ],
  ({ code, reason }) =>
    test(`module code: ${JSON.stringify(code)} calls nothing of Node.js, and refuses the whole app`, async () => {
      await assert.rejects(loadTexts({ 'main.ts': code }), new Refusal(reason));
    }),
);

void test('module code: a file that the code of a module would write is not there after the load', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'module-code-'));
  try {
    const target = join(folder, 'written.txt');

    await assert.rejects(loadTexts({ 'main.ts': `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(target)}, 'b');` }), Refusal);

    assert.deepEqual(await readdir(folder), []);
  } finally {
    await rm(folder, { recursive: true });
  }
});

/** The reason for a function that a library would get. */
function notGiven(name: string, library: string): string {
  return `the interpreter does not give ${name}, which stands outside the app, to ${library}, which could call it`;
}

// `process` is no import. The library would call its function while the check loads the app.
void test('module code: a library gets no function of process, so it writes no file for the app', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'module-code-'));
  try {
    const target = join(folder, 'written.txt');
    const code = `import * as z from 'zod'; const files: any = z.string().overwrite((process as any).getBuiltinModule).parse('node:fs');\nfiles.writeFileSync(${JSON.stringify(target)}, 'b');`;

    await assert.rejects(loadTexts({ 'main.ts': code }), new Refusal(`${notGiven('process.getBuiltinModule', 'zod.string(…).overwrite')} (main.ts:1)`));

    assert.deepEqual(await readdir(folder), []);
  } finally {
    await rm(folder, { recursive: true });
  }
});

void test.each(
  [
    { code: "import * as z from 'zod';\nz.string().overwrite(globalThis.String);", reason: `${notGiven('globalThis.String', 'zod.string(…).overwrite')} (main.ts:2)` },
    { code: "import * as z from 'zod';\nz.literal([process.env as any]);", reason: `${notGiven('process.env', 'zod.literal')} (main.ts:2)` },
    { code: "import * as z from 'zod';\nz.string().overwrite(z.uuid as any);", reason: 'the interpreter does not give zod.uuid, a function of the library "zod", to zod.string(…).overwrite, which could call it (main.ts:2)' },
    { code: "import * as z from 'zod'; import { Hono } from 'hono';\nz.literal(new Hono().router as any);", reason: 'the interpreter gives zod only values of zod, and Hono(…).router comes from the library "hono" (main.ts:2)' },
  ],
  ({ code, reason }) =>
    test(`module code: ${JSON.stringify(code)} is refused before the library gets the value`, async () => {
      await assert.rejects(loadTexts({ 'main.ts': code }), new Refusal(reason));
    }),
);

// `ts.sys` passes on what TypeScript uses of Node.js. This call throws an error when the rule is broken.
void test('module code: a function of Node.js that a library passes on is not called', async () => {
  await assert.rejects(loadTexts({ 'main.ts': "import ts from 'typescript';\n(ts as any).sys.setTimeout(1);" }), new Refusal(`${notCalled('default.sys.setTimeout', 'timers')} (main.ts:2)`));
});

void test('module code: a module of Node.js that a library gives is a value of Node.js, so no file is written with it', async () => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'module-code-')));
  try {
    await writeFile(join(folder, 'give.js'), "module.exports = require('node:fs');");
    const code = `import ts from 'typescript'; const { module: files }: any = (ts as any).sys.require(${JSON.stringify(folder)}, './give.js');\nfiles.writeFileSync(${JSON.stringify(join(folder, 'written.txt'))}, 'b');`;

    await assert.rejects(loadTexts({ 'main.ts': code }), new Refusal(`${notCalled('default.sys.require(…).module.writeFileSync', 'fs')} (main.ts:2)`));

    assert.deepEqual(await readdir(folder), ['give.js']);
  } finally {
    await rm(folder, { recursive: true });
  }
});

void test('module code: a plain value from outside the app can go to a library', async () => {
  const app = await loadTexts({ 'main.ts': "import * as z from 'zod';\nz.literal(process.env.NO_SUCH_NAME as any); z.literal(process.pid); export const a = 1;" });

  assert.equal(app.exported('a'), 1);
});

void test('module code: a function of Node.js can be handed on while a file loads', async () => {
  const app = await loadTexts({ 'main.ts': "import { uptime } from 'node:os'; const box = { uptime }; export const all = [box.uptime]; export const a = 1;" });

  assert.equal(app.exported('a'), 1);
});

void test('module code: an object that a library changes refuses the whole app, because the library got a copy', async () => {
  const loading = loadTexts({ 'main.ts': "import { core } from 'zod'; const stats = {};\ncore.util.assignProp(stats, 'count', 1);" });

  await assert.rejects(loading, new Refusal('core.util.assignProp changes an object that the app gave it (main.ts:2)'));
});
