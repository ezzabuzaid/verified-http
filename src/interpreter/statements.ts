import type { Completion } from './completion.ts';
import { evaluate } from './expressions.ts';
import { Scope } from './scope.ts';
import type { FunctionTree, Statement } from './tree.ts';
import { truth } from './values.ts';

const NORMAL: Completion = { kind: 'normal' };

/** Runs statements in a scope that is theirs alone, until one of them does not end normally. */
function executeAll(statements: readonly Statement[], scope: Scope): Completion {
  // Every variable is there from the start of its block, so a read above the declaration does not find an outer variable of the same name.
  for (const statement of statements) {
    if (statement.kind === 'declaration') for (const { name } of statement.variables) scope.declare(name);
  }
  for (const statement of statements) {
    const completion = execute(statement, scope);
    if (completion.kind !== 'normal') return completion;
  }
  return NORMAL;
}

function execute(statement: Statement, scope: Scope): Completion {
  switch (statement.kind) {
    case 'declaration':
      for (const { name, initial } of statement.variables) scope.initialize(name, evaluate(initial, scope));
      return NORMAL;
    case 'return':
      return { kind: 'return', value: evaluate(statement.value, scope) };
    case 'block':
      return executeAll(statement.statements, new Scope(scope));
    case 'expression statement':
      evaluate(statement.expression, scope);
      return NORMAL;
    case 'if': {
      const branch = truth(evaluate(statement.condition, scope), statement.line) ? statement.whenTrue : statement.whenFalse;
      return branch ? execute(branch, scope) : NORMAL;
    }
  }
}

/** Calls a function of the app and gives its result. An error of the app leaves it as `Thrown`. */
export function callFunction({ parameters, body }: FunctionTree, values: readonly unknown[]): unknown {
  const scope = new Scope();
  for (const [index, { name }] of parameters.entries()) {
    scope.declare(name);
    scope.initialize(name, values[index]);
  }
  const completion = executeAll(body.statements, scope);
  switch (completion.kind) {
    case 'normal':
      return undefined;
    case 'return':
      return completion.value;
    case 'break':
    case 'continue':
      throw new TypeError(`the interpreter let a "${completion.kind}" leave its function`);
  }
}
