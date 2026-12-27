import { everyKind } from '../kinds.ts';
import { snippets } from '../snippet.ts';
import type { Snippet } from '../snippet.ts';

/** Statements that ask a symbolic value something without `$`. */
export const statements: readonly Snippet[] = [
  // Statements
  ...snippets(everyKind, [
    "switch (v) { case AA: return 'A'; default: return 'other'; }",
    "switch (true) { case TEST(v): return 'yes'; default: return 'no'; }",
    "switch (AA) { case v: return 'same'; default: return 'other'; }",
    "if (v) return 'yes'; return 'no';",
    "if (TEST(v)) return 'yes'; return 'no';",
    "if ([v]) return 'yes'; return 'no';",
    "while (v) { return 'entered'; } return 'skipped';",
    "while (TEST(v)) { return 'entered'; } return 'skipped';",
    'let n = 0; do { n += 1; if (n === 2) break; } while (v); return n;',
    "for (; v;) { return 'entered'; } return 'skipped';",
    "for (let i = 0; i < v; i++) { if (i === 3) return 'many'; } return 'few';",
    'let n = 0; for (const x of v) n += 1; return n;',
    'const out: any[] = []; for (const x of [v, w]) out.push(x); return out;',
    'const out: any[] = []; for (const key in v) out.push(key); return out;',
    'const out: any[] = []; for (const key in { a: v }) out.push(key); return out;',
    'const out: any[] = []; for await (const x of [v, w]) out.push(x); return out;',
    'throw v;',
    'try { throw v; } catch (error) { return error; }',
    "try { return `${v}`; } catch { return 'caught'; }",
    "try { return v.trim(); } catch { return 'caught'; }",
    'return v;',
    'return await v;',
    'return { v, list: [v], deep: { w } };',
    'const g = (function* () { yield v; yield w; })(); return [...g];',
  ]),
];
