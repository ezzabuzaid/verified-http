import type { LoadedApp } from '../../src/check/app-file.ts';
import type { FrontEnd } from '../../src/check/front-end.ts';
import type { AnyInvariant } from '../../src/check/route-prover.ts';
import { SymbolicRunner } from '../../src/check/symbolic-runner.ts';
import type { Smt } from '../../src/smt/smt.ts';
import { executorCensus } from '../census/census-side.ts';
import type { CensusSide } from '../census/census-side.ts';

/** What one front end makes of an app. The invariants are functions that the prover calls, so they are of the front end too. */
export interface Reading {
  readonly frontEnd: FrontEnd;
  readonly invariants: Readonly<Record<string, AnyInvariant>>;
}

/** A front end that a comparison can run on the apps and on the census. The interpreter reads no app yet, so it is only a `CensusSide`. */
export interface Side extends Pick<CensusSide, 'loader'> {
  /** @param file the path of the file of the app */
  read(smt: Smt, app: LoadedApp, file: string): Reading;
}

/** The front end that runs the rewritten code of the app on symbolic values. */
export const executor: Side = {
  read: (smt, { app, schema, invariants }) => ({ frontEnd: new SymbolicRunner(smt, app, schema), invariants }),
  loader: executorCensus.loader,
};
