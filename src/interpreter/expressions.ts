import { refuse } from '../check/execution.ts';
import { SymbolicBoolean } from '../symbolic/symbolic-boolean.ts';
import { binary, binaryModel, isMissing, joined, unary, unaryModel } from './operators.ts';
import type { Scope } from './scope.ts';
import type { Expression, Logical, Name } from './tree.ts';
import { truth } from './values.ts';

function readName({ name, line }: Name, scope: Scope): unknown {
  const cell = scope.find(name);
  if (cell) return cell.read();
  if (name === 'undefined') return undefined;
  return refuse(`the interpreter does not know the name "${name}"${line.describe()}`);
}

/** A value that is known to be there, `undefined` too. */
interface Foreseen {
  readonly value: unknown;
}

/**
 * The value of an expression that JavaScript may not run on this path. Gives nothing when its evaluation could be seen:
 * when it would take a decision, throw, be refused, or add something that a proof must show.
 * A kind of expression that is not here is never quiet.
 */
function foresee(expression: Expression, scope: Scope): Foreseen | undefined {
  switch (expression.kind) {
    case 'literal':
      return { value: expression.value };
    case 'name': {
      const cell = scope.find(expression.name);
      if (cell) return cell.isReady ? { value: cell.read() } : undefined;
      return expression.name === 'undefined' ? { value: undefined } : undefined;
    }
    case 'unary': {
      const operand = foresee(expression.operand, scope);
      const model = operand && unaryModel(expression.operator, operand.value);
      return model?.isQuiet ? { value: model.compute() } : undefined;
    }
    case 'binary': {
      const left = foresee(expression.left, scope);
      const right = foresee(expression.right, scope);
      const model = left && right && binaryModel(expression.operator, left.value, right.value);
      return model?.isQuiet ? { value: model.compute() } : undefined;
    }
    case 'logical': {
      const left = foresee(expression.left, scope);
      return left?.value instanceof SymbolicBoolean ? foreseeJoined(expression, left.value, scope) : undefined;
    }
    case 'conditional':
      return undefined;
  }
}

/** `left && right` or `left || right` as one condition, when the right side can stand in it. */
function foreseeJoined({ operator, right }: Logical, left: SymbolicBoolean, scope: Scope): Foreseen | undefined {
  if (operator === '??') return undefined;
  const other = foresee(right, scope);
  const condition = other && joined(operator, left, other.value);
  return condition === undefined ? undefined : { value: condition };
}

function evaluateLogical(expression: Logical, scope: Scope): unknown {
  const { operator, left, right, line } = expression;
  const value = evaluate(left, scope);
  if (operator === '??') return isMissing(value, line) ? evaluate(right, scope) : value;
  const both = value instanceof SymbolicBoolean ? foreseeJoined(expression, value, scope) : undefined;
  if (both) return both.value;
  const holds = truth(value, line);
  if (holds === (operator === '&&')) return evaluate(right, scope);
  // On its path a decided condition is plain true or false, so nothing asks it again. Any other value stays what it is.
  return value instanceof SymbolicBoolean ? holds : value;
}

/** The value of an expression. Its parts run from left to right, as in JavaScript. */
export function evaluate(expression: Expression, scope: Scope): unknown {
  switch (expression.kind) {
    case 'literal':
      return expression.value;
    case 'name':
      return readName(expression, scope);
    case 'binary':
      return binary(expression.operator, evaluate(expression.left, scope), evaluate(expression.right, scope), expression.line);
    case 'logical':
      return evaluateLogical(expression, scope);
    case 'unary':
      return unary(expression.operator, evaluate(expression.operand, scope), expression.line);
    case 'conditional': {
      const branch = truth(evaluate(expression.condition, scope), expression.line) ? expression.whenTrue : expression.whenFalse;
      return evaluate(branch, scope);
    }
  }
}
