import type { Census } from './census.ts';
import { censusSide } from './census-side.ts';
import { groups } from './groups.ts';

// Measures every group, one after the other as the tests do, and makes the measured outcomes the expected ones.
// The first argument names the side. Without it the side is the executor.
const side = censusSide(process.argv[2] ?? 'executor');
const measured = new Map<string, Census>();
for (const group of groups) measured.set(group.file, await group.census(side));
const answer = await side.expectations.accept(measured);
console.log(answer.describe());
process.exitCode = answer.exitCode;
