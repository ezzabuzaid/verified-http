import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { groups } from '../census/groups.ts';
import type { Part } from './labels.ts';

/** One app or one group of the census, for one front end. The interpreter reads no app yet. */
export type Task =
  | readonly [frontEnd: 'executor', kind: 'app', file: string]
  | readonly [frontEnd: 'executor' | 'interpreter', kind: 'group', name: string];

/** The whole census: each group, and the snippets that never run together with the others. */
export function censusTasks(frontEnd: 'executor' | 'interpreter'): Task[] {
  return [...groups.map((group) => group.name), 'apart'].map((name): Task => [frontEnd, 'group', name]);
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
export async function runAll(tasks: readonly Task[]): Promise<Part[]> {
  const parts: Part[] = [];
  const waiting = tasks.entries();
  const work = async (): Promise<void> => {
    for (const [index, task] of waiting) parts[index] = await run(task);
  };
  await Promise.all(Array.from({ length: 4 }, work));
  return parts;
}
