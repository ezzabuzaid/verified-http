import { refuse } from '../check/execution.ts';
import { AsyncFrame, calls, Frame } from './calls.ts';
import { Thrown } from './completion.ts';
import { declaring, destinationOf, orDefault } from './patterns.ts';
import { Pending } from './pending.ts';
import type { Result } from './pending.ts';
import { assertNotThenable, makeList } from './properties.ts';
import { Scope } from './scope.ts';
import { executeAll } from './statements.ts';
import { namesIn } from './tree.ts';
import type { FunctionExpression, FunctionTree } from './tree.ts';

/** A function of the app. It is a real function, so JavaScript and the store can call it too. */
export type AppFunction = (...values: unknown[]) => unknown;

/** Each function of the app, with the code that it runs. */
const appFunctions = new WeakMap<object, FunctionTree>();

function bindParameters({ parameters, rest, line }: FunctionTree, values: readonly unknown[], scope: Scope): void {
  // Every parameter is there from the start, so a default that reads a later one fails as in JavaScript.
  const patterns = [...parameters.map(({ pattern }) => pattern), ...(rest ? [rest] : [])];
  for (const { name } of patterns.flatMap(namesIn)) scope.declare(name);
  const variable = declaring(scope);
  for (const [index, { pattern, whenMissing }] of parameters.entries()) destinationOf(pattern, scope, variable).write(orDefault(values[index], whenMissing, scope));
  if (rest) destinationOf(rest, scope, variable).write(makeList(values.slice(parameters.length), line));
}

/**
 * Runs the parameters and the body of a function to the end.
 * @param outer the scope that the function was written in. The function sees its variables, and not a copy of their values.
 */
function run(tree: FunctionTree, outer: Scope | undefined, values: readonly unknown[], frame: Frame): unknown {
  return calls.run(frame, () => {
    try {
      const parameters = new Scope(outer);
      bindParameters(tree, values, parameters);
      // The body has a scope of its own: a default sees no variable of the body.
      const completion = executeAll(tree.body.statements, new Scope(parameters));
      frame.assertAllOpen(tree.line);
      switch (completion.kind) {
        case 'normal':
          return undefined;
        case 'return':
          return completion.value;
        case 'break':
        case 'continue':
          // JavaScript does not load such a file, and the parser of TypeScript does not say so.
          return refuse(`a "${[completion.kind, completion.label].filter(Boolean).join(' ')}" stands in nothing that it can end${tree.line.describe()}`);
      }
    } catch (error) {
      if (error instanceof Thrown) frame.assertAllOpen(tree.line);
      throw error;
    }
  });
}

/** What the promise of an async function takes: a value, the result of another promise, or an error of the app. An error in a parameter counts too. */
function resultOf(tree: FunctionTree, outer: Scope | undefined, values: readonly unknown[], frame: AsyncFrame): Result {
  let value: unknown;
  try {
    value = run(tree, outer, values, frame);
  } catch (error) {
    if (error instanceof Thrown) return error;
    throw error;
  }
  if (value instanceof Pending) return value.result;
  assertNotThenable(value, tree.line);
  return { value };
}

function start(tree: FunctionTree, outer: Scope | undefined, values: readonly unknown[]): Pending {
  const frame = new AsyncFrame();
  return frame.end(resultOf(tree, outer, values, frame));
}

function call(tree: FunctionTree, outer: Scope, values: readonly unknown[]): unknown {
  if (!tree.isAsync) return run(tree, outer, values, new Frame());
  calls.startWork('calls an async function', tree.line);
  const pending = start(tree, outer, values);
  calls.current?.add(pending);
  return pending;
}

/** The function that a declaration gives. */
export function makeFunction(tree: FunctionTree, scope: Scope): AppFunction {
  const made: AppFunction = (...values) => call(tree, scope, values);
  appFunctions.set(made, tree);
  return made;
}

/** The function that an arrow or a function expression gives. An expression with a name sees itself by that name, as a constant. */
export function makeFunctionOf({ name, function: tree }: FunctionExpression, scope: Scope): AppFunction {
  if (name === undefined) return makeFunction(tree, scope);
  const own = new Scope(scope);
  own.declare(name, true);
  const made = makeFunction(tree, own);
  own.initialize(name, made);
  return made;
}

export function isAppFunction(value: unknown): value is AppFunction {
  return typeof value === 'function' && appFunctions.has(value);
}

/** The code of a function of the app. Gives nothing for every other value. */
export function treeOf(value: unknown): FunctionTree | undefined {
  return typeof value === 'function' ? appFunctions.get(value) : undefined;
}

/** Calls the handler of a file and gives its result, as the host that awaits it sees it. An error of the app leaves it as `Thrown`. */
export function callFunction(tree: FunctionTree, values: readonly unknown[]): unknown {
  return start(tree, undefined, values).open();
}
