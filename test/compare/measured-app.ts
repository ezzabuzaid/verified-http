import type { FailedApp, ProvedLabels, UnknownLabels } from './labels.ts';
import { runPart } from './tasks.ts';

/** What both front ends say about one app. Each label of an app that a test pins or a program compares comes from here. */
export interface MeasuredApp {
  readonly executor: ProvedLabels | FailedApp;
  readonly interpreter: ProvedLabels | FailedApp;
  /** Why the interpreter follows no route of the app. */
  readonly reason: string | undefined;
}

/** The labels of the interpreter for the routes that the executor lists. An app that is unknown as a whole has no verdict at all when the executor cannot name a route either. */
function placed(read: ProvedLabels | UnknownLabels, executor: ProvedLabels | FailedApp): ProvedLabels | FailedApp {
  if (read.kind === 'app') return read;
  return executor.kind === 'app' ? { ...executor, labels: executor.labels.map(([place]) => [place, 'UNKNOWN']), requests: [] } : { kind: 'failed app', name: read.name };
}

/**
 * Proves an app with both front ends, each in a process of its own.
 * It fails when the interpreter knows other routes than Hono does, because a route that nobody lists has no verdict.
 */
export async function measureApp(file: string): Promise<MeasuredApp> {
  const [executor, read] = await Promise.all([runPart(['executor', 'app', file]), runPart(['interpreter', 'app', file])]);
  const interpreter = placed(read, executor);
  if (executor.kind === 'app' && interpreter.kind === 'app') {
    const [places, own] = [executor, interpreter].map(({ labels }) => new Set(labels.map(([place]) => place)));
    if (places?.symmetricDifference(own ?? new Set()).size !== 0) throw new Error(`the interpreter lists other routes of ${read.name} than Hono does: ${[...(own ?? [])].join('; ')} and ${[...(places ?? [])].join('; ')}`);
  }
  return { executor, interpreter, reason: read.kind === 'unknown app' ? read.reason : undefined };
}
