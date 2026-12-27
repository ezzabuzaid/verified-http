import { Deadline } from '../../src/host/deadline.ts';
import { startSmt } from '../../src/smt/smt.ts';
import { Judge } from './judge.ts';
import type { Outcome, OutcomeName } from './judge.ts';
import type { Kind } from './kinds.ts';
import { describeSnippet } from './snippet.ts';
import type { Snippet } from './snippet.ts';
import type { SnippetLoader } from './snippet-loader.ts';

interface Entry {
  readonly snippet: Snippet;
  readonly kind: Kind;
  readonly outcome: Outcome;
}

/**
 * Which outcomes must not exist: SILENT, and those about which nothing is known, because the rewrite broke the code or the solver gave no answer.
 * The keys are all the outcomes there are.
 */
export const isWrong: Readonly<Record<OutcomeName, boolean>> = {
  FOLLOWED: false,
  REFUSED: false,
  SILENT: true,
  'NOT LOADED': true,
  'NOT DECIDED': true,
};

/** What the checker does with each snippet of a group, for each kind of value. */
export class Census {
  readonly entries: readonly Entry[];

  constructor(entries: readonly Entry[]) {
    this.entries = entries;
  }

  get wrong(): readonly Entry[] {
    return this.entries.filter(({ outcome }) => isWrong[outcome.name]);
  }

  describe(): string {
    const all = new Set(this.entries.map((entry) => entry.snippet));
    const wrong = new Set(this.wrong.map((entry) => entry.snippet));
    const count = `${wrong.size} of ${all.size} constructs are wrong, in ${this.wrong.length} of ${this.entries.length} pairs of a construct and a kind of value.`;
    return [count, ...this.wrong.map(({ snippet, kind, outcome }) => `${kind.name}: ${describeSnippet(snippet, kind)}\n    ${outcome.describe()}`)].join('\n');
  }
}

/**
 * Runs each snippet with each of its kinds, one after the other: some snippets change globals of the process.
 * @param loader gives the handler that the checker runs, and the plain one
 */
export async function takeCensus(snippets: readonly Snippet[], loader: SnippetLoader): Promise<Census> {
  const judge = new Judge(await startSmt(), loader, new Deadline(5_000));
  const entries: Entry[] = [];
  for (const snippet of snippets) {
    for (const kind of snippet.kinds) entries.push({ snippet, kind, outcome: await judge.judge(snippet, kind) });
  }
  return new Census(entries);
}
