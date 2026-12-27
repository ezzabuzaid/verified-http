import { Decisions, Execution, executions } from '../../src/check/execution.ts';
import { Refusal } from '../../src/check/refusal.ts';
import { Thrown } from '../../src/interpreter/completion.ts';
import { callFunction } from '../../src/interpreter/functions.ts';
import { readHandler } from '../../src/interpreter/reader.ts';
import type { Smt } from '../../src/smt/smt.ts';
import { asSymbolic } from '../../src/symbolic/symbolic.ts';

/** One path through a body, as text: its conditions, what a proof must show about it, and how it ends. */
export interface Path {
  readonly conditions: readonly string[];
  readonly obligations: readonly string[];
  readonly ending: string;
}

/** A plain value as JavaScript writes it, and an unknown one as its class and its term. */
export function show(value: unknown): string {
  const symbolic = asSymbolic(value);
  if (symbolic) return `${symbolic.constructor.name} ${String(symbolic.term)}`;
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

function endingOf(run: () => unknown): string {
  try {
    return `returns ${show(run())}`;
  } catch (error) {
    if (error instanceof Thrown) return `throws ${show(error.value)}`;
    if (error instanceof Refusal) return `refuses: ${error.message}`;
    throw error;
  }
}

/** Follows a call of a handler, once for each path. A refusal ends only its own path here, so a test sees the others too. */
export function followPaths(smt: Smt, call: () => unknown): { readonly path: Path; readonly execution: Execution }[] {
  const paths: { path: Path; execution: Execution }[] = [];
  for (let decisions: Decisions | undefined = new Decisions(); decisions; ) {
    const execution: Execution = new Execution(smt, decisions, smt.int('now'));
    const ending = executions.run(execution, () => endingOf(call));
    paths.push({ path: { conditions: execution.path.map(String), obligations: execution.obligations.map((each) => each.description), ending }, execution });
    decisions = execution.nextDecisions();
  }
  return paths;
}

/** Interprets the body of a handler that gets `v` and `w`, once for each path. */
export function pathsOf(smt: Smt, body: string, v: unknown, w?: unknown): Path[] {
  const handler = readHandler(`export default async function handler(v: any, w: any) {\n${body}\n}`, 'orders.ts');
  return followPaths(smt, () => callFunction(handler, [v, w])).map(({ path }) => path);
}
