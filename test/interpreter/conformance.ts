import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { sortOf as sortOfLabels } from '../compare/differences.ts';
import type { VerdictLabel } from '../compare/labels.ts';
import { measureApp } from '../compare/measured-app.ts';

const root = join(import.meta.dirname, '../..');

/** The apps that the executor gives verdicts for, sorted by what they need of the interpreter. */
const GROUPS = {
  /** The routes are simple, and the interpreter follows the code of the module. */
  A: [
    'examples/shop', 'examples/orders', 'examples/sessions', 'examples/tasks', 'examples/ledger', 'examples/gaps', 'clamps', 'cubes', 'field-names', 'filter-arguments', 'filter-effects', 'full-log', 'impossible-paths', 'invariant-calls', 'invariant-effect',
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

/** The group of a line, as `npm run compare:apps` has it: the executor is the first, and the interpreter the second. */
export function sortOfLine({ name }: ConformanceApp, { place, interpreter, executor }: Line): ReturnType<typeof sortOfLabels> {
  return sortOfLabels(executor, interpreter, executorFaults.get(name)?.includes(place));
}

/**
 * The contradictions that are faults of the executor: it says PROVED, and real requests break the invariant. conformance.test.ts sends them.
 * A contradiction that is not here fails the tests, and the accept script does not write it.
 */
export const executorFaults: ReadonlyMap<string, readonly string[]> = new Map([
  // `||=` takes an unknown 0 for true (#11514, a todo of test/hidden-bugs.test.ts).
  ['hidden-bugs.ts', ['POST /behind-or-assign / the done part never passes the total']],
  // The rewriter leaves `switch` and `typeof` as they are, so they see the object that stands for an unknown value (#11514, todos of test/gaps.test.ts).
  // No `case` is equal to that object, so the write behind `case 'open'` is never run. Its `typeof` is not 'number', so the route always ends before the write.
  ['gaps.ts', ['POST /behind-switch / the done part never passes the total', 'POST /behind-typeof / the done part never passes the total']],
]);

/** The contradictions of an app that nobody explained. */
export function unexplained(app: ConformanceApp, lines: readonly Line[]): readonly Line[] {
  return lines.filter((line) => sortOfLine(app, line) === 'contradicting');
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

function isVerdictLabel(label: string): label is VerdictLabel {
  return label === 'PROVED' || label === 'VIOLATED' || label === 'UNKNOWN';
}

/** Proves an app with both front ends, as `npm run compare:apps` does. */
export async function measure({ name, file }: ConformanceApp): Promise<Conformance> {
  const { executor, interpreter, reason } = await measureApp(file);
  if (executor.kind !== 'app' || interpreter.kind !== 'app') throw new TypeError(`a front end gives no verdict for ${name}`);
  const own = new Map(interpreter.labels);
  const lines = executor.labels.map(([place, label]): Line => {
    const interpreted = own.get(place);
    if (!interpreted) throw new TypeError(`the interpreter gives no label for ${place}`);
    return { place: place.slice(name.length + 1), interpreter: interpreted, executor: label };
  });
  return new Conformance(lines, reason);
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
