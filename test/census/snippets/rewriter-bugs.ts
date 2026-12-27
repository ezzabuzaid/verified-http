import { everyKind, integer } from '../kinds.ts';
import { snippets } from '../snippet.ts';
import type { Snippet } from '../snippet.ts';

/** Code that the rewrite itself changes. */
export const rewriterBugs: readonly Snippet[] = [
  // Operators
  // The target of a compound assignment runs once, also after the rewrite. The snippet counts how often it runs, and no symbolic value is involved.
  ...snippets([integer], [
    'let calls = 0; const o = { a: 1 }; const f = () => { calls += 1; return o; }; f().a += 1; return calls;',
  ]),

  // Calls to app functions
  // A parameter of the app has the name `$`. The second call gives it a plain value: a symbolic value can refuse the read of `.op`, and then the name still hides the checker.
  ...snippets(everyKind, [
    'const f = ($: any) => $ === AA; return f(v);',
    'const f = ($: any) => $ === AA; return f(AA);',
  ]),
];
