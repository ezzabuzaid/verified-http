import { takeCensus } from './census.ts';
import { censusSide } from './census-side.ts';
import { apart } from './snippets/apart.ts';

// Judges one snippet of snippets/apart.ts for one side, in a process of its own. The arguments are the name of the snippet and the side.
const [, , name = '', side = 'executor'] = process.argv;
const snippet = apart.get(name);
if (!snippet) throw new TypeError(`no snippet apart has the name "${name}"`);
using loader = censusSide(side).loader();
const census = await takeCensus([snippet], loader);
console.log(census.describe());
