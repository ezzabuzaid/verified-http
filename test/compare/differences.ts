import type { Label, Labels, Part } from './labels.ts';

/** A label, or that a front end gives none because the whole app failed. */
type Given = Label | 'NO VERDICT';

/**
 * How much a front end lets pass with each label, from the strictest to the loosest.
 * PROVED and VIOLATED let the same pass: both followed the handler, and they contradict each other.
 * SILENT is the loosest, because the front end followed the code and got it wrong without a word.
 */
const LOOSENESS: Readonly<Record<Given, number>> = {
  'NO VERDICT': 0,
  'NOT LOADED': 0,
  UNKNOWN: 1,
  REFUSED: 1,
  'NOT DECIDED': 2,
  PROVED: 3,
  VIOLATED: 3,
  FOLLOWED: 3,
  SILENT: 4,
};

/** The two front ends say something else about the same place. */
class Difference {
  readonly #place: string;
  readonly #first: Given;
  readonly #second: Given;

  constructor(place: string, first: Given, second: Given) {
    this.#place = place;
    this.#first = first;
    this.#second = second;
  }

  /** Below 0 when the second is stricter, above 0 when it is looser, and 0 when the two contradict. */
  get direction(): number {
    return Math.sign(LOOSENESS[this.#second] - LOOSENESS[this.#first]);
  }

  describe(): string {
    return `${this.#place}: the first gives ${this.#first}, the second gives ${this.#second}`;
  }
}

/** The label of each place. A group of the census can have the same code twice, and the second one is `… #2`. */
function byPlace(parts: readonly Part[]): Map<string, Label> {
  const labels: Labels = parts.flatMap((part) => (part.kind === 'failed app' ? [] : part.labels));
  const found = new Map<string, Label>();
  for (const [place, label] of labels) {
    let name = place;
    for (let nth = 2; found.has(name); nth += 1) name = `${place} #${nth}`;
    found.set(name, label);
  }
  return found;
}

/** Every place where two front ends do not agree, for a person to read. It compares labels only: the two may give other reasons for the same label. */
export class Differences {
  readonly #first: readonly Part[];
  readonly #second: readonly Part[];
  readonly #differences: readonly Difference[];

  /** Both lists are about the same apps and groups. */
  constructor(first: readonly Part[], second: readonly Part[]) {
    this.#first = first;
    this.#second = second;
    const [left, right] = [byPlace(first), byPlace(second)];
    this.#differences = [...new Set([...left.keys(), ...right.keys()])]
      .filter((place) => left.get(place) !== right.get(place))
      .map((place) => new Difference(place, left.get(place) ?? 'NO VERDICT', right.get(place) ?? 'NO VERDICT'));
  }

  get exitCode(): 0 | 1 {
    return this.#differences.length === 0 ? 0 : 1;
  }

  /** Where the second lets something pass that the first does not. */
  get looser(): readonly Difference[] {
    return this.#inDirection(1);
  }

  get contradicting(): readonly Difference[] {
    return this.#inDirection(0);
  }

  #inDirection(direction: number): readonly Difference[] {
    return this.#differences.filter((difference) => difference.direction === direction);
  }

  describe(): string {
    const sorts = [
      { title: 'the second is stricter', found: this.#inDirection(-1) },
      { title: 'the second is looser', found: this.looser },
      { title: 'the two contradict', found: this.contradicting },
    ];
    const listed = sorts.filter(({ found }) => found.length > 0).flatMap(({ title, found }) => [`${title}:`, ...found.map((difference) => `  ${difference.describe()}`)]);
    return [...listed, ...sorts.map(({ title, found }) => `${title}: ${found.length}`), ...this.#totals()].join('\n');
  }

  /** What the first front end was asked, and the apps that fail as a whole for both. */
  #totals(): string[] {
    const apps = this.#first.filter((part) => part.kind === 'app');
    const verdicts = apps.flatMap((app) => app.labels).length;
    const pairs = this.#first.filter((part) => part.kind === 'group').flatMap((group) => group.labels).length;
    const failed = (parts: readonly Part[]): string[] => parts.filter((part) => part.kind === 'failed app').map((app) => app.name);
    const failedTwice = failed(this.#first).filter((name) => failed(this.#second).includes(name));
    const totals = `compared: apps ${apps.length}, routes ${apps.reduce((sum, app) => sum + app.routes, 0)}, verdicts of a route and an invariant ${verdicts}, pairs of the census ${pairs}`;
    return failedTwice.length > 0 ? [totals, `both give no verdict for the whole app: ${failedTwice.join(', ')}`] : [totals];
  }
}
