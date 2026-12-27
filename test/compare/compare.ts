import { glob } from 'node:fs/promises';
import { join } from 'node:path';
import { Differences } from './differences.ts';
import { censusTasks, runAll } from './tasks.ts';
import type { Task } from './tasks.ts';

// Compares two front ends on the example apps, on every app of the tests and on the whole census.
// Both are the executor today, because the interpreter reads no app yet. So the comparison proves the program and not the checker.
const root = join(import.meta.dirname, '../..');
const examples = ['shop', 'orders', 'sessions', 'tasks', 'ledger'].map((name) => `examples/${name}.ts`);
const apps = [...examples, ...(await Array.fromAsync(glob('test/apps/*.ts', { cwd: root }))).toSorted()];
const tasks: Task[] = [...apps.map((file): Task => ['executor', 'app', join(root, file)]), ...censusTasks('executor')];

const parts = await runAll([...tasks, ...tasks]);
const differences = new Differences(parts.slice(0, tasks.length), parts.slice(tasks.length));
console.log(differences.describe());
process.exitCode = differences.exitCode;
