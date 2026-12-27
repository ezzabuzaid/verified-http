import { censusSide } from '../census/census-side.ts';
import { groups } from '../census/groups.ts';
import { apart } from '../census/snippets/apart.ts';
import { labelApp, labelGroup } from './labels.ts';
import type { Part } from './labels.ts';
import { executor } from './side.ts';

// Runs one task of tasks.ts in a process of its own, and sends the labels to the program that asked.
const [, , frontEnd = '', kind = '', name = ''] = process.argv;

function label(): Promise<Part> {
  if (kind === 'app') {
    if (frontEnd !== 'executor') throw new TypeError(`only the executor reads an app, and not "${frontEnd}"`);
    return labelApp(executor, name);
  }
  const group = name === 'apart' ? { name, snippets: [...apart.values()] } : groups.find((each) => each.name === name);
  if (!group) throw new TypeError(`the census has no group "${name}"`);
  return labelGroup(censusSide(frontEnd), group);
}

process.send?.(await label());
