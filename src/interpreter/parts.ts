import { Refusal } from '../check/refusal.ts';
import type { Line } from './tree.ts';

/** Stops at code that the reader does not know. No code of the app runs while a file is read, so no run has to hear of it, and the reader can go on behind a function that it could not read. */
export function refuse(reason: string): never {
  throw new Refusal(reason);
}

/** What the parser knows about its nodes. */
export interface Syntax<AnyNode> {
  /** The name of the kind, such as `IfStatement`. */
  kindOf(node: AnyNode): string;
  lineOf(node: AnyNode): Line;
  /** The names of the flags that change what the node means, such as `Const`. */
  flagsOf(node: AnyNode): readonly string[];
}

/**
 * The fields of a node that change nothing about what the code does: where the node stands, its comments, and how a literal or a list was written.
 * `kind` chooses the case of the reader, and the flags are asked by name.
 */
const WITHOUT_MEANING: ReadonlySet<string> = new Set([
  'pos', 'end', 'parent', 'id', 'original', 'emitNode', 'kind', 'flags', 'modifierFlagsCache', 'transformFlags', 'jsDoc',
  'multiLine', 'hasExtendedUnicodeEscape', 'numericLiteralFlags', 'rawText', 'templateFlags',
]);

/** The parts of one node of the parser. The reader takes each one that it understands. */
class Parts<Node extends object> {
  readonly #node: Node;
  readonly #flags: ReadonlySet<string>;
  readonly #taken = new Set<PropertyKey>(WITHOUT_MEANING);
  readonly #takenFlags = new Set<string>();

  constructor(node: Node, flags: readonly string[]) {
    this.#node = node;
    this.#flags = new Set(flags);
  }

  /** A child, a list of children or another fact of the node. A part that the node does not have is `undefined`. */
  take<Key extends keyof Node>(key: Key): Node[Key] {
    this.#taken.add(key);
    return this.#node[key];
  }

  /** Whether the node has the flag. */
  takeFlag(flag: string): boolean {
    this.#takenFlags.add(flag);
    return this.#flags.has(flag);
  }

  /** The parts that the node has and that nobody took. */
  get left(): string[] {
    const parts = Object.entries(this.#node).filter(([key, value]) => value !== undefined && !this.#taken.has(key));
    const flags = [...this.#flags].filter((flag) => !this.#takenFlags.has(flag));
    return [...parts.map(([key]) => `the part "${key}"`), ...flags.map((flag) => `the flag "${flag}"`)];
  }
}

export type { Parts };

/**
 * Reads one node, and refuses it when it has a child, a modifier, a flag or another fact that `read` did not take.
 * So a part that the interpreter does not know is never dropped without a word.
 */
export function readParts<AnyNode extends object, Node extends AnyNode, Result>(node: Node, syntax: Syntax<AnyNode>, read: (parts: Parts<Node>) => Result): Result {
  const parts = new Parts(node, syntax.flagsOf(node));
  const result = read(parts);
  const { left } = parts;
  if (left.length > 0) refuse(`the interpreter does not read ${left.join(' and ')} of ${syntax.kindOf(node)}${syntax.lineOf(node).describe()}`);
  return result;
}
