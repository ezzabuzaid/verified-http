import { Differences } from './differences.ts';
import { censusTasks, runAll } from './tasks.ts';

// Compares the executor, which is the first, with the interpreter, which is the second, on the whole census.
// The interpreter may be stricter while it is built. It fails the comparison when it lets something pass that the executor does not, or contradicts it.
const first = censusTasks('executor');
const parts = await runAll([...first, ...censusTasks('interpreter')]);
const differences = new Differences(parts.slice(0, first.length), parts.slice(first.length));
console.log(differences.describe());
process.exitCode = differences.looser.length + differences.contradicting.length === 0 ? 0 : 1;
