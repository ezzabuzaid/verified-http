import assert from 'node:assert/strict';
import { GaveUp } from '../../src/check/ending.ts';
import type { Ending } from '../../src/check/ending.ts';
import { Decisions, Execution, executions } from '../../src/check/execution.ts';
import type { FrontEnd } from '../../src/check/front-end.ts';
import { Refusal } from '../../src/check/refusal.ts';
import { RouteProver } from '../../src/check/route-prover.ts';
import type { AnyInvariant } from '../../src/check/route-prover.ts';
import { SymbolicRequest } from '../../src/check/symbolic-request.ts';
import { SymbolicRun } from '../../src/check/symbolic-run.ts';
import { Unknown } from '../../src/check/verdict.ts';
import { database, integer, reference, table } from '../../src/index.ts';
import { Thrown } from '../../src/interpreter/completion.ts';
import { callFunction, isAppFunction } from '../../src/interpreter/functions.ts';
import { readHandler } from '../../src/interpreter/reader.ts';
import { evaluateInvariant } from '../../src/interpreter/rows.ts';
import type { FunctionTree } from '../../src/interpreter/tree.ts';
import type { Smt } from '../../src/smt/smt.ts';
import { startSmt } from '../../src/smt/smt.ts';
import { SymbolicDatabase } from '../../src/store/symbolic/symbolic-database.ts';
import { show } from './paths.ts';

/** The tables of test/apps/row-loops.ts and its neighbours, and one table with a link. */
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
  notes: table({ size: integer({ min: 0, max: 1_000 }) }),
  parts: table({ taskId: reference('tasks'), size: integer({ min: 0, max: 10 }) }),
});

/** The invariant of those apps, as an app writes it. */
export const DONE_WITHIN_TOTAL = '(db) => db.tasks.every((task) => task.done <= task.total)';

/** What stands at the top of those apps. */
export const MODULE = 'const every = (task) => task.done >= 0; const wrong = { total: 0, done: 1 };';

function read(body: string): FunctionTree {
  return readHandler(`export default async function handler(tasks: any, notes: any, c: any) { ${MODULE}\n${body}\n}`, 'orders.ts');
}

/** One path through a handler, and the tables at its end. */
export interface StorePath {
  readonly run: SymbolicRun;
  /** What the handler gave, as text. */
  readonly ending: string;
}

function endingOf(execution: Execution, work: () => unknown): { readonly text: string; readonly ending: Ending } {
  const { text, status } = executions.run(execution, () => {
    try {
      const result = work();
      // A number of an HTTP answer stands for `c.json({}, 500)`.
      return { text: `returns ${show(result)}`, status: typeof result === 'number' && result >= 200 && result < 600 ? result : 200 };
    } catch (error) {
      if (error instanceof Thrown) {
        execution.failed(error.value);
        return { text: `throws ${show(error.value)}`, status: 500 };
      }
      if (!(error instanceof Refusal)) throw error;
      execution.failed(error);
      return { text: `refuses: ${error.message}`, status: 500 };
    } finally {
      execution.close();
    }
  });
  return { text, ending: execution.judge(new Response(null, { status })) };
}

/** Follows a handler path by path, and stops where `SymbolicRunner` does: at a path that the checker gave up on, and after 256 paths. */
function* eachPath(smt: Smt, body: string): Generator<StorePath> {
  const handler = read(body);
  for (let decisions: Decisions | undefined = new Decisions(), count = 1; decisions; count += 1) {
    const execution: Execution = new Execution(smt, decisions, smt.int('now'));
    const store = new SymbolicDatabase(schema, smt, execution);
    const env = store.tables();
    const { text, ending: judged } = endingOf(execution, () => callFunction(handler, [env['tasks'], env['notes'], { env }]));
    const ending = judged instanceof GaveUp || count < 256 ? judged : new GaveUp('the handler has more than 256 paths');
    decisions = ending instanceof GaveUp ? undefined : execution.nextDecisions();
    yield { run: new SymbolicRun(smt, execution, store, new SymbolicRequest(smt), ending), ending: text };
  }
}

/** Interprets a handler that gets the tables `tasks` and `notes` and a context `c`, once for each path, against the tables of any database. */
export function storePathsOf(smt: Smt, body: string): StorePath[] {
  return [...eachPath(smt, body)];
}

/** An invariant whose source is an arrow function, as the prover calls it. */
function invariantOf(source: string): AnyInvariant {
  const invariant = callFunction(readHandler(`export default async function handler() {\nreturn ${source};\n}`, 'invariants.ts'), []);
  assert.ok(isAppFunction(invariant));
  return (db) => evaluateInvariant(invariant, db) as boolean;
}

/** What the prover says of a handler that the interpreter ran: PROVED, VIOLATED, or UNKNOWN with the reason. */
export async function verdictOf(body: string, invariant = DONE_WITHIN_TOTAL): Promise<string> {
  const smt = await startSmt();
  const frontEnd: FrontEnd = {
    async *paths() {
      for (const { run } of eachPath(smt, body)) yield run;
    },
  };
  const report = await new RouteProver(smt, frontEnd, schema, { invariant: invariantOf(invariant) }).prove({ method: 'POST', path: '/' });
  const verdict = report.verdicts.get('invariant');
  return verdict instanceof Unknown ? `UNKNOWN: ${verdict.reason}` : String(verdict?.label);
}

/** The reason of the first path that is refused. */
export function refusalIn(paths: readonly StorePath[]): string | undefined {
  return paths.find(({ ending }) => ending.startsWith('refuses: '))?.ending.slice('refuses: '.length);
}
