import { censusSide } from '../census/census-side.ts';
import { groups } from '../census/groups.ts';
import { apart } from '../census/snippets/apart.ts';
import { labelApp, labelGroup, labelInterpretedApp } from './labels.ts';
import type { Part, UnknownLabels } from './labels.ts';
import { executor } from './side.ts';

// Runs one task of tasks.ts in a process of its own, and sends the labels to the program that asked.
const [, , frontEnd = '', kind = '', name = ''] = process.argv;

function label(): Promise<Part | UnknownLabels> {
  if (kind === 'app') return frontEnd === 'interpreter' ? labelInterpretedApp(name) : labelApp(executor, name);
  const group = name === 'apart' ? { name, snippets: [...apart.values()] } : groups.find((each) => each.name === name);
  if (!group) throw new TypeError(`the census has no group "${name}"`);
  return labelGroup(censusSide(frontEnd), group);
}

process.send?.(await label());
