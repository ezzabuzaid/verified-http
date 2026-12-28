import { join } from 'node:path';
import { Decisions, Execution, executions } from '../../src/check/execution.ts';
import { callHandler } from '../../src/interpreter/functions.ts';
import { moduleState } from '../../src/interpreter/module-state.ts';
import type { StateItem } from '../../src/interpreter/module-state.ts';
import { loadApp } from '../../src/interpreter/modules.ts';
import type { App } from '../../src/interpreter/modules.ts';
import type { Smt } from '../../src/smt/smt.ts';
import { followPaths } from './paths.ts';
import { TextFiles } from './text-files.ts';

type RealModule = Readonly<Record<string, (...values: unknown[]) => unknown>>;

/** The main file of an app in the folder `apps`. */
export function mainOf(app: string): string {
  return join(import.meta.dirname, 'apps', app, 'main.ts');
}

/** The same file as Node.js runs it. */
export async function realModule(app: string): Promise<RealModule> {
  return await import(mainOf(app));
}

/** Loads an app whose files stand in a test. `main.ts` is the first one. */
export function loadTexts(files: Readonly<Record<string, string>>): Promise<App> {
  const texts = new TextFiles(files);
  return loadApp(texts.main, texts);
}

/** What a handler gives in one run. A refusal, or an error of the app as `Thrown`, leaves it. */
export function runHandler(smt: Smt, app: App, name: string, values: readonly unknown[] = []): unknown {
  return executions.run(new Execution(smt, new Decisions(), smt.int('now')), () => callHandler(app.handler(name), values));
}

/** One path through a handler, and what it did with the state of the modules. */
export interface StatePath {
  readonly ending: string;
  readonly reads: readonly string[];
  readonly writes: readonly string[];
}

export function statePathsOf(smt: Smt, app: App, name: string, values: readonly unknown[] = []): StatePath[] {
  const describeAll = (items: ReadonlySet<StateItem>): string[] => [...items].map((item) => item.describe());
  return followPaths(smt, () => callHandler(app.handler(name), values)).map(({ path, execution }) => {
    const { reads, writes } = moduleState.accessOf(execution);
    return { ending: path.ending, reads: describeAll(reads), writes: describeAll(writes) };
  });
}
