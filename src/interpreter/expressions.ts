import { refuse } from '../check/execution.ts';
import { SymbolicBoolean } from '../symbolic/symbolic-boolean.ts';
import { isAppFunction, makeFunctionOf } from './functions.ts';
import { callValue, construct, globalOf, methodOf } from './natives.ts';
import type { Method } from './natives.ts';
import { binary, binaryModel, isMissing, joined, unary, unaryModel } from './operators.ts';
import { assigning, destinationOf } from './patterns.ts';
import type { Destination } from './patterns.ts';
import { deleteProperty, elementsOf, entriesOf, foreseeProperty, hasProperty, makeList, makeObject, propertyName, readProperty, writeProperty } from './properties.ts';
import type { Scope } from './scope.ts';
import type { Call, Chain, Expression, Line, Logical, LogicalAssignment, LogicalOperator, Member, Name, New, Property, Spread, Template, Update } from './tree.ts';
import { truth } from './values.ts';

/**
 * A variable or a property that is read or written: the reference of the ECMAScript specification.
 * Its object and its name were evaluated once, when the place was made. A read or a write does not evaluate them again.
 */
interface Place extends Destination {
  read(): unknown;
}

/** The place that a name or a property stands for. The object and the name in it run now. */
export function placeOf(target: Name | Member, scope: Scope): Place {
  if (target.kind === 'name') return scope.find(target.name) ?? unknownName(target);
  const object = evaluate(target.object, scope);
  const name = evaluate(target.name, scope);
  return {
    read: () => readProperty(object, name, target.line),
    write: (value) => writeProperty(object, name, value, target.line),
  };
}

function unknownName({ name, line }: Name): never {
  return refuse(`the interpreter does not know the name "${name}"${line.describe()}`);
}

function readName(name: Name, scope: Scope): unknown {
  const cell = scope.find(name.name);
  if (cell) return cell.read();
  if (name.name === 'undefined') return undefined;
  const global = globalOf(name.name);
  return global ? global.value : unknownName(name);
}

/** A value that is known to be there, `undefined` too. */
interface Foreseen {
  readonly value: unknown;
}

/**
 * The value of an expression that JavaScript may not run on this path. Gives nothing when its evaluation could be seen:
 * when it would take a decision, throw, be refused, change something, or add something that a proof must show.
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
    case 'member': {
      const object = foresee(expression.object, scope);
      const name = object && foresee(expression.name, scope);
      return name && foreseeProperty(object.value, name.value);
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
    case 'list':
    case 'object':
    case 'call':
    case 'new':
    case 'present':
    case 'chain':
    case 'template':
    case 'function':
    case 'assignment':
    case 'compound assignment':
    case 'logical assignment':
    case 'update':
    case 'sequence':
    case 'delete':
    case 'in':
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

/** What the left side of a logical operator says: the right side runs, or the left side gives the result. */
type LeftSide = { readonly goesOn: true } | { readonly goesOn: false; readonly value: unknown };

/** Takes a decision when the left side is an unknown condition. */
function askLeftSide(operator: LogicalOperator, value: unknown, { line }: Logical | LogicalAssignment): LeftSide {
  if (operator === '??') return isMissing(value, line) ? { goesOn: true } : { goesOn: false, value };
  const holds = truth(value, line);
  if (holds === (operator === '&&')) return { goesOn: true };
  // On its path a decided condition is plain true or false, so nothing asks it again. Any other value stays what it is.
  return { goesOn: false, value: value instanceof SymbolicBoolean ? holds : value };
}

function evaluateLogical(expression: Logical, scope: Scope): unknown {
  const value = evaluate(expression.left, scope);
  const both = value instanceof SymbolicBoolean ? foreseeJoined(expression, value, scope) : undefined;
  if (both) return both.value;
  const left = askLeftSide(expression.operator, value, expression);
  return left.goesOn ? evaluate(expression.right, scope) : left.value;
}

function evaluateLogicalAssignment(expression: LogicalAssignment, scope: Scope): unknown {
  const place = placeOf(expression.target, scope);
  const old = askLeftSide(expression.operator, place.read(), expression);
  if (!old.goesOn) return old.value;
  const value = evaluate(expression.value, scope);
  place.write(value);
  return value;
}

function evaluateUpdate({ operator, gives, target, line }: Update, scope: Scope): unknown {
  const place = placeOf(target, scope);
  // JavaScript makes a number of the old value first, so `a++` gives 5 for the text '5'.
  const old = unary('+', place.read(), line);
  const value = binary(operator, old, 1, line);
  place.write(value);
  return gives === 'new' ? value : old;
}

/** The elements of a list or the arguments of a call, from left to right. */
function* valuesOf(parts: readonly (Expression | Spread)[], scope: Scope): Generator<unknown> {
  for (const part of parts) {
    if (part.kind === 'spread') yield* elementsOf(evaluate(part.value, scope), part.line);
    else yield evaluate(part, scope);
  }
}

