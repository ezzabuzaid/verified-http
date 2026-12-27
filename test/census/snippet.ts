import type { Kind } from './kinds.ts';
import { TravellingWorld } from './worlds.ts';
import type { World } from './worlds.ts';

/**
 * A piece of ordinary JavaScript: the body of a handler that gets two values of one kind, `v` and `w`, and the context `c` of its route.
 * `AA`, `BB` and `TEST(x)` in its code stand for what the kind says.
 */
export interface Snippet {
  readonly body: string;
  /** The code of the file around the handler. */
  readonly setup: string;
  /** The other files of the app, by name. */
  readonly files: Readonly<Record<string, string>>;
  readonly kinds: readonly Kind[];
  world(): World;
}

/**
 * What a snippet has around it when its body is all that matters.
 * The text of a date depends on the time zone, and more than fifty snippets make such a text. So no snippet runs in the time zone of the machine.
 */
export const bare = { setup: '', files: {}, world: (): World => new TravellingWorld() };

export function snippets(kinds: readonly Kind[], bodies: readonly string[]): Snippet[] {
  return bodies.map((body) => ({ ...bare, kinds, body }));
}

/** The code of a snippet for one kind. */
export function codeFor(kind: Kind, code: string): string {
  return code
    .replace(/TEST\((\w+)\)/g, (_match, variable: string) => `(${kind.condition(variable)})`)
    .replace(/\bAA\b/g, kind.first)
    .replace(/\bBB\b/g, kind.second);
}

/** All the code of a snippet for one kind, on one line. */
export function describeSnippet(snippet: Snippet, kind: Kind): string {
  const files = Object.entries(snippet.files).map(([name, code]) => `[${name}: ${code}]`);
  return [...files, snippet.setup, snippet.body].filter((part) => part !== '').map((part) => codeFor(kind, part)).join(' … ').replace(/\s+/g, ' ');
}
