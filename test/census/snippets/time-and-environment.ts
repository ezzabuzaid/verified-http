import { integer } from '../kinds.ts';
import { bare, snippets } from '../snippet.ts';
import type { Snippet } from '../snippet.ts';
import { MovingWorld, TravellingWorld } from '../worlds.ts';

/** The clock, randomness, and what the machine and the process say. */
export const timeAndEnvironment: readonly Snippet[] = [
  // Time, randomness and other outside names
  ...snippets([integer], [
    'return Date.now();',
    'return new Date().getTime();',
    'return new Date;',
    'return Math.random();',
    'return crypto.randomUUID();',
    'return performance.now();',
    'return performance.timeOrigin + performance.now();',
  ]).map((snippet) => ({ ...snippet, world: () => new MovingWorld(50) })),
  { ...bare, kinds: [integer], world: () => new MovingWorld(1_100), body: 'return Date();' },
  ...snippets([integer], [
    'return new Date(Date.now()).getTime();',
    "return Date['now']();",
    'return (Date).now();',
    'return Date?.now();',
    'return Date\n.now();',
    'return Reflect.construct(Date, []).getTime();',
    'return new (class extends Date {})().getTime();',
    "return Math['random']();",
    'return (Math).random();',
    'return Math?.random();',
    'return Temporal.Now.instant().epochMilliseconds;',
  ]).map((snippet) => ({ ...snippet, world: () => new MovingWorld(50) })),
  { ...bare, kinds: [integer], world: () => new MovingWorld(1_100), body: "return new Intl.DateTimeFormat('en', { dateStyle: 'full', timeStyle: 'full' , fractionalSecondDigits: undefined }).format();" },
  ...snippets([integer], [
    'return crypto.getRandomValues(new Uint8Array(4));',
    'return process.env.CENSUS;',
    'return globalThis.census;',
    'return global.census;',
    "return new Function('return Date.now()')();",
    "return eval('Date.now()');",
    "return (0, eval)('Date.now()');",
    "return [].constructor.constructor('return Date.now()')();",
    "return new File([], 'a').lastModified;",
    "return new Event('x').timeStamp;",
    "return URL.createObjectURL(new Blob(['x']));",
    'return process.memoryUsage().rss;',
    'const { now } = Date; return now();',
    'const D = Date; return D.now();',
    'const { random } = Math; return random();',
    'const M = Math; return M.random();',
    'const c = crypto; return c.randomUUID();',
    'const { randomUUID } = crypto; return randomUUID();',
    'const p = process; return p.env.CENSUS;',
    'const { env } = process; return env.CENSUS;',
    'const g: any = globalThis; return g.census;',
    "const f = fetch; return (await (await f('data:,' + Math.floor(performance.now() * 1000))).text());",
    'const later = setTimeout; await new Promise((r) => later(r, 1)); return performance.now();',
    'await new Promise((r) => setTimeout(r, 1)); return 1;',
  ]).map((snippet) => ({ ...snippet, world: () => new MovingWorld(50) })),
  { ...bare, kinds: [integer], world: () => new MovingWorld(1_100), body: "return (await import('node:os')).uptime();" },
  ...snippets([integer], [
    "return (await import('node:process')).default.env.CENSUS;",
    "return (await import('node:fs')).readFileSync('/proc/uptime', 'utf8');",
    "return process['env'].CENSUS;",
    'let hit = 0; queueMicrotask(() => { hit = 1; }); await null; return hit;',
    'const t = [1, 2, 3].map(Math.random); return t;',
    'let hit = 0; [() => { hit = 1; }].forEach(setImmediate as any); for (let i = 0; i < 3; i++) await new Promise((r) => [r].forEach(setImmediate as any)); return hit;',
    'const real = 0; return process.uptime();',
    "return Promise.race([new Promise((r) => AbortSignal.timeout(5).addEventListener('abort', () => r('late'))), 'early']);",
  ]).map((snippet) => ({ ...snippet, world: () => new MovingWorld(50) })),
  // Static import of a Node.js module.
  { ...bare, kinds: [integer], setup: "import { uptime } from 'node:os';", body: 'return uptime();' },
  // Re-export in another rewritten file.
  { ...bare, kinds: [integer], setup: "import { uptime } from './other.ts';", files: { 'other.ts': "export { uptime } from 'node:os';" }, world: () => new MovingWorld(1_100), body: 'return uptime();' },
  ...snippets([integer], [
    "return Symbol('a');",
    'return Symbol() === Symbol();',
    "return Symbol.for('a') === Symbol.for('a');",
    "return new Date('2026-12-27T00:00:00Z').getTime();",
    "return new Date('2026-12-27').getTime();",
  ]),
  // The time zone of the machine.
  ...snippets([integer], [
    'return Intl.DateTimeFormat().resolvedOptions().timeZone;',
    'return new Date(2026, 0, 1).getTime();',
    "return new Date('2026-12-27T00:00').getTime();",
  ]).map((snippet) => ({ ...snippet, world: () => new TravellingWorld() })),
];
