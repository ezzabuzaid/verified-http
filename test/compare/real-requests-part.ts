import { once } from 'node:events';
import { mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import { ManualClock } from '../../src/check/manual-clock.ts';
import type { AnyInvariant } from '../../src/check/route-prover.ts';
import type { RequestTarget } from '../../src/host/transactional-host.ts';
import { Action, StateExplorer } from '../../src/replay/state-explorer.ts';
import type { DatabaseSchema } from '../../src/schema/database-schema.ts';
import { SqliteDatabase } from '../../src/store/sqlite-database.ts';
import type { Order, Report } from './real-requests.ts';

// Loads one unchanged app and sends real requests to it, as a server does. real-requests.ts starts it without the right to write a file or to use the network.

interface AppExports {
  readonly app: RequestTarget;
  readonly schema: DatabaseSchema;
  readonly invariants: Readonly<Record<string, AnyInvariant>>;
}

/** A proof is about every moment that a clock can show. So the search uses the real clock, and also the first and the farthest moment of the checker (`FARTHEST_NOW` in src/check/symbolic-run.ts). */
const CLOCKS: readonly (number | undefined)[] = [undefined, 0, 4_000_000_000_000_000];

function tell(report: Report): void {
  process.send?.(report);
}

const [, , file = ''] = process.argv;
const [order]: Order[] = await once(process, 'message');
if (!order) throw new TypeError('no requests came');
const { app, schema, invariants }: AppExports = await import(pathToFileURL(file).href);
const actions = order.requests.flatMap(({ method, path, bodies }) => bodies.map((body) => new Action({ method, path }, body)));

/** The app itself. It names the route of each request first, so a route that never ends is known by its name. */
const target: RequestTarget = {
  request: (path, init, env) => {
    tell({ kind: 'started', route: `${init.method} ${path}` });
    return app.request(path, init, env);
  },
};

/** One search from an empty database. It gives the number of its requests, and of the states that it found. */
async function search(clock: number | undefined, depth: number): Promise<{ readonly requests: number; readonly states: number }> {
  if (clock !== undefined) mock.timers.enable({ apis: ['Date'], now: clock });
  try {
    // Only rewritten code reads a `ManualClock`.
    const found = await new StateExplorer(target, new SqliteDatabase(schema), invariants, new ManualClock()).explore(actions, depth);
    const at = clock === undefined ? '' : `, with the clock at ${new Date(clock).toISOString()}`;
    tell({ kind: 'broken', places: [...found.witnesses].map(([key, trace]) => [key.replace('|', ' / '), `${trace.map((action) => action.label).join(', then ')}${at}`]) });
    return { requests: found.transitions.length, states: found.states };
  } finally {
    mock.timers.reset();
  }
}

let sizes = CLOCKS.map(() => ({ requests: 0, states: 1, fresh: 1 }));
for (let depth = 1; depth <= order.depth; depth += 1) {
  // Each state that the last depth found gets every request, so the size of the next depth is known before it starts.
  const next = sizes.reduce((sum, { requests, fresh }) => sum + requests + fresh * actions.length, 0);
  if (depth > 1 && next > order.requestLimit) break;
  const deeper: typeof sizes = [];
  for (const [index, clock] of CLOCKS.entries()) {
    const { requests, states } = await search(clock, depth);
    deeper.push({ requests, states, fresh: states - (sizes[index]?.states ?? 0) });
  }
  sizes = deeper;
  tell({ kind: 'explored', depth, requests: sizes.reduce((sum, { requests }) => sum + requests, 0) });
}
tell({ kind: 'finished' });
process.disconnect?.();
