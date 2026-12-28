import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { Decisions, Execution, executions } from '../../src/check/execution.ts';
import { Refusal } from '../../src/check/refusal.ts';
import { Thrown } from '../../src/interpreter/completion.ts';
import { Context } from '../../src/interpreter/context.ts';
import { callFunction } from '../../src/interpreter/functions.ts';
import { OwnHandlers } from '../../src/interpreter/own-handlers.ts';
import { readHandler } from '../../src/interpreter/reader.ts';
import type { Smt } from '../../src/smt/smt.ts';

/** How a program ended. Of an error only its class and its words count. */
export type AsyncOutcome = { readonly returned: unknown } | { readonly threw: unknown };

const AsyncFunction = (async () => undefined).constructor as new (parameter: string, body: string) => (c: unknown) => Promise<unknown>;

function threw(value: unknown): AsyncOutcome {
  return { threw: value instanceof Error ? value.name : value };
}

/** The context that the real Hono gives a handler, with an empty map of values. */
async function realContext(): Promise<unknown> {
  let context: unknown;
  const app = new Hono().get('/', (c) => {
    context = c;
    return c.body(null);
  });
  await app.request('/');
  return context;
}

/** What Node.js itself makes of the body of an async function. The body has a real context of its own as `c`. */
export async function realOutcomeOf(body: string): Promise<AsyncOutcome> {
  // The file of an app is a module, and a module is strict.
  const program = new AsyncFunction('c', `'use strict';\n${body}`);
  const context = await realContext();
  try {
    return { returned: await program(context) };
  } catch (error) {
    return threw(error);
  }
}

/** What the interpreter makes of the same body, or its reason to refuse it. */
export function interpretedOutcomeOf(smt: Smt, body: string): AsyncOutcome | Refusal {
  const execution = new Execution(smt, new Decisions(), smt.int('now'));
  try {
    const handler = readHandler(`export default async function handler(c) {\n${body}\n}`, 'orders.ts');
    return { returned: executions.run(execution, () => callFunction(handler, [new Context({}, new OwnHandlers(undefined, undefined))])) };
  } catch (error) {
    if (error instanceof Refusal) return error;
    if (error instanceof Thrown) return threw(error.value);
    throw error;
  }
}

/** Runs a program both ways. A result of the interpreter must be the real one, whatever the test expects, and a refusal is given back. */
export async function assertNeverAnother(smt: Smt, body: string): Promise<{ readonly real: AsyncOutcome; readonly refusal: string | undefined }> {
  const real = await realOutcomeOf(body);
  const found = interpretedOutcomeOf(smt, body);
  if (found instanceof Refusal) return { real, refusal: found.message };
  assert.deepStrictEqual(found, real);
  return { real, refusal: undefined };
}
