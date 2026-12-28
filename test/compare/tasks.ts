import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { groups } from '../census/groups.ts';
import type { FailedApp, Part, ProvedLabels, UnknownLabels } from './labels.ts';

type FrontEndName = 'executor' | 'interpreter';
type ExecutorAppTask = readonly [frontEnd: 'executor', kind: 'app', file: string];
type InterpreterAppTask = readonly [frontEnd: 'interpreter', kind: 'app', file: string];
type GroupTask = readonly [frontEnd: FrontEndName, kind: 'group', name: string];

/** One app or one group of the census, for one front end. An app of the interpreter is not here, because the interpreter cannot name the routes of an app that it does not follow: see measured-app.ts. */
export type Task = ExecutorAppTask | GroupTask;

/** The whole census: each group, and the snippets that never run together with the others. */
export function censusTasks(frontEnd: FrontEndName): Task[] {
  return [...groups.map((group) => group.name), 'apart'].map((name): Task => [frontEnd, 'group', name]);
}

/**
 * Runs one task in a process of its own. The module of an app can go on working after its check, such as with a timer or a worker, and would disturb the next one.
 * What the app prints is shown only when the process fails.
 */
export async function runPart(task: ExecutorAppTask): Promise<ProvedLabels | FailedApp>;
export async function runPart(task: InterpreterAppTask): Promise<ProvedLabels | UnknownLabels>;
export async function runPart(task: Task): Promise<Part>;
export async function runPart(task: Task | InterpreterAppTask): Promise<Part | UnknownLabels> {
  const child = fork(join(import.meta.dirname, 'compare-part.ts'), task, { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  const printed = child.stderr ? text(child.stderr) : '';
  const { promise: failed, reject } = Promise.withResolvers<never>();
  child.once('exit', async (code, signal) => {
    if (code !== 0) reject(new Error(`${task.join(' ')} ended with ${signal ?? `the code ${code}`}:\n${await printed}`));
  });
  const [part]: (Part | UnknownLabels)[] = await Promise.race([once(child, 'message'), failed]);
  if (!part) throw new TypeError(`${task.join(' ')} sent nothing`);
  return part;
}

/** Does the work for each item, for four of them at a time, and gives the results in the order of the items. */
export async function fourAtATime<Item, Result>(items: readonly Item[], work: (item: Item) => Promise<Result>): Promise<Result[]> {
  const results: Result[] = [];
  const waiting = items.entries();
  const worker = async (): Promise<void> => {
    for (const [index, item] of waiting) results[index] = await work(item);
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  return results;
}

/** Runs all the tasks, and gives the results in the order of the tasks. */
export function runAll(tasks: readonly Task[]): Promise<Part[]> {
  return fourAtATime(tasks, (task) => runPart(task));
}
