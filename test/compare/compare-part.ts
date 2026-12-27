import { groups } from '../census/groups.ts';
import { apart } from '../census/snippets/apart.ts';
import { labelApp, labelGroup } from './labels.ts';
import type { Part } from './labels.ts';
import { executor } from './side.ts';
import type { Side } from './side.ts';

// Runs one app or one group of the census through one front end, in a process of its own, and sends the labels to compare.ts.
// Both sides are the executor today, so the comparison proves the program and not the checker.
const sides: ReadonlyMap<string, Side> = new Map([
  ['first', executor],
  ['second', executor],
]);

const [, , place = '', kind = '', name = ''] = process.argv;

function label(side: Side): Promise<Part> {
  if (kind === 'app') return labelApp(side, name);
  const group = name === 'apart' ? { name, snippets: [...apart.values()] } : groups.find((each) => each.name === name);
  if (!group) throw new TypeError(`the census has no group "${name}"`);
  return labelGroup(side, group);
}

const side = sides.get(place);
if (!side) throw new TypeError(`a comparison has a first and a second side, and no side "${place}"`);
process.send?.(await label(side));
