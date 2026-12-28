import { isList, outsideOf } from '../check/contents.ts';
import { refuse } from '../check/execution.ts';
import { asSymbolic } from '../symbolic/symbolic.ts';
import { SymbolicBoolean } from '../symbolic/symbolic-boolean.ts';
import { calls } from './calls.ts';
import { Thrown } from './completion.ts';
import { isAppFunction, makeFunctionOf } from './functions.ts';
import { Foreign, outsideGlobal } from './library.ts';
import { isInstance } from './instance-of.ts';
import { callValue, construct, globalOf, methodOf } from './natives.ts';
import type { Method } from './natives.ts';
import { binary, binaryModel, isMissing, joined, unary, unaryModel } from './operators.ts';
import { assigning, destinationOf } from './patterns.ts';
import type { Destination } from './patterns.ts';
import { holdsPending, Pending } from './pending.ts';
import { assertNotThenable, deleteProperty, elementsOf, entriesOf, foreseeProperty, hasProperty, makeList, makeObject, propertyName, readProperty, writeProperty } from './properties.ts';
import { RequestValues } from './request-values.ts';
import { rightSideFrame } from './row-frames.ts';
import { Rows } from './rows.ts';
import type { Scope } from './scope.ts';
import type { Await, Call, Chain, Expression, Line, Logical, LogicalAssignment, LogicalOperator, Member, Name, New, Property, Spread, Template, Update } from './tree.ts';
import { kindOf, truth } from './values.ts';

/**
 * A variable or a property that is read or written: the reference of the ECMAScript specification.
 * Its object and its name were evaluated once, when the place was made. A read or a write does not evaluate them again.
 */
interface Place extends Destination {
  read(): unknown;
}

/** The place that a name or a property stands for. The object and the name in it run now. */
export function placeOf(target: Name | Member, scope: Scope): Place {
  if (target.kind === 'name') {
    const cell = scope.find(target.name) ?? unknownName(target);
    return { read: () => cell.read(), write: (value) => cell.write(value, target.line) };
  }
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
  if (isPromiseClass(name, scope)) return refuse(`the interpreter does not follow "Promise" as a value${name.line.describe()}`);
  const global = globalOf(name.name);
  return global ? global.value : (outsideGlobal(name.name) ?? unknownName(name));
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
  const foreseen = foreseeAny(expression, scope);
  // The evaluation decides what the code may do with one.
  return foreseen?.value instanceof Foreign || foreseen?.value instanceof RequestValues ? undefined : foreseen;
}

