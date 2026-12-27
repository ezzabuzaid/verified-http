import { executions, refuse } from '../check/execution.ts';
import { declaring, destinationOf, orDefault } from './patterns.ts';
import { makeList } from './properties.ts';
import { Scope } from './scope.ts';
import { executeAll } from './statements.ts';
import { namesIn } from './tree.ts';
import type { FunctionExpression, FunctionTree } from './tree.ts';

/** A function of the app. It is a real function, so JavaScript and the store can call it too. */
export type AppFunction = (...values: unknown[]) => unknown;

const appFunctions = new WeakSet<object>();

/**
 * How many functions of the app can run inside each other. Each one takes room on the stack of the host, and a stack that is full ends the process or looks like an error of the app.
 * Measured on Node.js 26.15 with its usual stack, in new processes: 555 calls of one expression, and 153 calls with an `if`, a `for`, a `try` and a `switch` in each. So this keeps two thirds free.
 */
const DEEPEST_CALL = 50;

/** Whether an error says that the stack of the host is full. The interpreter needs more of it than the app would, so this is no error of the app. */
export function isFullStack(error: unknown): boolean {
  return error instanceof RangeError && error.message === 'Maximum call stack size exceeded';
}

/** The calls of the app that run now. */
class Calls {
  #depth = 0;

  run(work: () => unknown): unknown {
    const execution = executions.current();
    if (execution) execution.enter();
    else if (this.#depth > 0) refuse('code that belongs to no run of a handler calls a function of the app, and nothing counts its calls');
    if (this.#depth === DEEPEST_CALL) refuse(`the app called its functions more than ${DEEPEST_CALL} deep, as an endless recursion does`);
    this.#depth += 1;
    try {
      return work();
    } catch (error) {
      // One call can need more room than the measured ones, such as an expression inside hundreds of others. The outermost call has room again.
      if (this.#depth === 1 && isFullStack(error)) return refuse('the code of the app is nested too deep for the interpreter');
      throw error;
    } finally {
      this.#depth -= 1;
    }
  }
}

const calls = new Calls();

function bindParameters({ parameters, rest, line }: FunctionTree, values: readonly unknown[], scope: Scope): void {
  // Every parameter is there from the start, so a default that reads a later one fails as in JavaScript.
  const patterns = [...parameters.map(({ pattern }) => pattern), ...(rest ? [rest] : [])];
  for (const { name } of patterns.flatMap(namesIn)) scope.declare(name);
  const variable = declaring(scope);
  for (const [index, { pattern, whenMissing }] of parameters.entries()) destinationOf(pattern, scope, variable).write(orDefault(values[index], whenMissing, scope));
  if (rest) destinationOf(rest, scope, variable).write(makeList(values.slice(parameters.length), line));
}

/** @param outer the scope that the function was written in. The function sees its variables, and not a copy of their values. */
function call(tree: FunctionTree, outer: Scope | undefined, values: readonly unknown[]): unknown {
  return calls.run(() => {
    const parameters = new Scope(outer);
    bindParameters(tree, values, parameters);
    // The body has a scope of its own: a default sees no variable of the body.
    const completion = executeAll(tree.body.statements, new Scope(parameters));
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
  });
}

/** The function that a declaration gives. */
export function makeFunction(tree: FunctionTree, scope: Scope): AppFunction {
  const made: AppFunction = (...values) => call(tree, scope, values);
  appFunctions.add(made);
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

/** Calls the handler of a file and gives its result. An error of the app leaves it as `Thrown`. */
export function callFunction(tree: FunctionTree, values: readonly unknown[]): unknown {
  return call(tree, undefined, values);
}
