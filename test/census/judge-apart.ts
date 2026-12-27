import { takeCensus } from './census.ts';
import { apart } from './snippets/apart.ts';

// Judges one snippet of snippets/apart.ts, named by the first argument, in a process of its own.
const snippet = apart.get(process.argv[2] ?? '');
if (!snippet) throw new TypeError(`no snippet apart has the name ${process.argv[2]}`);
const census = await takeCensus([snippet]);
console.log(census.describe());
// The solver keeps threads that never end.
process.exit(0);
