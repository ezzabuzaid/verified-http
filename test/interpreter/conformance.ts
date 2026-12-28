import { fork } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Verdict } from '../../src/check/verdict.ts';
import { runAll } from '../compare/tasks.ts';

type VerdictLabel = Verdict['label'];

/** What the interpreter says about an app. A place is a route and an invariant, such as `POST /tasks / done within total`. */
export type InterpreterLabels =
  | { readonly kind: 'unknown app'; readonly reason: string }
  | { readonly kind: 'proved app'; readonly labels: readonly (readonly [place: string, label: VerdictLabel])[] };

const root = join(import.meta.dirname, '../..');

/** The apps that the executor gives verdicts for, sorted by what they need of the interpreter. */
const GROUPS = {
  /** The routes are simple, and the interpreter follows the code of the module. */
  A: [
    'examples/shop', 'examples/orders', 'examples/sessions', 'examples/tasks', 'examples/ledger', 'clamps', 'cubes', 'field-names', 'filter-arguments', 'filter-effects', 'full-log', 'impossible-paths', 'invariant-calls', 'invariant-effect',
    'invariants-that-catch', 'invariants-that-throw', 'lists', 'needed-invariant', 'one-condition', 'property-names', 'quoted-texts', 'real-reads', 'recursion', 'right-side', 'rows-read-twice', 'store-refused-rows', 'unreadable-invariants',
  ],
  /** The same, but a function has something that the reader refuses. */
  B: ['guarded-calls', 'hidden-bugs', 'own-date', 'row-loops', 'store-answers'],
  /** The routes are simple, but the code of the module has something that is refused. */
  C: ['caught-errors', 'filter-writes', 'full-queue', 'hidden-action', 'invariant-writes', 'kept-job', 'late-work', 'module-in-order', 'module-promise', 'promises', 'rows-are-an-iterator', 'unhandled', 'worker'],
  /** The app uses more of Hono than routes with one handler. */
  D: ['all-methods', 'direct-reads', 'endings', 'get-routes', 'middleware', 'store-error-handler', 'store-soft-errors', 'sub-apps', 'throwing-error-handler'],
} as const satisfies Readonly<Record<string, readonly string[]>>;

export interface ConformanceApp {
  readonly group: string;
  /** Such as `shop.ts`. */
  readonly name: string;
  readonly file: string;
}

export const conformanceApps: readonly ConformanceApp[] = Object.entries(GROUPS).flatMap(([group, names]) =>
  names.map((name) => ({ group, name: `${basename(name)}.ts`, file: join(root, name.startsWith('examples/') ? '' : 'test/apps', `${name}.ts`) })),
);

/** Both labels of one route and one invariant. */
export interface Line {
  readonly place: string;
  readonly interpreter: VerdictLabel;
  readonly executor: VerdictLabel;
}

/** How the interpreter's label stands to the one of the executor. */
export function sortOf({ interpreter, executor }: Line): 'the same' | 'stricter' | 'follows more' | 'contradicting' {
  if (interpreter === executor) return 'the same';
  if (interpreter === 'UNKNOWN') return 'stricter';
  return executor === 'UNKNOWN' ? 'follows more' : 'contradicting';
}

/**
 * The contradictions that are faults of the executor: it says PROVED, and real requests break the invariant. conformance.test.ts sends them.
 * A contradiction that is not here fails the tests, and the accept script does not write it.
 */
export const executorFaults: ReadonlyMap<string, readonly string[]> = new Map([
  // `||=` takes an unknown 0 for true (#11514, a todo of test/hidden-bugs.test.ts).
  ['hidden-bugs.ts', ['POST /behind-or-assign / the done part never passes the total']],
]);

/** The contradictions of an app that nobody explained. */
export function unexplained({ name }: ConformanceApp, lines: readonly Line[]): readonly Line[] {
  return lines.filter((line) => sortOf(line) === 'contradicting' && !(line.interpreter === 'VIOLATED' && executorFaults.get(name)?.includes(line.place)));
}

