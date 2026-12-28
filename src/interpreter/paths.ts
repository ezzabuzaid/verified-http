import { RegExpRouter } from 'hono/router/reg-exp-router';
import { TrieRouter } from 'hono/router/trie-router';

// Whether the functions of one path meet the requests of another one. The routers of Hono answer, for paths that stand for all the others.

/**
 * `sometimes` says that some requests are met and some are not. Several patterns with this answer leave a request over together, too.
 * `unknown` says that the interpreter does not decide it.
 */
export type Meeting = 'always' | 'sometimes' | 'never' | 'unknown';

/** The paths that a pattern stands for, or more than those. */
interface PathSet {
  /** Texts, and names such as `:id`. */
  readonly parts: readonly string[];
  /** Whether anything may follow the parts, as for `*` at the end. */
  readonly isOpen: boolean;
  /** Whether the set has no path that the pattern does not match. */
  readonly isExact: boolean;
}

/**
 * Whether a part of a pattern is a plain text or a plain name. Other parts have a rule of their own: `:id{[0-9]+}`, `:id?`, `a*`, or a `*` in the middle.
 * An empty part is plain only at the end, as in `/a/`: in front of an `:id?` Hono drops it.
 */
function isPlainPart(part: string, index: number, { length }: readonly string[]): boolean {
  return part === '' ? index === length - 1 : /^[^:*?{}]+$/.test(part) || /^:(?!__proto__)\w+$/.test(part);
}

/** Every path that the pattern matches. It ends in front of the first part that is not plain, and then anything may follow. */
function pathsOf(pattern: string): PathSet {
  const parts = pattern.split('/').slice(1);
  const end = parts.findIndex((part, index) => !isPlainPart(part, index, parts));
  if (end === -1) return { parts, isOpen: false, isExact: true };
  return { parts: parts.slice(0, end), isOpen: true, isExact: end === parts.length - 1 && parts[end] === '*' };
}

function textOf(parts: readonly string[]): string {
  return `/${parts.join('/')}`;
}

/**
 * Whether a request to `path` meets the pattern, or nothing when the interpreter cannot tell.
 * A Hono app takes its first router, and the second one when any of its paths is too much for the first. So an answer counts only when both give it.
 * The first router puts some characters of a path into its regular expression as they are, such as "|". It then gives no list, throws, or answers for other requests.
 */
function answerOf({ parts, isOpen }: PathSet, path: readonly string[]): boolean | undefined {
  const pattern = textOf(isOpen ? [...parts, '*'] : parts);
  const [first, second] = [new RegExpRouter<true>(), new TrieRouter<true>()].map((router) => {
    try {
      router.add('ALL', pattern, true);
      const found: unknown = router.match('POST', textOf(path))[0];
      return Array.isArray(found) ? found.length > 0 : undefined;
    } catch {
      // Whatever a router throws for this path, it gave no answer.
      return undefined;
    }
  });
  return first === second ? first : undefined;
}

/** Requests to the paths of one set that stand for all of them, for a pattern. Each is a list of parts. */
interface Samples {
  /** The one that comes nearest to the pattern. When this one is not met, none is. */
  readonly nearest: readonly string[];
  /** The ones that are the farthest from it, the last one most of all. When these are met, all are: a router looks at one part after the other. */
  readonly farthest: readonly [...(readonly string[])[], readonly string[]];
}

/** @param strange a text that is no part of the pattern, so only a name or a `*` matches it */
function samplesOf(own: PathSet, { parts, isOpen }: PathSet, strange: string): Samples {
  const partFor = (part: string, wanted?: string): string => {
    if (!part.startsWith(':')) return part;
    return wanted === undefined || wanted === '' || wanted.startsWith(':') ? strange : wanted;
  };
  const nearest = parts.map((part, index) => partFor(part, own.parts[index]));
  if (isOpen) nearest.push(...own.parts.slice(parts.length).map((part) => partFor(part)));
  const shortest = parts.map((part) => partFor(part));
  return { nearest, farthest: isOpen ? [shortest, [...shortest, ''], [...shortest, ...own.parts.map(() => strange), strange]] : [shortest] };
}

/** A text that is no part of any of the patterns. */
function strangeTo(patterns: readonly string[]): string {
  return 'x'.repeat(Math.max(...patterns.map(({ length }) => length)) + 1);
}

/** For each of the patterns, the paths of requests to it: the samples that `meetingOf` takes beside each pattern of the list, each path once. */
export function requestsTo(patterns: readonly string[]): ReadonlyMap<string, ReadonlySet<string>> {
  const strange = strangeTo(patterns);
  const sets = new Map(patterns.map((pattern) => [pattern, pathsOf(pattern)]));
  const requestsOf = (requested: PathSet): ReadonlySet<string> =>
    new Set(
      sets
        .values()
        .flatMap((own) => {
          const { nearest, farthest } = samplesOf(own, requested, strange);
          return [nearest, ...farthest];
        })
        .map(textOf),
    );
  return new Map(sets.entries().map(([pattern, requested]) => [pattern, requestsOf(requested)]));
}

/**
 * Whether the functions of `pattern` meet the requests to the paths of `requested`.
 * Both patterns begin with "/", as `mergePath` of Hono gives them.
 */
export function meetingOf(pattern: string, requested: string): Meeting {
  const own = pathsOf(pattern);
  const others = pathsOf(requested);
  const { nearest, farthest } = samplesOf(own, others, strangeTo([pattern]));
  const isNearestMet = answerOf(own, nearest);
  if (isNearestMet === false) return 'never';
  if (isNearestMet === undefined || !own.isExact) return 'unknown';
  const answers = farthest.map((sample) => answerOf(own, sample));
  if (answers.every((answer) => answer === true)) return 'always';
  return others.isExact && answers.at(-1) === false ? 'sometimes' : 'unknown';
}
