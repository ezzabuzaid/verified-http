import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isWrong } from './census.ts';
import type { Census } from './census.ts';
import type { OutcomeName } from './judge.ts';
import type { Snippet } from './snippet.ts';

function headerOf(command: string): string {
  return `# The outcome of each pair of a kind of value and a construct. \`${command}\` writes this file.`;
}

/** The code of a snippet on one line, as the file of the snippet has it: `AA`, `BB` and `TEST(x)` stay, so a search finds it. */
function codeOf({ files, setup, body }: Snippet): string {
  const parts = [...Object.entries(files).map(([name, code]) => `[${name}: ${code}]`), setup, body];
  return parts.filter((part) => part !== '').join(' … ').replace(/\s+/g, ' ');
}

/** A pair has another outcome than the expected one. */
class Moved {
  readonly pair: string;
  readonly from: OutcomeName;
  readonly to: OutcomeName;

  constructor(pair: string, from: OutcomeName, to: OutcomeName) {
    this.pair = pair;
    this.from = from;
    this.to = to;
  }

  get isRefused(): boolean {
    return isWrong[this.to] && !isWrong[this.from];
  }

  describe(): string {
    return `${this.pair}\n    expected ${this.from}, measured ${this.to}`;
  }

  /** The words after the number of pairs in a summary. */
  get sort(): string {
    return `went from ${this.from} to ${this.to}`;
  }
}

/** A pair is measured and has no expected outcome. */
class Added {
  readonly pair: string;
  readonly to: OutcomeName;
  readonly isRefused = false;

  constructor(pair: string, to: OutcomeName) {
    this.pair = pair;
    this.to = to;
  }

  describe(): string {
    return `${this.pair}\n    expected nothing, because the pair is new; measured ${this.to}`;
  }

  get sort(): string {
    return `came new as ${this.to}`;
  }
}

/** A pair has an expected outcome, and no snippet makes the pair. */
class Gone {
  readonly pair: string;
  readonly from: OutcomeName;
  readonly isRefused = false;

  constructor(pair: string, from: OutcomeName) {
    this.pair = pair;
    this.from = from;
  }

  describe(): string {
    return `${this.pair}\n    expected ${this.from}, measured nothing, because no snippet makes the pair`;
  }

  get sort(): string {
    return `went away from ${this.from}`;
  }
}

type Move = Moved | Added | Gone;

function pairs(count: number): string {
  return count === 1 ? '1 pair' : `${count} pairs`;
}

/** The outcome of each pair, in the order of the snippets. A pair is written `integer | return v;`. */
class Outcomes {
  readonly #byPair: ReadonlyMap<string, OutcomeName>;

  constructor(byPair: ReadonlyMap<string, OutcomeName>) {
    this.#byPair = byPair;
  }

