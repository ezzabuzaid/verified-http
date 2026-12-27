import { mkdtempDisposable, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { AppCheck } from '../../src/check/app-check.ts';
import { InterruptedCheck } from '../../src/check/check-result.ts';
import { runFuzzer } from './fuzz.ts';
import type { Outcome } from './fuzz.ts';
import { Random } from './random.ts';
import { RowLoops } from './row-loops.ts';

// Checks random loops over rows as the routes of an app, with the executor. No route that is PROVED may be broken by a real request, and the model must allow each real answer.

/** The path of the route in each app. The other routes only fill the table. */
const ROUTE = '/random';

/** The most requests in a row: two rows, and then the route. */
const DEPTH = 3;

const library = join(import.meta.dirname, '../../src/index.ts');

function appWith(folder: string, handler: string): string {
  // The checker knows the library by a relative path, as an app imports it.
  return `import { database, defineApp, integer, table } from '${relative(folder, library)}';
export const schema = database({ tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }) });
export const invariants = schema.invariants({ done: (db) => db.tasks.every((task) => task.done <= task.total) });
export const app = defineApp(schema);
app.onError((error, c) => (error.message === 'soft' ? c.json({}, 200) : c.json({}, 500)));
for (const size of [1, 5, 9]) app.post('/insert/' + size, async (c) => { await c.env.tasks.insert({ total: size, done: size }); return c.json({}, 200); });
app.post('${ROUTE}', ${handler});
`;
}

async function tryProgram(folder: string, seed: number): Promise<Outcome> {
  const handler = new RowLoops(new Random(seed)).handler();
  // Node.js loads a file once, so each app has a file of its own.
  const file = join(folder, `app-${seed}.ts`);
  await writeFile(file, appWith(folder, handler));
  const result = await new AppCheck(file, DEPTH).check();
  if (result instanceof InterruptedCheck) return { label: 'interrupted', difference: undefined };
  const [finding] = result.routes.find((route) => route.path === ROUTE)?.findings ?? [];
  if (!finding) throw new TypeError('the check says nothing about the random route');
  const faults = [...result.provedButBroken.map((each) => `PROVED, and a real request breaks it: ${each}`), ...result.model.differences.map((each) => `the model does not allow what a real request did: ${JSON.stringify(each)}`)];
  return { label: finding.label.toLowerCase(), difference: faults.length > 0 ? `${handler}\n${faults.join('\n')}` : undefined };
}

await using folder = await mkdtempDisposable(join(await realpath(tmpdir()), 'verified-http-fuzz-'));
await runFuzzer({ name: 'rows', count: 60, labels: ['proved', 'violated', 'unknown'], tryProgram: (seed) => tryProgram(folder.path, seed) });
