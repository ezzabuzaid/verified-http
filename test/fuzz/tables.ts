import { verdictOf } from '../interpreter/stores.ts';
import { runFuzzer } from './fuzz.ts';
import type { Outcome } from './fuzz.ts';
import { Random } from './random.ts';
import { RealTables } from './real-tables.ts';
import { TableReads } from './table-reads.ts';
import { TableTurns } from './table-turns.ts';

// Proves random handlers with the interpreter, and runs each one that is PROVED as real JavaScript on small SQLite databases. No run may break the invariant.

const realTables = new RealTables(new Random(0));

async function tryProgram(seed: number): Promise<Outcome> {
  const random = new Random(seed);
  const body = (seed % 2 === 0 ? new TableTurns(random) : new TableReads(random)).body();
  const [label = ''] = (await verdictOf(body)).toLowerCase().split(':');
  const broken = label === 'proved' ? await realTables.brokenOn(body) : undefined;
  return { label, difference: broken && `${body}\nPROVED, and a real run breaks the invariant on ${JSON.stringify(broken)}` };
}

await runFuzzer({ name: 'tables', count: 200, labels: ['proved', 'violated', 'unknown'], tryProgram });
