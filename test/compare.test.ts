import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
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
import { compareApps } from './compare/compared-apps.ts';
import { Differences } from './compare/differences.ts';
import { labelApp, labelGroup } from './compare/labels.ts';
import type { ProvedLabels } from './compare/labels.ts';
import { measureApp } from './compare/measured-app.ts';
import { sendRealRequests } from './compare/real-requests.ts';
import { executor } from './compare/side.ts';
import type { Side } from './compare/side.ts';
import { conformanceApps, expectedLines } from './interpreter/conformance.ts';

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

void test('compare: a contradiction that a test names as a fault of the first has a heading of its own, and only when the first says PROVED', () => {
  const part = (labels: readonly (readonly [string, 'PROVED' | 'VIOLATED'])[]) => ({ kind: 'group', name: 'one', labels }) as const;

  const differences = new Differences([part([['named', 'PROVED'], ['turned', 'VIOLATED']])], [part([['named', 'VIOLATED'], ['turned', 'PROVED']])], new Set(['named', 'turned']));

  assert.deepEqual(differences.describe().split('\n').slice(0, 4), [
    'the two contradict:',
    '  turned: the first gives VIOLATED, the second gives PROVED',
    'a known fault of the first:',
    '  named: the first gives PROVED, the second gives VIOLATED',
  ]);
});

/** The interpreter gives no verdict that is wrong here, so the test changes one of its labels. */
function relabelled(labels: ProvedLabels, changed: string, label: 'PROVED' | 'VIOLATED'): ProvedLabels {
  return { ...labels, labels: labels.labels.map(([place, own]) => [place, place === changed ? label : own]) };
}

void test('compare: the interpreter on whole apps has the four groups, and real requests judge each verdict that no label of the executor can check', async () => {
  const twice = join(import.meta.dirname, 'apps/rows-read-twice.ts');
  const bare = join(import.meta.dirname, 'apps/bare-hono.ts');
  const { executor: first, interpreter } = await measureApp(twice);
  assert.ok(interpreter.kind === 'app');
  const second = relabelled(interpreter, 'rows-read-twice.ts POST /tasks / the done part never passes the total', 'VIOLATED');

  const { text, exitCode } = await compareApps([
    { file: twice, first, second },
    { file: bare, first: await labelApp(executor, bare), second: { kind: 'app', name: 'bare-hono.ts', routes: 1, labels: [['bare-hono.ts POST /tasks / a total is at most 500', 'PROVED']], requests: [] } },
  ]);

  const invariant = 'the done part never passes the total';
  assert.deepEqual(text.split('\n').filter((line) => !line.startsWith('  rows-read-twice.ts: ')), [
    'the second is stricter:',
    `  rows-read-twice.ts POST /right/where-again / ${invariant}: the first gives PROVED, the second gives UNKNOWN`,
    'the second is looser:',
    '  bare-hono.ts POST /tasks / a total is at most 500: the first gives NO VERDICT, the second gives PROVED',
    'the two contradict:',
    `  rows-read-twice.ts POST /tasks / ${invariant}: the first gives PROVED, the second gives VIOLATED`,
    'the second follows more:',
    `  rows-read-twice.ts POST /bug/some-before-a-loop / ${invariant}: the first gives UNKNOWN, the second gives VIOLATED`,
    'the second is stricter: 1',
    'the second is looser: 1',
    'the two contradict: 1',
    'the second follows more: 1',
    'compared: apps 1, routes 4, verdicts of a route and an invariant 4, pairs of the census 0',
    'what real requests do in each app where the second follows more or gives another verdict than the first:',
    `  not reached: rows-read-twice.ts POST /tasks / ${invariant}`,
    `  broken: rows-read-twice.ts POST /bug/some-before-a-loop / ${invariant}: POST /bug/some-before-a-loop {}`,
    'sent to:',
    'FALSE PROVED: 0',
  ]);
  assert.equal(exitCode, 1);
});

/** A front end that finds no path through any route, so the prover has nothing against one and says PROVED. */
const alwaysProves: Side = {
  read: (smt, app, path) => ({ ...executor.read(smt, app, path), frontEnd: { paths: async function* () {} } }),
  loader: executor.loader,
};

