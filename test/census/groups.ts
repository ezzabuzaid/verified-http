import { takeCensus } from './census.ts';
import type { Census } from './census.ts';
import type { CensusSide } from './census-side.ts';
import type { Snippet } from './snippet.ts';
import { calls } from './snippets/calls.ts';
import { operators } from './snippets/operators.ts';
import { outsideState } from './snippets/outside-state.ts';
import { propertyReads } from './snippets/property-reads.ts';
import { rewriterBugs } from './snippets/rewriter-bugs.ts';
import { statements } from './snippets/statements.ts';
import { timeAndEnvironment } from './snippets/time-and-environment.ts';

/** Snippets that are judged and counted together. */
export class Group {
  readonly name: string;
  /** The file that has the outcomes of the group, in the folder expected/ of each side. */
  readonly file: string;
  readonly snippets: readonly Snippet[];
  readonly #censuses = new Map<CensusSide, Promise<Census>>();

  constructor(name: string, file: string, snippets: readonly Snippet[]) {
    this.name = name;
    this.file = file;
    this.snippets = snippets;
  }

  /** The first call for a side measures. A later call gets the same census, because a measurement of all groups takes about a minute. */
  census(side: CensusSide): Promise<Census> {
    const census = this.#censuses.get(side) ?? this.#measure(side);
    this.#censuses.set(side, census);
    return census;
  }

  async #measure(side: CensusSide): Promise<Census> {
    using loader = side.loader();
    return await takeCensus(this.snippets, loader);
  }
}

export const groups: readonly Group[] = [
  new Group('statements', 'statements.txt', statements),
  new Group('operators', 'operators.txt', operators),
  new Group('calls', 'calls.txt', calls),
  new Group('property reads', 'property-reads.txt', propertyReads),
  new Group('state outside the handler', 'outside-state.txt', outsideState),
  new Group('time, randomness and environment', 'time-and-environment.txt', timeAndEnvironment),
  new Group('bugs of the rewriter', 'rewriter-bugs.txt', rewriterBugs),
];