function foreseeAny(expression: Expression, scope: Scope): Foreseen | undefined {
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
    case 'instanceof':
    case 'await':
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

/**
 * `left && right` or `left || right` where the code is one condition for all rows, so nothing can decide the left side.
 * JavaScript runs the right side for some rows only. So it may do nothing that somebody sees: `ConditionFrame` refuses a write to something older than it, and an error.
 */
function evaluateBothSides(operator: '&&' | '||', left: SymbolicBoolean, right: Expression, scope: Scope): unknown {
  const other = calls.compute(rightSideFrame(operator), () => evaluate(right, scope), right.line);
  return joined(operator, left, other) ?? refuse(`the right side of "${operator}" in a condition for all rows is no condition, but ${kindOf(other)}${right.line.describe()}`);
}

function evaluateLogical(expression: Logical, scope: Scope): unknown {
  const value = evaluate(expression.left, scope);
  if (value instanceof SymbolicBoolean && expression.operator !== '??' && calls.isOneCondition) return evaluateBothSides(expression.operator, value, expression.right, scope);
  const both = value instanceof SymbolicBoolean ? foreseeJoined(expression, value, scope) : undefined;
  if (both) return both.value;
  const left = askLeftSide(expression.operator, value, expression);
  return left.goesOn ? evaluatePending(expression.right, scope) : left.value;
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

/**
 * The elements of a list or the arguments of a call, from left to right.
 * @param valueOf whether an element may be a promise: `evaluatePending`, or `evaluate` when it may not
 */
function* valuesOf(parts: readonly (Expression | Spread)[], scope: Scope, valueOf = evaluate): Generator<unknown> {
  for (const part of parts) {
    if (part.kind === 'spread') yield* elementsOf(valueOf(part.value, scope), part.line);
    else yield valueOf(part, scope);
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
  if (callee.kind !== 'member') return { kind: 'value', called: evaluateCalled(callee, scope), receiver: undefined };
  const receiver = evaluateObject(callee, scope);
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
  if (isPromiseClass(callee, scope)) return refuse(`the interpreter does not follow "new Promise"${line.describe()}`);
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
    return evaluatePending(links, scope);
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

/** Whether an expression is the name `Promise` for the class of JavaScript, and for no variable of the app. */
function isPromiseClass(expression: Expression, scope: Scope): boolean {
  return expression.kind === 'name' && expression.name === 'Promise' && !scope.find(expression.name);
}

/** The name behind `Promise.`, when the class of JavaScript stands there. */
function promiseFunctionIn(expression: Expression, scope: Scope): string | undefined {
  if (expression.kind !== 'member' || !isPromiseClass(expression.object, scope)) return undefined;
  return expression.name.kind === 'literal' ? String(expression.name.value) : '[…]';
}

/** The object of `object.name`. The functions of `Promise` start work beside the code, so each of them is refused by its name. */
function evaluateObject(member: Member, scope: Scope): unknown {
  const name = promiseFunctionIn(member, scope);
  if (name === undefined) return evaluate(member.object, scope);
  const reason = name === 'all' ? 'follows "Promise.all" only as "await Promise.all(list)"' : `does not follow "Promise.${name}"`;
  return refuse(`the interpreter ${reason}${member.line.describe()}`);
}

/** The list of `Promise.all(list)`, or nothing for any other expression. */
function listOfAll(expression: Expression, scope: Scope): Expression | undefined {
  if (expression.kind !== 'call' || promiseFunctionIn(expression.callee, scope) !== 'all') return undefined;
  const [list, ...others] = expression.values;
  return list && list.kind !== 'spread' && others.length === 0 ? list : undefined;
}

/** Refuses a value whose promise JavaScript would wait for, and an object of the checker. An unknown number, text, boolean or date has no `then`, so an `await` gives it as it is. */
function assertAwaitable(value: unknown, line: Line): void {
  if (value instanceof Rows) refuse(`the interpreter does not await the rows of where()${line.describe()}`);
  if (!asSymbolic(value) && outsideOf(value) === 'unknown value') refuse(`the interpreter does not await a row or a body${line.describe()}`);
  assertNotThenable(value, line);
}

function evaluateAwait({ operand, line }: Await, scope: Scope): unknown {
  const list = listOfAll(operand, scope);
  if (list) return awaitAll(list, scope, line);
  const value = evaluatePending(operand, scope);
  if (value instanceof Pending) {
    calls.async.await([value], line);
    return value.open();
  }
  assertAwaitable(value, line);
  calls.async.await([], line);
  return value;
}

/**
 * `await Promise.all(list)`. The interpreter ran the elements one after the other, and JavaScript runs them beside each other.
 * That is the same only when no element can see what another one does.
 */
function awaitAll(list: Expression, scope: Scope, line: Line): unknown {
  const elements = list.kind === 'list' ? makeList(valuesOf(list.elements, scope, evaluatePending), line) : evaluatePending(list, scope);
  if (!isList(elements)) return refuse(`"Promise.all" gets ${kindOf(elements)}, and the interpreter follows only a list${line.describe()}`);
  const pendings = elements.filter((each) => each instanceof Pending);
  for (const each of elements) if (!(each instanceof Pending)) assertAwaitable(each, line);
  // A spread can run code and give no element.
  const isAlone = elements.length <= 1 && (list.kind !== 'list' || list.elements.length <= 1);
  if (!isAlone && pendings.some((each) => each.changedOlder)) refuse(`one element of "Promise.all" changes something that is older than itself, and another element can see that${line.describe()}`);
  if (pendings.filter((each) => each.result instanceof Thrown).length > 1) refuse(`more than one element of "Promise.all" throws, and the faster one gives the error${line.describe()}`);
  calls.async.await(pendings, line);
  return makeList(elements.map((each): unknown => (each instanceof Pending ? each.open() : each)), line);
}

/**
 * The value of an expression. Its parts run from left to right, as in JavaScript.
 * It is never a promise, and no list with one in it: whoever may get one asks `evaluatePending`.
 * In a request it is no value from outside the app either, whatever the code wants to do with it.
 */
export function evaluate(expression: Expression, scope: Scope): unknown {
  const value = evaluateOpen(expression, scope);
  if (value instanceof Foreign) value.assertInModule(expression.line);
  return value;
}

/** The value of `f` in the call `f(…)`. */
function evaluateCalled(expression: Expression, scope: Scope): unknown {
  const value = evaluateOpen(expression, scope);
  if (value instanceof Foreign) value.assertCallable(expression.line);
  return value;
}

/** The value of an expression that is no promise. */
function evaluateOpen(expression: Expression, scope: Scope): unknown {
  const value = evaluatePending(expression, scope);
  // Only a call of this function can have left a promise in the value, and then the promise is still closed.
  if (calls.current?.hasClosed && holdsPending(value)) {
    refuse(`the interpreter follows a promise only in "await", in the "return" of an async function and in "await Promise.all(list)"${expression.line.describe()}`);
  }
  return value;
}

/** The value of an expression that stands where a promise may stand: a call can give one, and some expressions hand on what a part of them gives. */
export function evaluatePending(expression: Expression, scope: Scope): unknown {
  switch (expression.kind) {
    case 'await':
      return evaluateAwait(expression, scope);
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
      return evaluatePending(branch, scope);
    }
    case 'list':
      return makeList(valuesOf(expression.elements, scope), expression.line);
    case 'object':
      return makeObject(entriesIn(expression.parts, scope), expression.line);
    case 'member':
      return readProperty(evaluateObject(expression, scope), evaluate(expression.name, scope), expression.line);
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
      return evaluatePending(expression.second, scope);
    case 'delete':
      return deleteProperty(evaluate(expression.target.object, scope), evaluate(expression.target.name, scope), expression.line);
    case 'in': {
      const name = evaluate(expression.name, scope);
      return hasProperty(evaluate(expression.object, scope), name, expression.line);
    }
    case 'instanceof':
      return isInstance(evaluate(expression.value, scope), evaluate(expression.type, scope), expression.line);
  }
}