void test('compare: real requests find each wrong PROVED, also one that needs two requests or another clock, and a route that never ends stops only itself', async () => {
  const app = join(import.meta.dirname, 'compare/apps/broken-proof.ts');

  const { text, exitCode } = await compareApps([{ file: app, first: await labelApp(executor, app), second: await labelApp(alwaysProves, app) }]);

  const judged = text.split('\n').filter((line) => /^ {2}(FALSE PROVED|broken|not broken|not reached): /.test(line) || line.startsWith('FALSE'));
  assert.deepEqual(judged, [
    '  FALSE PROVED: broken-proof.ts POST /bug / done within total: POST /tasks {"total":0}, then POST /bug {"id":1,"amount":0}',
    '  not broken: broken-proof.ts POST /right / done within total',
    '  FALSE PROVED: broken-proof.ts POST /bug/early / done within total: POST /bug/early {}, with the clock at 1970-01-01T00:00:00.000Z',
    '  not broken: broken-proof.ts POST /spin / done within total: the route never ended, so it was stopped',
    'FALSE PROVED: 2',
  ]);
  assert.equal(exitCode, 1);
});

/** Labels of `POST /bug` of broken-proof.ts by hand, with the two requests that break the invariant there. */
function bugLabelled(label: 'PROVED' | 'VIOLATED' | 'UNKNOWN'): ProvedLabels {
  return {
    kind: 'app',
    name: 'broken-proof.ts',
    routes: 1,
    labels: [['broken-proof.ts POST /bug / done within total', label]],
    requests: [
      { method: 'POST', path: '/tasks', bodies: [{ total: 0 }] },
      { method: 'POST', path: '/bug', bodies: [{ id: 1, amount: 0 }] },
    ],
  };
}

void test.each(
  [
    { group: 'the two contradict', knownFaults: [] },
    { group: 'a known fault of the first', knownFaults: ['broken-proof.ts POST /bug / done within total'] },
  ],
  ({ group, knownFaults }) =>
    test(`compare: real requests judge an app where the only difference is in the group "${group}"`, async () => {
      const app = join(import.meta.dirname, 'compare/apps/broken-proof.ts');

      const { text } = await compareApps([{ file: app, first: bugLabelled('PROVED'), second: bugLabelled('VIOLATED') }], new Set(knownFaults));

      const lines = text.split('\n');
      assert.ok(lines.includes(`${group}: 1`));
      assert.ok(lines.includes('the second follows more: 0'));
      assert.deepEqual(
        lines.filter((line) => line.startsWith('  broken: ')),
        ['  broken: broken-proof.ts POST /bug / done within total: POST /tasks {"total":0}, then POST /bug {"id":1,"amount":0}'],
      );
    }),
);

void test('compare: an app where the second is only stricter gets no real request', async () => {
  const app = join(import.meta.dirname, 'compare/apps/broken-proof.ts');

  const { text } = await compareApps([{ file: app, first: bugLabelled('PROVED'), second: bugLabelled('UNKNOWN') }]);

  const lines = text.split('\n');
  assert.ok(lines.includes('the second is stricter: 1'));
  assert.equal(lines.includes('sent to:'), false);
});

void test('compare: the app that gets the real requests can write no file and call no server', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'verified-http-'));
  let calls = 0;
  const server = createServer((_request, response) => {
    calls += 1;
    response.end();
  }).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address !== null && typeof address === 'object');
    const written = join(folder, 'written.txt');

    const run = await sendRealRequests(join(import.meta.dirname, 'compare/apps/reaches-outside.ts'), [
      { method: 'POST', path: '/write', bodies: [{ path: written }] },
      { method: 'POST', path: '/call', bodies: [{ url: `http://127.0.0.1:${address.port}/` }] },
      { method: 'POST', path: '/inside', bodies: [{}] },
    ]);

    assert.deepEqual([...run.broken], [['POST /inside / done within total', 'POST /inside {}']]);
    assert.equal(existsSync(written), false);
    assert.equal(calls, 0);
  } finally {
    server.close();
    await rm(folder, { recursive: true });
  }
});

void test('compare: `npm run compare:apps` prints the differences that the expectation files of the conformance run hold', async () => {
  const names = ['clamps.ts', 'invariant-calls.ts', 'rows-read-twice.ts'];
  const expected = await Promise.all(
    names.map(async (name) => {
      const app = conformanceApps.find((each) => each.name === name);
      assert.ok(app);
      const lines = await expectedLines(app);
      const routes = new Set(lines.map(({ place }) => place.split(' / ')[0])).size;
      const side = (frontEnd: 'executor' | 'interpreter') => ({ kind: 'app', name, routes, labels: lines.map((line) => [`${name} ${line.place}`, line[frontEnd]] as const) }) as const;
      return { first: side('executor'), second: side('interpreter') };
    }),
  );
  const differences = new Differences(expected.map(({ first }) => first), expected.map(({ second }) => second));

  const { stdout, status } = spawnSync(process.execPath, [join(import.meta.dirname, 'compare/compare-apps.ts'), ...names], { encoding: 'utf8' });

  assert.equal(stdout.split('\nwhat real requests do')[0], differences.describe());
  assert.equal(status, 0);
});