  /** What must happen to these outcomes to make them the measured ones. */
  movesTo(measured: Outcomes): Move[] {
    const moves: Move[] = [];
    for (const [pair, to] of measured.#byPair) {
      const from = this.#byPair.get(pair);
      if (from === undefined) moves.push(new Added(pair, to));
      else if (from !== to) moves.push(new Moved(pair, from, to));
    }
    for (const [pair, from] of this.#byPair) {
      if (!measured.#byPair.has(pair)) moves.push(new Gone(pair, from));
    }
    return moves;
  }

  toText(header: string): string {
    const lines = [...this.#byPair].map(([pair, outcome]) => `${outcome.padEnd('NOT DECIDED'.length)} | ${pair}`);
    return `${[header, ...lines].join('\n')}\n`;
  }
}

function measuredOutcomes(census: Census): Outcomes {
  const byPair = new Map<string, OutcomeName>();
  for (const { snippet, kind, outcome } of census.entries) {
    const code = codeOf(snippet);
    let pair = `${kind.name.padEnd('integer'.length)} | ${code}`;
    // A group can have the same code twice. The second one is `text #2`.
    for (let nth = 2; byPair.has(pair); nth += 1) pair = `${`${kind.name} #${nth}`.padEnd('integer'.length)} | ${code}`;
    byPair.set(pair, outcome.name);
  }
  return new Outcomes(byPair);
}

function isOutcomeName(name: string): name is OutcomeName {
  return Object.hasOwn(isWrong, name);
}

function parseOutcomes(path: string, content: string, header: string): Outcomes {
  const byPair = new Map<string, OutcomeName>();
  for (const [index, line] of content.split('\n').entries()) {
    if (line === '' || line === header) continue;
    const [, name = '', pair = ''] = /^([A-Z ]+?) *\| (.+)$/.exec(line) ?? [];
    if (!isOutcomeName(name)) throw new TypeError(`${path}:${index + 1} has no outcome that the judge gives: ${line}`);
    if (byPair.has(pair)) throw new TypeError(`${path}:${index + 1} has a pair for the second time: ${line}`);
    byPair.set(pair, name);
  }
  return new Outcomes(byPair);
}

/** What `npm run census:accept` did: it wrote the files. */
class Accepted {
  readonly exitCode = 0;
  readonly #moves: readonly Move[];

  constructor(moves: readonly Move[]) {
    this.#moves = moves;
  }

  /** The number of moves of each sort, the largest number first. */
  describe(): string {
    if (this.#moves.length === 0) return 'No pair moved.';
    const sorts = [...Map.groupBy(this.#moves, (move) => move.sort)].toSorted(([, left], [, right]) => right.length - left.length);
    return `${sorts.map(([sort, moves]) => `${pairs(moves.length)} ${sort}`).join('; ')}.`;
  }
}

/** What `npm run census:accept` did: it wrote nothing. */
class Rejected {
  readonly exitCode = 1;
  readonly #moves: readonly Move[];

  constructor(moves: readonly Move[]) {
    this.#moves = moves;
  }

  describe(): string {
    return [`Nothing is written: ${pairs(this.#moves.length)} would go from an outcome that is right to one that is wrong.`, ...this.#moves.map((move) => move.describe())].join('\n');
  }
}

/** The folder with the expected outcomes: one file for each group, one line for each pair. */
export class Expectations {
  readonly #folder: string;
  readonly #name: string;
  readonly #command: string;

  /**
   * @param name the folder as a message names it
   * @param command writes the files of the folder
   */
  constructor(folder: string, name = 'expected', command = 'npm run census:accept') {
    this.#folder = folder;
    this.#name = name;
    this.#command = command;
  }

  /** The pairs of a group whose outcome is not the expected one, one after the other. It is empty when there are none. */
  async differences(file: string, census: Census): Promise<string> {
    const moves = await this.#moves(file, census);
    if (moves.length === 0) return '';
    return [`The measurement differs from ${this.#name}/${file} in ${pairs(moves.length)}.`, `To accept a change that is wanted: ${this.#command}`,...moves.map((move) => move.describe())].join('\n');
  }

  /** Makes the measured outcomes the expected ones, for all the files or for none. No pair can go from a right outcome to a wrong one. */
  async accept(measured: ReadonlyMap<string, Census>): Promise<Accepted | Rejected> {
    const moves: Move[] = [];
    for (const [file, census] of measured) moves.push(...(await this.#moves(file, census)));
    const refused = moves.filter((move) => move.isRefused);
    if (refused.length > 0) return new Rejected(refused);
    await mkdir(this.#folder, { recursive: true });
    for (const [file, census] of measured) await writeFile(join(this.#folder, file), measuredOutcomes(census).toText(headerOf(this.#command)));
    return new Accepted(moves);
  }

  async #moves(file: string, census: Census): Promise<Move[]> {
    return (await this.#read(file)).movesTo(measuredOutcomes(census));
  }

  /** A group has no file before the first `npm run census:accept`. Then all its pairs are new. */
  async #read(file: string): Promise<Outcomes> {
    const path = join(this.#folder, file);
    try {
      return parseOutcomes(path, await readFile(path, 'utf8'), headerOf(this.#command));
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return new Outcomes(new Map());
      throw error;
    }
  }
}

