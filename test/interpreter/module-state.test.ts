import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { loadApp } from '../../src/interpreter/modules.ts';
import { startSmt } from '../../src/smt/smt.ts';
import { SymbolicInteger } from '../../src/symbolic/symbolic-integer.ts';
import { loadTexts, mainOf, statePathsOf } from './module-apps.ts';

const STATS = ['the object in "stats" of the module (store.ts:6)', 'an object of the module (store.ts:6)'];

void test.each(
  [
    { handler: 'readConstant', ending: 'returns 10', reads: [] },
    { handler: 'readLet', ending: 'returns 0', reads: ['the variable "requests" of the module (store.ts:2)'] },
    { handler: 'readOwn', ending: 'returns 7', reads: ['the variable "own" of the module (main.ts:3)'] },
    { handler: 'readList', ending: 'returns 2', reads: ['the object in "list" of the module (store.ts:3)'] },
    { handler: 'readMap', ending: 'returns 1', reads: ['the object in "seen" of the module (store.ts:4)'] },
    // An object stands with everything in it.
    { handler: 'readObject', ending: 'returns 0', reads: STATS },
    { handler: 'readAlias', ending: 'returns 2', reads: STATS },
    { handler: 'readAll', ending: String.raw`returns "{\"count\":0,\"days\":{\"monday\":2}}"`, reads: STATS },
    { handler: 'readDate', ending: 'returns 1798416000000', reads: ['the object in "start" of the module (store.ts:7)'] },
  ],
  ({ handler, ending, reads }) =>
    test(`module state: ${handler} is followed, and the path says what it read`, async () => {
      const smt = await startSmt();
      const app = await loadApp(mainOf('state'));

      const paths = statePathsOf(smt, app, handler);

      assert.deepEqual(paths, [{ ending, reads, writes: [] }]);
    }),
);

void test('module state: only the path that reads a variable says so', async () => {
  const smt = await startSmt();
  const app = await loadApp(mainOf('state'));

  const paths = statePathsOf(smt, app, 'readBehindCondition', [new SymbolicInteger(smt, smt.int('v'), undefined)]);

  assert.deepEqual(paths.map(({ ending, reads }) => ({ ending, reads })), [
    { ending: 'returns 0', reads: ['the variable "requests" of the module (store.ts:2)'] },
    { ending: 'returns 5', reads: [] },
  ]);
});

void test.each(
  [
    { handler: 'writeOwn', what: 'the variable "own" of the module (main.ts:3)', at: 'main.ts:18' },
    { handler: 'writeLet', what: 'the variable "requests" of the module (store.ts:2)', at: 'store.ts:10' },
    { handler: 'writeClosure', what: 'the variable "turns" of the module (store.ts:19)', at: 'store.ts:21' },
    { handler: 'writeList', what: 'the object in "list" of the module (store.ts:3)', at: 'store.ts:15' },
    { handler: 'writeMap', what: 'the object in "seen" of the module (store.ts:4)', at: 'main.ts:23' },
    { handler: 'writeSet', what: 'the object in "known" of the module (store.ts:5)', at: 'main.ts:24' },
    { handler: 'writeProperty', what: 'the object in "stats" of the module (store.ts:6)', at: 'main.ts:26' },
    { handler: 'writeNested', what: 'an object of the module (store.ts:6)', at: 'main.ts:30' },
    { handler: 'writeInCallback', what: 'the object in "list" of the module (store.ts:3)', at: 'main.ts:33' },
    { handler: 'writeDate', what: 'the object in "start" of the module (store.ts:7)', at: 'main.ts:35' },
    // The app cannot catch the refusal.
    { handler: 'writeCaught', what: 'the object in "list" of the module (store.ts:3)', at: 'main.ts:38' },
  ],
  ({ handler, what, at }) =>
    test(`module state: ${handler} is refused, and the path says what it changes`, async () => {
      const smt = await startSmt();
      const app = await loadApp(mainOf('state'));

      const paths = statePathsOf(smt, app, handler);

      assert.deepEqual(paths.map(({ ending, writes }) => ({ ending, writes })), [{ ending: `refuses: a request changes ${what}, and a later request finds the change (${at})`, writes: [what] }]);
    }),
);

void test('module state: a write on one path leaves the other path alone', async () => {
  const smt = await startSmt();
  const app = await loadApp(mainOf('state'));

  const paths = statePathsOf(smt, app, 'writeOnOnePath', [new SymbolicInteger(smt, smt.int('v'), undefined)]);

  assert.deepEqual(paths.map(({ ending, writes }) => [ending, writes.length]), [
    ['refuses: a request changes the object in "stats" of the module (store.ts:6), and a later request finds the change (main.ts:45)', 1],
    ['returns 5', 0],
  ]);
});

