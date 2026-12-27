import type { LoadedApp } from '../../src/check/app-file.ts';
import type { FrontEnd } from '../../src/check/front-end.ts';
import type { AnyInvariant } from '../../src/check/route-prover.ts';
import { SymbolicRunner } from '../../src/check/symbolic-runner.ts';
import type { Smt } from '../../src/smt/smt.ts';
import { SnippetLoader } from '../census/snippet-loader.ts';

/** What one front end makes of an app. The invariants are functions that the prover calls, so they are of the front end too. */
export interface Reading {
  readonly frontEnd: FrontEnd;
  readonly invariants: Readonly<Record<string, AnyInvariant>>;
}

/** One of the two front ends of a comparison. */
export interface Side {
  /** @param file the path of the file of the app */
  read(smt: Smt, app: LoadedApp, file: string): Reading;
  /** The loader of the census. Its `rewritten` gives the handler that this front end follows. */
  loader(): SnippetLoader;
}

/** The front end that runs the rewritten code of the app on symbolic values. */
export const executor: Side = {
  read: (smt, { app, schema, invariants }) => ({ frontEnd: new SymbolicRunner(smt, app, schema), invariants }),
  loader: () => new SnippetLoader(),
};
