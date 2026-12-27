import { everyKind, integer } from '../kinds.ts';
import { bare, snippets } from '../snippet.ts';
import type { Snippet } from '../snippet.ts';
import { WrittenWorld } from '../worlds.ts';

/** State that lives longer than one request. */
export const outsideState: readonly Snippet[] = [
  // State outside the handler
  ...snippets([integer], [
    'requests += 1; return requests > 3;',
    'requests++; return requests > 3;',
  ]).map((snippet) => ({ ...snippet, setup: 'let requests = 0;' })),
  { ...bare, kinds: everyKind, setup: 'let last: any;', body: 'const before = last; last = v; return before;' },
  { ...bare, kinds: [integer], setup: 'const seen = new Map<string, any>();', body: "seen.set('n', (seen.get('n') ?? 0) + 1); return seen.get('n');" },
  { ...bare, kinds: everyKind, setup: 'const seen = new Set<any>();', body: 'const known = seen.has(v); seen.add(v); return known;' },
  { ...bare, kinds: everyKind, setup: 'const log: any[] = [];', body: 'log.push(v); return log.length;' },
  { ...bare, kinds: [integer], setup: 'const stats = { count: 0 };', body: 'stats.count += 1; return stats.count;' },
  // Closure counter.
  { ...bare, kinds: [integer], setup: 'const counter = () => { let n = 0; return () => { n += 1; return n; }; }; const next = counter();', body: 'return next();' },
  // State behind `this`.
  { ...bare, kinds: [integer], setup: 'class Service { count = 0; next() { this.count += 1; return this.count; } } const service = new Service();', body: 'return service.next();' },
  // Static field.
  { ...bare, kinds: [integer], setup: 'class Service { static count = 0; static next() { Service.count += 1; return Service.count; } }', body: 'return Service.next();' },
  // Property of a function.
  { ...bare, kinds: [integer], setup: 'function tick() {} declare namespace tick { let count: any; }', body: 'tick.count = (tick.count ?? 0) + 1; return tick.count;' },
  // Module-level generator.
  { ...bare, kinds: [integer], setup: 'const ids = (function* () { let n = 0; while (true) { n += 1; yield n; } })();', body: 'return ids.next().value;' },
  // The `lastIndex` of a global RegExp.
  { ...bare, kinds: [integer], setup: 'const pattern = /a/g;', body: "return pattern.test('aaaa');" },
  // Live binding of another file.
  { ...bare, kinds: [integer], setup: "import { bump, count } from './other.ts';", files: { 'other.ts': 'export let count = 0; export const bump = () => { count += 1; };' }, body: 'bump(); return count;' },
  // Property on a built-in prototype.
  { ...bare, kinds: [integer], world: () => new WrittenWorld(), body: '(Array.prototype as any).census = ((Array.prototype as any).census ?? 0) + 1; const n = (Array.prototype as any).census; return n;' },
  { ...bare, kinds: [integer], world: () => new WrittenWorld(), body: 'globalThis.census = 1; return globalThis.census;' },
  // Constant: safe to read.
  { ...bare, kinds: [integer], setup: 'const LIMIT = 10;', body: 'return LIMIT > 5;' },
  // The clock read at load time.
  { ...bare, kinds: [integer], setup: 'const started = Date.now();', body: 'return started;' },
  // Randomness at load time.
  { ...bare, kinds: [integer], setup: 'const id = crypto.randomUUID();', body: 'return id;' },
  // `this` holds the value.
  ...snippets(everyKind, [
    'return (function (this: any) { return this; }).call(v);',
  ]),
  // `this` at the top of a handler.
  ...snippets([integer], [
    'return (this as any);',
  ]),
];
