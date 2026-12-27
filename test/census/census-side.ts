import { join } from 'node:path';
import { Expectations } from './expectations.ts';
import { InterpreterLoader } from './interpreter-loader.ts';
import { SnippetLoader } from './snippet-loader.ts';

/** One front end of the checker, as the census measures it. */
export interface CensusSide {
  /** The loader whose `rewritten` gives the handler that this front end follows. */
  loader(): SnippetLoader;
  readonly expectations: Expectations;
}

/** The front end that runs the rewritten code of the app on symbolic values. */
export const executorCensus: CensusSide = {
  loader: () => new SnippetLoader(),
  expectations: new Expectations(join(import.meta.dirname, 'expected')),
};

/** The front end that reads the code of the app and never runs it. */
export const interpreterCensus: CensusSide = {
  loader: () => new InterpreterLoader(),
  expectations: new Expectations(join(import.meta.dirname, 'expected-interpreter'), 'expected-interpreter', 'npm run census:accept:interpreter'),
};

const sides: ReadonlyMap<string, CensusSide> = new Map([
  ['executor', executorCensus],
  ['interpreter', interpreterCensus],
]);

/** The side with a name that a person typed. */
export function censusSide(name: string): CensusSide {
  const side = sides.get(name);
  if (!side) throw new TypeError(`the census has the sides ${[...sides.keys()].join(' and ')}, and no side "${name}"`);
  return side;
}