const HEADER ='# The label of each route and each invariant: the interpreter, and then the executor. `node test/interpreter/accept-apps.ts` writes this file.';
const WHOLE_APP = '# The interpreter does not follow the app as a whole: ';

/** What both front ends say about one app. */
export class Conformance {
  readonly lines: readonly Line[];
  /** Why the interpreter follows no route of the app. */
  readonly reason: string | undefined;

  constructor(lines: readonly Line[], reason: string | undefined) {
    this.lines = lines;
    this.reason = reason;
  }

  toText(): string {
    const heads = this.reason === undefined ? [HEADER] : [HEADER, `${WHOLE_APP}${this.reason}`];
    return `${[...heads, ...this.lines.map(({ place, interpreter, executor }) => `${interpreter.padEnd(8)} | ${executor.padEnd(8)} | ${place}`)].join('\n')}\n`;
  }
}

async function interpreterLabels(file: string): Promise<InterpreterLabels> {
  const child = fork(join(import.meta.dirname, 'conformance-part.ts'), [file], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const exited = once(child, 'exit').then(([code, signal]): never => {
    throw new Error(`the interpreter ended with ${signal ?? `the code ${code}`} on ${file}`);
  });
  const [labels]: InterpreterLabels[] = await Promise.race([once(child, 'message'), exited]);
  // The loser of the race fails when the process ends, and that is no error then.
  exited.catch(() => {});
  if (!labels) throw new TypeError(`the interpreter sent nothing for ${file}`);
  return labels;
}

function isVerdictLabel(label: string): label is VerdictLabel {
  return label === 'PROVED' || label === 'VIOLATED' || label === 'UNKNOWN';
}

async function executorLabels({ name, file }: ConformanceApp): Promise<readonly (readonly [string, VerdictLabel])[]> {
  const [part] = await runAll([['executor', 'app', file]]);
  if (part?.kind !== 'app') throw new TypeError(`the executor gives no verdict for ${name}`);
  return part.labels.map(([place, label]) => [place.slice(name.length + 1), isVerdictLabel(label) ? label : failLabel(label)]);
}

function failLabel(label: string): never {
  throw new TypeError(`"${label}" is no label of a verdict`);
}

/** Proves an app with both front ends. It fails when the interpreter knows other routes than Hono does, because a route that nobody lists has no verdict. */
export async function measure(app: ConformanceApp): Promise<Conformance> {
  const [interpreted, executed] = await Promise.all([interpreterLabels(app.file), executorLabels(app)]);
  if (interpreted.kind === 'unknown app') {
    return new Conformance(executed.map(([place, executor]) => ({ place, interpreter: 'UNKNOWN', executor })), interpreted.reason);
  }
  const own = new Map(interpreted.labels);
  const places = executed.map(([place]) => place);
  if (own.size !== places.length || !places.every((place) => own.has(place))) throw new Error(`the interpreter lists other routes of ${app.name} than Hono does: ${[...own.keys()].join('; ')} and ${places.join('; ')}`);
  return new Conformance(executed.map(([place, executor]) => ({ place, interpreter: own.get(place) ?? failLabel('none'), executor })), undefined);
}

export function expectationPath({ name }: ConformanceApp): string {
  return join(import.meta.dirname, 'expected-apps', `${basename(name, '.ts')}.txt`);
}

/** The lines of the expectation file of an app. */
export async function expectedLines(app: ConformanceApp): Promise<readonly Line[]> {
  const text = await readFile(expectationPath(app), 'utf8');
  return text.split('\n').filter((line) => line !== '' && !line.startsWith('#')).map((line) => {
    const [, interpreter = '', executor = '', place = ''] = /^(\w+) *\| (\w+) *\| (.+)$/.exec(line) ?? [];
    if (!isVerdictLabel(interpreter) || !isVerdictLabel(executor)) throw new TypeError(`${app.name} has an expected line without two labels: ${line}`);
    return { place, interpreter, executor };
  });
}