function* entriesIn(parts: readonly (Property | Spread)[], scope: Scope): Generator<readonly [string, unknown]> {
  for (const part of parts) {
    if (part.kind === 'spread') yield* entriesOf(evaluate(part.value, scope), part.line);
    else yield [propertyName(evaluate(part.name, scope), part.line), evaluate(part.value, scope)];
  }
}

/** The function of a call as a reason names it: `orders.list`. */
function describeCallee(callee: Expression): string {
  if (callee.kind === 'name') return callee.name;
  if (callee.kind === 'call') return `${describeCallee(callee.callee)}(…)`;
  if (callee.kind !== 'member') return '(…)';
  const object = describeCallee(callee.object);
  return callee.name.kind === 'literal' ? `${object}.${String(callee.name.value)}` : `${object}[…]`;
}

/** What a call calls: a function that the app has as a value, with the object in front of it, or a method of JavaScript. */
type Callee = { readonly kind: 'value'; readonly called: unknown; readonly receiver: unknown } | { readonly kind: 'method'; readonly method: Method };

function calleeOf(callee: Expression, scope: Scope): Callee {
  if (callee.kind === 'present') {
    const found = calleeOf(callee.value, scope);
    if (found.kind === 'value') endWhenMissing(found.called, callee.line);
    return found;
  }
  if (callee.kind !== 'member') return { kind: 'value', called: evaluate(callee, scope), receiver: undefined };
  const receiver = evaluate(callee.object, scope);
  const name = evaluate(callee.name, scope);
  const method = methodOf(receiver, name);
  return method ? { kind: 'method', method } : { kind: 'value', called: readProperty(receiver, name, callee.line), receiver };
}

function evaluateCall({ callee, values, line }: Call, scope: Scope): unknown {
  const found = calleeOf(callee, scope);
  const given = makeList(valuesOf(values, scope), line);
  if (found.kind === 'method') return found.method(given, line);
  if (isAppFunction(found.called)) return found.called(...given);
  const result = callValue(found.called, found.receiver, given, line);
  return result ? result.value : refuse(`the interpreter does not call "${describeCallee(callee)}", which is no function of the app${line.describe()}`);
}

function evaluateNew({ callee, values, line }: New, scope: Scope): unknown {
  const called = evaluate(callee, scope);
  const made = construct(called, makeList(valuesOf(values, scope), line), line);
  return made ? made.value : refuse(`the interpreter does not make a new "${describeCallee(callee)}"${line.describe()}`);
}

/** Ends the nearest optional chain. It is no `Thrown`, so no code of the app sees it. */
class ChainEnded {}

function endWhenMissing(value: unknown, line: Line): void {
  if (isMissing(value, line, '?.')) throw new ChainEnded();
}

function evaluateChain({ links }: Chain, scope: Scope): unknown {
  try {
    return evaluate(links, scope);
  } catch (error) {
    if (error instanceof ChainEnded) return undefined;
    throw error;
  }
}

/** Each value becomes a text before the next one runs, as in JavaScript. */
function evaluateTemplate({ start, parts, line }: Template, scope: Scope): unknown {
  let text: unknown = start;
  for (const part of parts) {
    text = binary('+', text, evaluate(part.value, scope), line);
    text = binary('+', text, part.text, line);
  }
  return text;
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
    case 'list':
      return makeList(valuesOf(expression.elements, scope), expression.line);
    case 'object':
      return makeObject(entriesIn(expression.parts, scope));
    case 'member':
      return readProperty(evaluate(expression.object, scope), evaluate(expression.name, scope), expression.line);
    case 'call':
      return evaluateCall(expression, scope);
    case 'new':
      return evaluateNew(expression, scope);
    case 'present': {
      const value = evaluate(expression.value, scope);
      endWhenMissing(value, expression.line);
      return value;
    }
    case 'chain':
      return evaluateChain(expression, scope);
    case 'template':
      return evaluateTemplate(expression, scope);
    case 'function':
      return makeFunctionOf(expression, scope);
    case 'assignment': {
      const destination = destinationOf(expression.target, scope, assigning(scope));
      const value = evaluate(expression.value, scope);
      destination.write(value);
      return value;
    }
    case 'compound assignment': {
      const place = placeOf(expression.target, scope);
      const old = place.read();
      const value = binary(expression.operator, old, evaluate(expression.value, scope), expression.line);
      place.write(value);
      return value;
    }
    case 'logical assignment':
      return evaluateLogicalAssignment(expression, scope);
    case 'update':
      return evaluateUpdate(expression, scope);
    case 'sequence':
      evaluate(expression.first, scope);
      return evaluate(expression.second, scope);
    case 'delete':
      return deleteProperty(evaluate(expression.target.object, scope), evaluate(expression.target.name, scope), expression.line);
    case 'in': {
      const name = evaluate(expression.name, scope);
      return hasProperty(evaluate(expression.object, scope), name, expression.line);
    }
  }
}
