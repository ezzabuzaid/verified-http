import { Unknown } from '../../src/check/verdict.ts';
import { proveApp } from '../../src/interpreter/prove-app.ts';
import type { ProvedApp, UnknownApp } from '../../src/interpreter/prove-app.ts';
import { TextFiles } from './text-files.ts';

/** The first line of each app in a test: the schema, the invariant and the app of the test apps. So the routes begin on line 2. A route breaks the invariant with `await wrong(c);`. */
export const HEAD = [
  "import * as z from 'zod'; import { database, defineApp, input, integer, table } from '../../../../src/index.ts';",
  'export const schema = database({ tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }) });',
  "export const invariants = schema.invariants({ 'done within total': (db) => db.tasks.every((task) => task.done <= task.total) });",
  'export const app = defineApp(schema);',
  'const wrong = async (c: any) => { await c.env.tasks.insert({ total: 0, done: 1 }); };',
].join(' ');

/** The end of the reason of a route that is UNKNOWN because of other code of its app. */
export const EVERY_ROUTE = ', and code that the checker did not follow can change what every route of the app uses';

/** The label of one invariant of each route, with the reason of an UNKNOWN. For an app that is UNKNOWN as a whole it is the reason alone. */
export function describeProof(proof: ProvedApp | UnknownApp, invariant = 'done within total'): Readonly<Record<string, string>> | string {
  if (proof.kind === 'unknown app') return proof.reason;
  return Object.fromEntries(
    proof.reports.map(({ route, verdicts }) => {
      const verdict = verdicts.get(invariant);
      return [`${route.method} ${route.path}`, verdict instanceof Unknown ? `UNKNOWN: ${verdict.reason}` : String(verdict?.label)];
    }),
  );
}

/** Proves an app whose routes stand in a test. @param files more files beside `main.ts` */
export async function proofOf(routes: string, files: Readonly<Record<string, string>> = {}): Promise<Readonly<Record<string, string>> | string> {
  const texts = new TextFiles({ ...files, 'main.ts': `${HEAD}\n${routes}` });
  return describeProof(await proveApp(texts.main, texts));
}
