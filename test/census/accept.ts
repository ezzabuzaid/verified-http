import type { Census } from './census.ts';
import { expectations } from './expectations.ts';
import { groups } from './groups.ts';

// Measures every group, one after the other as the tests do, and makes the measured outcomes the expected ones.
const measured = new Map<string, Census>();
for (const group of groups) measured.set(group.file, await group.census());
const answer = await expectations.accept(measured);
console.log(answer.describe());
// The solver keeps threads that never end.
process.exit(answer.exitCode);
