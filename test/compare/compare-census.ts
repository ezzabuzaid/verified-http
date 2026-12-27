import { Differences } from './differences.ts';
import { censusTasks, runAll } from './tasks.ts';

// Compares the executor, which is the first, with the interpreter, which is the second, on the whole census.
// The interpreter may be stricter while it is built, and it may follow what the executor refuses: the judge checks each result. It fails the comparison when it is SILENT, does not load or is not decided, or contradicts the executor.
const first = censusTasks('executor');
const parts = await runAll([...first, ...censusTasks('interpreter')]);
const differences = new Differences(parts.slice(0, first.length), parts.slice(first.length));
console.log(differences.describe());
process.exitCode = differences.looser.length + differences.contradicting.length === 0 ? 0 : 1;
