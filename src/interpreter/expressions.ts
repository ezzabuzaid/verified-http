import { refuse } from '../check/execution.ts';
import type { Scope } from './scope.ts';
import type { Expression, Name } from './tree.ts';

function readName({ name, line }: Name, scope: Scope): unknown {
  const cell = scope.find(name);
  if (cell) return cell.read();
  if (name === 'undefined') return undefined;
  return refuse(`the interpreter does not know the name "${name}"${line.describe()}`);
}

/** The value of an expression. */
export function evaluate(expression: Expression, scope: Scope): unknown {
  switch (expression.kind) {
    case 'literal':
      return expression.value;
    case 'name':
      return readName(expression, scope);
  }
}
