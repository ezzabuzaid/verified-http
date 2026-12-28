import { Refusal } from '../check/refusal.ts';
import { RouteProver } from '../check/route-prover.ts';
import type { RouteReport } from '../check/route-prover.ts';
import { startSmt } from '../smt/smt.ts';
import { readApp } from './interpreted-app.ts';
import type { InterpretedApp } from './interpreted-app.ts';
import { InterpretingRunner } from './interpreting-runner.ts';
import type { AppFiles } from './modules.ts';

/** The interpreter cannot follow the app as a whole, so each of its routes is UNKNOWN for this reason, also a route that nobody can name. */
export interface UnknownApp {
  readonly kind: 'unknown app';
  readonly reason: string;
}

/** What the prover says of each route and each invariant. */
export interface ProvedApp {
  readonly kind: 'proved app';
  readonly reports: readonly RouteReport[];
}

async function read(path: string, files: AppFiles | undefined): Promise<InterpretedApp | UnknownApp> {
  try {
    return await readApp(path, files);
  } catch (error) {
    if (error instanceof Refusal) return { kind: 'unknown app', reason: error.message };
    throw error;
  }
}

/**
 * Proves each route of an app, with the interpreter as the front end of the prover. It sends no real request, and it runs no code of the app.
 * @param path the path of the main file
 * @param files where the files are, when they are not on the disk
 */
export async function proveApp(path: string, files?: AppFiles): Promise<ProvedApp | UnknownApp> {
  const app = await read(path, files);
  if ('kind' in app) return app;
  const smt = await startSmt();
  const runner = new InterpretingRunner(smt, app);
  const prover = new RouteProver(smt, runner, app.schema, runner.invariants);
  const reports: RouteReport[] = [];
  for (const route of runner.routes) reports.push(await prover.prove(route));
  return { kind: 'proved app', reports };
}
