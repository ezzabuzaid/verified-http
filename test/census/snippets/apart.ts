import { decimal, everyKind, integer } from '../kinds.ts';
import { bare } from '../snippet.ts';
import type { Snippet } from '../snippet.ts';

/** Snippets that never run together with the others: each can end or break a whole test process. test/census-apart.test.ts runs each in its own process. */
export const apart: ReadonlyMap<string, Snippet> = new Map([
  // Every call goes one deeper on the path "n > 0". The checker counts each entry of a function and gives up after 1,000. Without that count it runs until the memory is full.
  ['a recursion that the symbolic value never ends', { ...bare, kinds: [integer, decimal], body: "const down = (n: any): any => (n > 0 ? down(n - 1) : 'end'); return down(v);" }],
  // The same recursion with the condition turned around. Its first path ends at once, so the limit of 256 paths stops it. That order is luck.
  ['a recursion that ends on its first path', { ...bare, kinds: [integer, decimal], body: "const down = (n: any): any => (n <= 0 ? 'end' : down(n - 1)); return down(v);" }],
  // An `await` cannot move into a function that is not async, so the rewrite leaves this right side in its place. If the rewrite moved it, the whole file would not load.
  ['an await on the right of &&', { ...bare, kinds: everyKind, body: 'const one = async () => 1; return v && (await one());' }],
]);
