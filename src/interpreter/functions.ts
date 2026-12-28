import { refuse } from '../check/execution.ts';
import { AsyncFrame, calls, Frame } from './calls.ts';
import type { Role } from './calls.ts';
import { Thrown } from './completion.ts';
import { declaring, destinationOf, orDefault } from './patterns.ts';
import { Pending } from './pending.ts';
import type { Result } from './pending.ts';
import { assertNotThenable, makeList } from './properties.ts';
import { Scope } from './scope.ts';
import { executeAll } from './statements.ts';
import { namesIn } from './tree.ts';
import type { FunctionExpression, FunctionTree, ReadFunction } from './tree.ts';

/** A function of the app. It is a real function, so JavaScript and the store can call it too. */
export type AppFunction = (...values: unknown[]) => unknown;

/** The code of a function, and the scope that it was written in. */
interface Closure {
  readonly tree: FunctionTree;
  readonly scope: Scope;
}

/** Each function of the app, with what it runs. */
const appFunctions = new WeakMap<object, Closure>();

/** The function as the reader knows it. One that it could not read is refused here, because the code needs it now. */
export function assertRead(tree: FunctionTree): ReadFunction {
  return tree.kind === 'unread' ? refuse(tree.reason) : tree;
}

function bindParameters({ parameters, rest, assigned, line }: ReadFunction, values: readonly unknown[], scope: Scope): void {
  // Every parameter is there from the start, so a default that reads a later one fails as in JavaScript.
  const patterns = [...parameters.map(({ pattern }) => pattern), ...(rest ? [rest] : [])];
  for (const each of patterns.flatMap(namesIn)) scope.declare(each.name, each.line, assigned.has(each.name) ? 'variable' : 'never assigned');
  const variable = declaring(scope);
  for (const [index, { pattern, whenMissing }] of parameters.entries()) destinationOf(pattern, scope, variable).write(orDefault(values[index], whenMissing, scope));
  if (rest) destinationOf(rest, scope, variable).write(makeList(values.slice(parameters.length), line));
}

/**
 * Runs the parameters and the body of a function to the end.
 * @param outer the scope that the function was written in. The function sees its variables, and not a copy of their values.
 */
function run(code: FunctionTree, outer: Scope | undefined, values: readonly unknown[], frame: Frame): unknown {
  const tree = assertRead(code);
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
  }, tree.line);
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

function start(tree: FunctionTree, outer: Scope | undefined, values: readonly unknown[], role?: Role): Pending {
  const frame = new AsyncFrame(role);
  return frame.end(resultOf(tree, outer, values, frame));
}

/** @param role what Hono calls the function for. Nothing when the app itself calls it. */
function call(code: FunctionTree, outer: Scope, values: readonly unknown[], role?: Role): unknown {
  const tree = assertRead(code);
  if (!tree.isAsync) return run(tree, outer, values, new Frame(role));
  calls.startWork('calls an async function', tree.line);
  const pending = start(tree, outer, values, role);
  calls.current?.add(pending);
  return pending;
}

/** The function that a declaration gives. */
export function makeFunction(tree: FunctionTree, scope: Scope): AppFunction {
  const made: AppFunction = (...values) => call(tree, scope, values);
  appFunctions.set(made, { tree, scope });
  return made;
}

/** The function that an arrow or a function expression gives. An expression with a name sees itself by that name, as a constant. */
export function makeFunctionOf({ name, function: tree }: FunctionExpression, scope: Scope): AppFunction {
  if (name === undefined) return makeFunction(tree, scope);
  const own = new Scope(scope);
  own.declare(name, tree.line, 'constant');
  const made = makeFunction(tree, own);
  own.initialize(name, made);
  return made;
}

export function isAppFunction(value: unknown): value is AppFunction {
  return typeof value === 'function' && appFunctions.has(value);
}

/** The code of a function of the app. Gives nothing for every other value. */
export function treeOf(value: unknown): FunctionTree | undefined {
  return typeof value === 'function' ? appFunctions.get(value)?.tree : undefined;
}

function closureOf(handler: AppFunction): Closure {
  const closure = appFunctions.get(handler);
  if (!closure) throw new TypeError('the interpreter calls a handler that is no function of the app');
  return closure;
}

/**
 * Calls a function of the app as the host calls a handler, and gives its result as the host that awaits it sees it. An error of the app leaves it as `Thrown`.
 * A handler that is not async has the same result: the host awaits what it gives.
 */
export function callHandler(handler: AppFunction, values: readonly unknown[], role: Role = 'handler'): unknown {
  const { tree, scope } = closureOf(handler);
  return start(tree, scope, values, role).open();
}

/** Calls a function of the app for a function that runs now, as `c.notFound()` does. The one that runs gets what the function gives: the promise of an async one. */
export function callInside(handler: AppFunction, values: readonly unknown[], role: Role): unknown {
  const { tree, scope } = closureOf(handler);
  return call(tree, scope, values, role);
}

/** Calls the handler of a file and gives its result, as the host that awaits it sees it. An error of the app leaves it as `Thrown`. */
export function callFunction(tree: FunctionTree, values: readonly unknown[]): unknown {
  return start(tree, undefined, values).open();
}
