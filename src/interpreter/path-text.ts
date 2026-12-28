import type { AnyRegistration } from './registrations.ts';

// What a path may hold. `routerFaultOf` asks the routers of Hono sample requests only, so it cannot see every request that they do not agree on.
// The first router puts a path into one regular expression with those of all others, and it escapes only some characters. Behind it "a@0" and "c|d" are no texts.

/** A `/` and the part behind it. Hono looks for a `{…}` first, so the "/" in one ends no part. */
const PART = /\/((?:\{(?:\{[\d,]+\}|[^}])+\}|[^/])*)/g;

/** The unreserved characters of a URL (RFC 3986) are a text for both routers, at every place. */
const NO_TEXT = /[^A-Za-z0-9._~-]/;

/** `:id`, `:id?` or `:id{pattern}`. */
const NAMED = /^:(?<name>[^{}?]*)(?:\{(?<pattern>.*)\})?\??$/s;

/**
 * One step of a pattern: a class such as `[a-z]`, an escaped character, a bracket of a group, a quantifier, a "|", or one character.
 * It has no "@", "#" and "$", which the first router looks for in its finished regular expression, and no look at the text around the match, because only the second router cuts the text there.
 */
const STEP = /\[\^?(?:[^\]\\#@$^{}]|\\(?:[dDwWsS]|[^\w\s#@${}]))*\]|\\(?:[bdDwWsS]|[^\w\s#@${}])|\((?:\?:|(?!\?))|\)|\{\d+(?:,\d*)?\}|[*+?|]|[^\\#@$^()[\]{}*+?|]/gy;

/** A step that stands for no character of the request. */
const NO_CHARACTER = /^(?:\(|\)|\{|[*+?|]$)/;

function canMatchSlash(step: string): boolean {
  if (NO_CHARACTER.test(step)) return false;
  try {
    return new RegExp(`^${step}$`).test('/');
  } catch {
    // Such as `[z-a]`. Hono throws the same error, and `routerFaultOf` tells it for a pattern that comes that far.
    return true;
  }
}

function patternFaultOf(pattern: string, isLast: boolean): string | undefined {
  // The first router takes no pattern with "^" at its start. Hono then uses the second one for the whole app, and that one knows "^" and "$".
  const inner = pattern.startsWith('^') ? pattern.slice(1).replace(/\$$/, '') : pattern;
  const steps = inner.match(STEP) ?? [];
  if (steps.join('') !== inner) return '';
  return !isLast && steps.some(canMatchSlash) ? ', which can match a "/" in front of another part' : undefined;
}

/** What is wrong with a part, for a reason. `start` is the place of the part in its path, and the first character of a path has the place 1. */
function partFaultOf(part: string, start: number, isLast: boolean): string | undefined {
  if (part === '*') return undefined;
  if (!part.startsWith(':')) {
    const at = part.search(NO_TEXT);
    if (at === -1) return undefined;
    const character = String.fromCodePoint(part.codePointAt(at) ?? 0);
    return `holds "${character}" at character ${start + at}, and the interpreter takes only letters, digits, "-", ".", "_" and "~" as text there, because the routers of Hono do not treat every other character as text`;
  }
  const { name, pattern } = NAMED.exec(part)?.groups ?? {};
  if (name === undefined) return `has the part "${part}" at character ${start}, and that is neither a text nor a name`;
  if (!/^\w+$/.test(name)) return `has the name "${name}" at character ${start + 1}, and the interpreter follows only names of letters, digits and "_"`;
  if (pattern === undefined) return undefined;
  const fault = patternFaultOf(pattern, isLast);
  return fault === undefined ? undefined : `has the pattern "${pattern}" at character ${start + name.length + 2}${fault}, and the routers of Hono do not agree on every such pattern`;
}

/** Why a path of an app is none that the routers of Hono are known to agree on, or nothing. One such path can break the requests to every other one, so it counts for the whole app. */
export function pathFaultOf(registrations: readonly AnyRegistration[]): string | undefined {
  for (const { path, line } of registrations) {
    for (const { 0: whole, 1: part = '', index } of path.matchAll(PART)) {
      const fault = partFaultOf(part, index + 2, index + whole.length === path.length);
      if (fault !== undefined) return `the path ${path}${line.describe()} ${fault}`;
    }
  }
  return undefined;
}
