import { fork } from 'node:child_process';
import { once } from 'node:events';
import { glob } from 'node:fs/promises';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { groups } from '../census/groups.ts';
import { Differences } from './differences.ts';
import type { Part } from './labels.ts';

type Task = readonly [side: 'first' | 'second', kind: 'app' | 'group', name: string];

// Compares two front ends on the example apps, on every app of the tests and on the whole census. compare-part.ts names the two.
const root = join(import.meta.dirname, '../..');
const examples = ['shop', 'orders', 'sessions', 'tasks', 'ledger'].map((name) => `examples/${name}.ts`);
const apps = [...examples, ...(await Array.fromAsync(glob('test/apps/*.ts', { cwd: root }))).toSorted()];
const names = [...groups.map((group) => group.name), 'apart'];

function tasksOf(side: 'first' | 'second'): Task[] {
  return [...apps.map((file): Task => [side, 'app', join(root, file)]), ...names.map((name): Task => [side, 'group', name])];
}

/**
 * Runs one task in a process of its own. The module of an app can go on working after its check, such as with a timer or a worker, and would disturb the next one.
 * What the app prints is shown only when the process fails.
 */
async function run(task: Task): Promise<Part> {
  const child = fork(join(import.meta.dirname, 'compare-part.ts'), task, { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  const printed = child.stderr ? text(child.stderr) : '';
  const { promise: failed, reject } = Promise.withResolvers<never>();
  child.once('exit', async (code, signal) => {
    if (code !== 0) reject(new Error(`${task.join(' ')} ended with ${signal ?? `the code ${code}`}:\n${await printed}`));
  });
  const [part]: Part[] = await Promise.race([once(child, 'message'), failed]);
  if (!part) throw new TypeError(`${task.join(' ')} sent nothing`);
  return part;
}

/** Runs all the tasks, four at a time, and gives the results in the order of the tasks. */
async function runAll(tasks: readonly Task[]): Promise<Part[]> {
  const parts: Part[] = [];
  const waiting = tasks.entries();
  const work = async (): Promise<void> => {
    for (const [index, task] of waiting) parts[index] = await run(task);
  };
  await Promise.all(Array.from({ length: 4 }, work));
  return parts;
}

const first = tasksOf('first');
const parts = await runAll([...first, ...tasksOf('second')]);
const differences = new Differences(parts.slice(0, first.length), parts.slice(first.length));
console.log(differences.describe());
process.exitCode = differences.exitCode;
