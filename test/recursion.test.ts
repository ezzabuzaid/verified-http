import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from '@zukhruf/parameterized-test';
import { Deadline } from '../src/host/deadline.ts';
import { startSmt } from '../src/smt/smt.ts';
import { Judge } from './census/judge.ts';
import { integer } from './census/kinds.ts';
import { bare } from './census/snippet.ts';
import { SnippetLoader } from './census/snippet-loader.ts';

const run = promisify(execFile);

// The check runs in its own process, because a recursion without a limit fills the memory of its process.
void test('a route whose functions never end on a symbolic value is UNKNOWN, and the report names the limit', async () => {
  const root = join(import.meta.dirname, '..');

  const { stdout } = await run(process.execPath, ['--max-old-space-size=512', 'src/cli/check.ts', 'test/apps/recursion.ts', '2'], { cwd: root, timeout: 120_000, killSignal: 'SIGKILL' });

  assert.match(stdout, /^POST \/counters +PROVED /m);
  assert.match(stdout, /^POST \/counters\/walk +UNKNOWN .*\n +unknown: the app called its functions more than 1,000 times in one run, as a deep or endless recursion does$/m);
  assert.match(stdout, /^POST \/counters\/ping-pong +UNKNOWN .*\n +unknown: the app called its functions more than 1,000 times in one run, as a deep or endless recursion does$/m);
});

// Each recursion ends after 1,100 calls. So when a form is not counted, its test fails and the process lives on.
void test.each(
  [
    { form: 'a function declaration', body: "function down(n: any): any { return n > 0 ? down(n - 1) : 'end'; } return down(1_100);" },
    { form: 'a function expression', body: "const down = function (n: any): any { return n > 0 ? down(n - 1) : 'end'; }; return down(1_100);" },
    { form: 'an arrow function with a block', body: "const down = (n: any): any => { return n > 0 ? down(n - 1) : 'end'; }; return down(1_100);" },
    { form: 'an arrow function with an expression', body: "const down = (n: any): any => (n > 0 ? down(n - 1) : 'end'); return down(1_100);" },
    { form: 'an arrow function that returns an object', body: 'const down = (n: any): any => ({ depth: n > 0 ? down(n - 1).depth : 0 }); return down(1_100);' },
    { form: 'a method of an object', body: "const walk = { down(n: any): any { return n > 0 ? walk.down(n - 1) : 'end'; } }; return walk.down(1_100);" },
    { form: 'a method of a class', body: "class Walk { down(n: any): any { return n > 0 ? this.down(n - 1) : 'end'; } } return new Walk().down(1_100);" },
    { form: 'a getter', body: "let n = 1_100; const walk = { get down(): any { n -= 1; return n > 0 ? walk.down : 'end'; } }; return walk.down;" },
    { form: 'a setter', body: "const walk = { set down(n: any) { if (n > 0) walk.down = n - 1; } }; walk.down = 1_100; return 'end';" },
    { form: 'a constructor', body: "class Walk { constructor(n: any) { if (n > 0) new Walk(n - 1); } } new Walk(1_100); return 'end';" },
    { form: 'a constructor of a subclass', body: "class Base {} class Walk extends Base { constructor(n: any) { super(); if (n > 0) new Walk(n - 1); } } new Walk(1_100); return 'end';" },
    { form: 'an async function', body: "const down = async (n: any): Promise<any> => { await null; return n > 0 ? down(n - 1) : 'end'; }; return down(1_100);" },
    { form: 'a generator', body: 'function* down(n: any): any { yield n; if (n > 0) yield* down(n - 1); } let last; for (const each of down(1_100)) last = each; return last;' },
    { form: 'an async generator', body: 'async function* down(n: any): any { yield n; if (n > 0) yield* down(n - 1); } let last; for await (const each of down(1_100)) last = each; return last;' },
    { form: 'two functions that call each other', body: "const ping = (n: any): any => (n > 0 ? pong(n - 1) : 'end'); const pong = (n: any): any => (n > 0 ? ping(n - 1) : 'end'); return ping(1_100);" },
    // These two end with an error. So no body runs, and only the count at the default value can refuse them.
    { form: 'the default value of a parameter', body: "const end = (): any => { throw new Error('end'); }; const down = (n: any, rest: any = n > 0 ? down(n - 1) : end()): any => rest; try { return down(1_100); } catch { return 'end'; }" },
    { form: 'a default value inside a pattern', body: "const end = (): any => { throw new Error('end'); }; const down = ({ n, rest = n > 0 ? down({ n: n - 1 }) : end() }: any): any => rest; try { return down({ n: 1_100 }); } catch { return 'end'; }" },
    { form: 'the first value of a class field', body: "let n = 1_100; class Walk { next: any = (n -= 1) > 0 ? new Walk() : 'end'; } new Walk(); return 'end';" },
  ],
  ({ form, body }) =>
    test(`a recursion of 1,100 calls through ${form} is refused, and the reason names the limit`, async () => {
      using loader = new SnippetLoader();
      const judge = new Judge(await startSmt(), loader, new Deadline(5_000));

      const outcome = await judge.judge({ ...bare, kinds: [integer], body }, integer);

      assert.equal(outcome.describe(), 'REFUSED: the app called its functions more than 1,000 times in one run, as a deep or endless recursion does');
    }),
);

void test.each(
  [
    { code: 'a recursion of 900 calls', body: "const down = (n: any): any => (n > 0 ? down(n - 1) : 'end'); return down(900);" },
    { code: 'a loop of 900 turns that calls a function in each turn', body: 'const next = (n: any): any => n + 1; let n = 0; while (n < 900) n = next(n); return n;' },
    { code: 'a function that has its own $', body: "const first = ($: any) => $[0]; const last = (all: any) => { const $ = all; return $.at(-1); }; return [first(['a', 'b']), last(['a', 'b'])];" },
    { code: 'an arrow function with a comment before its expression', body: "const end = () =>\n// the end\n'end'; return end();" },
    { code: 'the name of a function that is a default value', body: 'const name = (work: any = () => 1) => work.name; return name();' },
  ],
  ({ code, body }) =>
    test(`${code} is followed`, async () => {
      using loader = new SnippetLoader();
      const judge = new Judge(await startSmt(), loader, new Deadline(5_000));

      const outcome = await judge.judge({ ...bare, kinds: [integer], body }, integer);

      assert.equal(outcome.describe(), 'FOLLOWED');
    }),
);
