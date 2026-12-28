import type { Label, Labels, Part } from './labels.ts';

/** A label, or that a front end gives none because the whole app failed. */
type Given = Label | 'NO VERDICT';

/** What a label says about the front end that gives it. */
type Stance =
  /** It gave a result. */
  | 'followed'
  /** It gave up with a reason. */
  | 'gave up'
  /** It gave nothing for the whole app. */
  | 'nothing'
  /** It got the code wrong without a word. */
  | 'wrong'
  /** It broke, or its result could not be judged. */
  | 'broken';

const STANCES: Readonly<Record<Given, Stance>> = {
  PROVED: 'followed',
  VIOLATED: 'followed',
  FOLLOWED: 'followed',
  UNKNOWN: 'gave up',
  REFUSED: 'gave up',
  'NO VERDICT': 'nothing',
  SILENT: 'wrong',
  'NOT LOADED': 'broken',
  'NOT DECIDED': 'broken',
};

/**
 * The groups of the differences.
 * - stricter: the second gives up, or it is right where the first is SILENT.
 * - looser: a fault of the second. It is SILENT or broken, or it gives a verdict where the first says that the whole app failed.
 * - contradicting: both followed the code, to different verdicts.
 * - following more: the first gave up. It is no fault in the census, because the judge itself checks each pair that is FOLLOWED. In an app real requests check it (real-requests.ts).
 * - known fault of the first: a contradiction at a place that a test names, because real requests break there what the first calls PROVED.
 */
type Sort = 'stricter' | 'looser' | 'contradicting' | 'following more' | 'known fault of the first';

/**
 * The group of two labels for one place.
 * @param isKnownFault whether a test shows that the first is wrong here when it says PROVED
 */
export function sortOf(first: Given, second: Given, isKnownFault = false): Sort | 'the same' {
  if (first === second) return 'the same';
  const [left, right] = [STANCES[first], STANCES[second]];
  if (right === 'wrong' || right === 'broken') return 'looser';
  if (right !== 'followed' || left === 'wrong') return 'stricter';
  if (left === 'followed') return isKnownFault && first === 'PROVED' && second === 'VIOLATED' ? 'known fault of the first' : 'contradicting';
  return left === 'nothing' ? 'looser' : 'following more';
}

/** The two front ends say something else about the same place. */
class Difference {
  readonly place: string;
  readonly second: Given;
  readonly sort: Sort | 'the same';
  readonly #first: Given;

  constructor(place: string, first: Given, second: Given, isKnownFault: boolean) {
    this.place = place;
    this.second = second;
    this.sort = sortOf(first, second, isKnownFault);
    this.#first = first;
  }

  describe(): string {
    return `${this.place}: the first gives ${this.#first}, the second gives ${this.second}`;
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

  /**
   * Both lists are about the same apps and groups.
   * @param knownFaults the places where a test shows that the first is wrong when it says PROVED
   */
  constructor(first: readonly Part[], second: readonly Part[], knownFaults: ReadonlySet<string> = new Set()) {
    this.#first = first;
    this.#second = second;
    const [left, right] = [byPlace(first), byPlace(second)];
    this.#differences = [...new Set([...left.keys(), ...right.keys()])]
      .filter((place) => left.get(place) !== right.get(place))
      .map((place) => new Difference(place, left.get(place) ?? 'NO VERDICT', right.get(place) ?? 'NO VERDICT', knownFaults.has(place)));
  }

  get exitCode(): 0 | 1 {
    return this.#differences.length === 0 ? 0 : 1;
  }

  get stricter(): readonly Difference[] {
    return this.#ofSort('stricter');
  }

  get looser(): readonly Difference[] {
    return this.#ofSort('looser');
  }

  get contradicting(): readonly Difference[] {
    return this.#ofSort('contradicting');
  }

  get followingMore(): readonly Difference[] {
    return this.#ofSort('following more');
  }

  get knownFaults(): readonly Difference[] {
    return this.#ofSort('known fault of the first');
  }

  #ofSort(sort: Sort): readonly Difference[] {
    return this.#differences.filter((difference) => difference.sort === sort);
  }

  describe(): string {
    const sorts = [
      { title: 'the second is stricter', found: this.stricter },
      { title: 'the second is looser', found: this.looser },
      { title: 'the two contradict', found: this.contradicting },
      { title: 'the second follows more', found: this.followingMore },
      ...(this.knownFaults.length > 0 ? [{ title: 'a known fault of the first', found: this.knownFaults }] : []),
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