// The body of a handler, behind `let count = 0; const list = [3, 1]; const inner = { list }; const step = [1, 2].values(); function f() {}`.
void test.each(
  [
    { body: 'count++;', what: 'the variable "count"' },
    { body: '[count] = [1];', what: 'the variable "count"' },
    { body: '({ a: inner.a } = { a: 1 });', what: 'the object in "inner"' },
    { body: 'for (count of [1]) {}', what: 'the variable "count"' },
    { body: 'count ||= 1;', what: 'the variable "count"' },
    { body: 'delete inner.list;', what: 'the object in "inner"' },
    { body: 'list.sort((a, b) => a - b);', what: 'the object in "list"' },
    { body: 'Object.assign(inner, { a: 1 });', what: 'the object in "inner"' },
    { body: '(true ? list : [])[0] = 1;', what: 'the object in "list"' },
    { body: 'const [first] = Object.values(inner); first.push(1);', what: 'the object in "list"' },
    { body: '({ ...inner }).list.push(1);', what: 'the object in "list"' },
    { body: '[[list]].flat().at(0).push(1);', what: 'the object in "list"' },
    { body: 'for (const each of step) {}', what: 'the object in "step"' },
    { body: 'f = () => 1;', what: 'the variable "f"' },
    { body: 'const run = async () => { list.push(1); }; await run();', what: 'the object in "list"' },
  ],
  ({ body, what }) =>
    test(`module state: ${body} changes ${what}`, async () => {
      const smt = await startSmt();
      const app = await loadTexts({ 'main.ts': `let count = 0; const list = [3, 1]; const inner: any = { list }; const step = [1, 2].values(); function f() {}\nexport const handler = async () => { ${body} };` });

      const [path] = statePathsOf(smt, app, 'handler');

      assert.equal(path?.ending, `refuses: a request changes ${what} of the module (main.ts:1), and a later request finds the change (main.ts:2)`);
      assert.deepEqual(path?.writes, [`${what} of the module (main.ts:1)`]);
    }),
);

// `JSON.parse` and `Object.entries` make objects inside their results.
void test.each(["JSON.parse('{\"list\":[1]}').list", 'Object.entries({ a: 1 })[0]!'], (made) =>
  test(`module state: an object inside the result of ${made} belongs to the module`, async () => {
    const smt = await startSmt();
    const app = await loadTexts({ 'main.ts': `const made: any = ${made};\nmade.push(2);\nexport const read = async () => made.length;\nexport const write = async () => made.push(3);` });

    const [read] = statePathsOf(smt, app, 'read');
    const [write] = statePathsOf(smt, app, 'write');

    assert.match(read?.ending ?? '', /^returns [23]$/);
    assert.deepEqual(write?.writes, read?.reads);
    assert.equal(write?.writes.length, 1);
  }),
);

// A step of a map, of a set or of `list.entries()` makes a new pair each time.
void test.each(
  [
    'const [pair] = new Map([["a", 0]]).entries() as any;',
    'const [pair] = [...new Map([["a", 0]])] as any;',
    'let found: any; for (const each of new Map([["a", 0]])) found = each; const pair = found;',
    'const [pair] = ["a"].entries() as any;',
    'const [pair] = new Set(["a"]).entries() as any;',
  ],
  (made) =>
    test(`module state: the pair of ${made} belongs to the module, with what stands in it`, async () => {
      const smt = await startSmt();
      const app = await loadTexts({ 'main.ts': `${made}\nconst [deep] = new Map([["a", { n: 0 }]]).entries() as any; const box = deep[1];\nexport const read = async () => pair[1];\nexport const write = async () => { pair[1] = 5; };\nexport const readDeep = async () => deep[0];\nexport const writeBox = async () => { box.n = 5; };` });

      const [read, write, readDeep, writeBox] = ['read', 'write', 'readDeep', 'writeBox'].map((name) => statePathsOf(smt, app, name)[0]);

      assert.equal(write?.writes.length, 1);
      assert.deepEqual(read?.reads, write?.writes);
      assert.equal(writeBox?.writes.length, 1);
      assert.ok(readDeep?.reads.includes(writeBox?.writes[0] ?? ''), String(readDeep?.reads));
    }),
);

// JavaScript made this error for the interpreter, and nothing told the state of the modules of it.
void test('module state: an object that is older than the request is state of the module, also when nobody registered it', async () => {
  const smt = await startSmt();
  const app = await loadTexts({ 'main.ts': 'let caught: any; try { (undefined as any).a; } catch (error) { caught = error; }\nconst kept = caught;\nexport const read = async () => (kept ? 1 : 2);' });

  const [path] = statePathsOf(smt, app, 'read');

  assert.deepEqual(path, { ending: 'returns 1', reads: ['an object of the module'], writes: [] });
});

void test('module state: a write that the interpreter has no meaning for counts as a write', async () => {
  const smt = await startSmt();
  const app = await loadTexts({ 'main.ts': "const failure = new Error('no'); const list = [1];\nexport const mark = async () => { failure.message = 'yes'; };\nexport const hole = async () => { delete list[0]; };" });

  const paths = ['mark', 'hole'].flatMap((name) => statePathsOf(smt, app, name));

  assert.deepEqual(paths.map(({ writes }) => writes), [['the object in "failure" of the module (main.ts:1)'], ['the object in "list" of the module (main.ts:1)']]);
});

void test('module state: a call that changes a set counts as a write, also with a value that the interpreter does not put into a set', async () => {
  const smt = await startSmt();
  const app = await loadTexts({ 'main.ts': 'const seen = new Set<unknown>();\nexport const add = async (value: unknown) => { seen.add(value); };' });

  const [path] = statePathsOf(smt, app, 'add', [new SymbolicInteger(smt, smt.int('v'), undefined)]);

  assert.deepEqual(path?.writes, ['the object in "seen" of the module (main.ts:1)']);
});

void test('module state: what a request makes itself is its own, also with values of the module in it', async () => {
  const smt = await startSmt();
  const app = await loadTexts({ 'main.ts': 'const list = [3, 1];\nexport const handler = async () => { const own = [...list]; own.push(2); const box = { list }; box.list = own; return box.list.join(); };' });

  const [path] = statePathsOf(smt, app, 'handler');

  assert.equal(path?.ending, 'returns "3,1,2"');
});
