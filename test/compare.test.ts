import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { GaveUp } from '../src/check/ending.ts';
import type { FrontEnd, Route } from '../src/check/front-end.ts';
import { Refusal } from '../src/check/refusal.ts';
import { SymbolicRun } from '../src/check/symbolic-run.ts';
import type { Smt } from '../src/smt/smt.ts';
import { groups } from './census/groups.ts';
import { integer } from './census/kinds.ts';
import type { Kind } from './census/kinds.ts';
import { snippets } from './census/snippet.ts';
import type { Snippet } from './census/snippet.ts';
import { SnippetLoader } from './census/snippet-loader.ts';
import type { Handler } from './census/snippet-loader.ts';
import { Differences } from './compare/differences.ts';
import { labelApp, labelGroup } from './compare/labels.ts';
import { executor } from './compare/side.ts';
import type { Side } from './compare/side.ts';

const file = join(import.meta.dirname, 'apps/unreadable-invariants.ts');

/** A front end that is wrong on purpose: it gives up on POST /tasks, and it finds no path through POST /bug, so the prover has nothing against that route. */
class WrongFrontEnd implements FrontEnd {
  readonly #smt: Smt;
  readonly #real: FrontEnd;

  constructor(smt: Smt, real: FrontEnd) {
    this.#smt = smt;
    this.#real = real;
  }

  async *paths(route: Route): AsyncGenerator<SymbolicRun> {
    if (route.path === '/bug') return;
    for await (const { execution, database, request } of this.#real.paths(route)) {
      yield new SymbolicRun(this.#smt, execution, database, request, new GaveUp('the test says so'));
      return;
    }
  }
}

/** It refuses `return v;`, and it takes every other body for `return v;`. */
class WrongLoader extends SnippetLoader {
  override async rewritten(snippet: Snippet, kind: Kind): Promise<Handler> {
    if (snippet.body === 'return v;') throw new Refusal('the test says so');
    return super.rewritten({ ...snippet, body: 'return v;' }, kind);
  }
}

const wrong: Side = {
  read: (smt, app, path) => {
    const { frontEnd, invariants } = executor.read(smt, app, path);
    return { frontEnd: new WrongFrontEnd(smt, frontEnd), invariants };
  },
  loader: () => new WrongLoader(),
};

void test('compare: the executor against itself has no difference', async () => {
  const small = groups.find((group) => group.name === 'bugs of the rewriter');
  assert.ok(small);

  const first = [await labelApp(executor, file), await labelGroup(executor, small)];
  const second = [await labelApp(executor, file), await labelGroup(executor, small)];
  const differences = new Differences(first, second);

  assert.deepEqual(differences.describe().split('\n'), [
    'the second is stricter: 0',
    'the second is looser: 0',
    'the two contradict: 0',
    'the second follows more: 0',
    'compared: apps 1, routes 2, verdicts of a route and an invariant 8, pairs of the census 11',
  ]);
  assert.equal(differences.exitCode, 0);
});

void test('compare: each difference is one line, the lines are in four groups, and the exit code is 1', async () => {
  const group = { name: 'two results', snippets: snippets([integer], ['return v;', 'return w;']) };

  const first = [await labelApp(executor, file), await labelGroup(executor, group)];
  const second = [await labelApp(wrong, file), await labelGroup(wrong, group)];
  const differences = new Differences(first, second);

  assert.deepEqual(differences.describe().split('\n'), [
    'the second is stricter:',
    '  unreadable-invariants.ts POST /tasks / plain: the first gives PROVED, the second gives UNKNOWN',
    '  census, two results, integer: return v;: the first gives FOLLOWED, the second gives REFUSED',
    'the second is looser:',
    '  census, two results, integer: return w;: the first gives FOLLOWED, the second gives SILENT',
    'the two contradict:',
    '  unreadable-invariants.ts POST /bug / plain: the first gives VIOLATED, the second gives PROVED',
    'the second follows more:',
    '  unreadable-invariants.ts POST /bug / with Math.abs: the first gives UNKNOWN, the second gives PROVED',
    '  unreadable-invariants.ts POST /bug / with a catch: the first gives UNKNOWN, the second gives PROVED',
    '  unreadable-invariants.ts POST /bug / with the length of a text: the first gives UNKNOWN, the second gives PROVED',
    'the second is stricter: 2',
    'the second is looser: 1',
    'the two contradict: 1',
    'the second follows more: 3',
    'compared: apps 1, routes 2, verdicts of a route and an invariant 8, pairs of the census 2',
  ]);
  assert.equal(differences.exitCode, 1);
});

const sorts = ['stricter', 'looser', 'contradicting', 'followingMore'] as const;

void test.each(
  [
    { first: 'FOLLOWED', second: 'REFUSED', sort: 'stricter' },
    { first: 'SILENT', second: 'REFUSED', sort: 'stricter' },
    // The first let a wrong result pass, and the second gives the right one.
    { first: 'SILENT', second: 'FOLLOWED', sort: 'stricter' },
    { first: 'REFUSED', second: 'SILENT', sort: 'looser' },
    { first: 'REFUSED', second: 'NOT LOADED', sort: 'looser' },
    { first: 'SILENT', second: 'NOT LOADED', sort: 'looser' },
    { first: 'FOLLOWED', second: 'NOT DECIDED', sort: 'looser' },
    { first: 'PROVED', second: 'VIOLATED', sort: 'contradicting' },
    { first: 'REFUSED', second: 'FOLLOWED', sort: 'followingMore' },
    { first: 'UNKNOWN', second: 'VIOLATED', sort: 'followingMore' },
  ] as const,
  ({ first, second, sort }) =>
    test(`compare: ${first} against ${second} is one difference, in the group "${sort}"`, () => {
      const differences = new Differences([{ kind: 'group', name: 'one', labels: [['place', first]] }], [{ kind: 'group', name: 'one', labels: [['place', second]] }]);

      assert.deepEqual(sorts.filter((each) => differences[each].length === 1), [sort]);
    }),
);

void test('compare: an app that fails as a whole on one side only is a difference for each of its verdicts', async () => {
  const failed = await labelApp(executor, join(import.meta.dirname, 'apps/bare-hono.ts'));

  const differences = new Differences([failed], [{ kind: 'app', name: 'bare-hono.ts', routes: 1, labels: [['bare-hono.ts POST /notes / small', 'PROVED']] }]);

  assert.match(differences.describe(), /^ {2}bare-hono\.ts POST \/notes \/ small: the first gives NO VERDICT, the second gives PROVED\nthe second is stricter: 0\nthe second is looser: 1$/m);
  assert.equal(differences.exitCode, 1);
});

void test('compare: an app that fails as a whole on both sides is no difference, and the program names it', async () => {
  const failed = await labelApp(executor, join(import.meta.dirname, 'apps/bare-hono.ts'));

  const differences = new Differences([failed], [failed]);

  assert.match(differences.describe(), /^both give no verdict for the whole app: bare-hono\.ts$/m);
  assert.equal(differences.exitCode, 0);
});
