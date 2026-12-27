import assert from 'node:assert/strict';
import { Decisions, Execution, executions } from '../../src/check/execution.ts';
import { Thrown } from '../../src/interpreter/completion.ts';
import { callFunction } from '../../src/interpreter/functions.ts';
import { readHandler } from '../../src/interpreter/reader.ts';
import { startSmt } from '../../src/smt/smt.ts';

/** How code ended: with a value, or with an error. Of an error of JavaScript itself only the class counts, because its words are no part of the language. */
type Outcome = { readonly returned: unknown } | { readonly threw: unknown };

function outcomeOf(run: () => unknown): Outcome {
  try {
    return { returned: run() };
  } catch (error) {
    // A refusal is no outcome of the app, so it fails the test.
    if (!(error instanceof Thrown)) throw error;
    return threw(error.value);
  }
}

function threw(value: unknown): Outcome {
  return { threw: value instanceof Error ? value.name : value };
}

function javaScriptOutcomeOf(body: string, values: readonly unknown[]): Outcome {
  // The file of an app is a module, and a module is strict.
  const javaScript = new Function('v', 'w', `'use strict';\n${body}`);
  try {
    return { returned: javaScript(...values) };
  } catch (error) {
    return threw(error);
  }
}

/**
 * Runs the same text as JavaScript and through the interpreter, in a run of its own, and compares the two ends.
 * @param inputs makes the values of `v` and `w`, once for each side
 */
export async function assertLikeJavaScript(body: string, inputs: () => readonly unknown[] = () => []): Promise<void> {
  const smt = await startSmt();
  const handler = readHandler(`export default async function handler(v: any, w: any) {\n${body}\n}`, 'orders.ts');
  const execution = new Execution(smt, new Decisions(), smt.int('now'));

  const found = executions.run(execution, () => outcomeOf(() => callFunction(handler, inputs())));

  assert.deepStrictEqual(found, javaScriptOutcomeOf(body, inputs()));
}
