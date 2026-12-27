import { takeCensus } from './census.ts';
import { SnippetLoader } from './snippet-loader.ts';
import { apart } from './snippets/apart.ts';

// Judges one snippet of snippets/apart.ts, named by the first argument, in a process of its own.
const snippet = apart.get(process.argv[2] ?? '');
if (!snippet) throw new TypeError(`no snippet apart has the name ${process.argv[2]}`);
using loader = new SnippetLoader();
const census = await takeCensus([snippet], loader);
console.log(census.describe());
