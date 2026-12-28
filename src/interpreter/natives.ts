import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { appErrors } from '../check/app-errors.ts';
import { isList, isPlainDate } from '../check/contents.ts';
import { refuse } from '../check/execution.ts';
import { Refusal } from '../check/refusal.ts';
import { asSymbolic } from '../symbolic/symbolic.ts';
import { SymbolicBoolean } from '../symbolic/symbolic-boolean.ts';
import { SymbolicDate } from '../symbolic/symbolic-date.ts';
import { SymbolicFloat } from '../symbolic/symbolic-float.ts';
import { SymbolicInteger } from '../symbolic/symbolic-integer.ts';
import { SymbolicString } from '../symbolic/symbolic-string.ts';
import { ages } from './ages.ts';
import { calls, isFullStack } from './calls.ts';
import { Thrown } from './completion.ts';
import { Answer } from './context.ts';
import { isAppFunction } from './functions.ts';
import type { AppFunction } from './functions.ts';
import { HostObject } from './host-object.ts';
import { isHttpException } from './http-exception.ts';
import { Foreign } from './library.ts';
import { isIterator, list, LONGEST_LIST, MOST_PARTS, plainCall } from './looks.ts';
import type { Obstacle } from './looks.ts';
import { moduleState } from './module-state.ts';
import { nativeTable } from './native-table.ts';
import type { CallbackFunction, ModelledFunction, NativeFunction, Reading, RunFunction } from './native-table.ts';
import { binary, joined, sameValue, unary, unaryModel } from './operators.ts';
import { outsideValues } from './outside-values.ts';
import { holdsPending, Pending } from './pending.ts';
import { changeModuleObject, changeObject, elementsOf, entriesOf, inheritedMethod, propertyName } from './properties.ts';
import { RequestValues } from './request-values.ts';
import { statusOf } from './status.ts';
import { isTable, storeMethod } from './tables.ts';
import type { Line } from './tree.ts';
import { conditionOf, isPrimitive, kindOf, truth, use } from './values.ts';
import type { Condition } from './values.ts';

// The one place that calls a function of JavaScript itself for an app.

const OBSTACLES: Readonly<Record<Obstacle, string>> = {
  'unknown value': 'with a value of the request or of a row',
  function: 'with a function',
  unreadable: 'with an object that it cannot look into',
  'too large': 'with so many parts',
};

/** A value that is known to be there, `undefined` too. */
interface Given {
  readonly value: unknown;
}

/** What a function gives for a value that is not known. Gives nothing when no class of the checker has the exact meaning. */
type Model = (receiver: unknown, values: readonly unknown[], line: Line) => Given | undefined;

/** `list.includes(value)` and `set.has(value)`: whether the value is one of the elements. */
const isElement: Model = (receiver, [value, ...rest], line) => {
  // The second argument of `includes` is the place where the search starts.
  if (rest.length > 0) return undefined;
  use(value, line);
  let found: Condition = false;
  for (const element of elementsOf(receiver, line)) {
    use(element, line);
    const same = sameValue(element, value);
    if (same === undefined) return undefined;
    const either: Condition | undefined = eitherOf(found, same);
    if (either === undefined) return undefined;
    found = either;
  }
  return { value: found };
};

function eitherOf(left: Condition, right: Condition): Condition | undefined {
  return left instanceof SymbolicBoolean ? joined('||', left, right) : left || right;
}

/** The functions of the table that have a meaning for a value that is not known. */
const MODELS: ReadonlyMap<string, Model> = new Map<string, Model>([
  ['Boolean', (_receiver, [value], line) => {
    use(value, line);
    const condition = conditionOf(value);
    return condition === undefined ? undefined : { value: condition };
  }],
  ['Number', (_receiver, [value], line) => {
    use(value, line);
    const model = asSymbolic(value) && unaryModel('+', value);
    return model && { value: model.compute() };
  }],
  ['String', (_receiver, [value], line) => {
    use(value, line);
    return value instanceof SymbolicString ? { value } : undefined;
  }],
  // An unknown decimal number can be -0, whose absolute value is 0, and no comparison sees the difference.
  ['Math.abs', (_receiver, [value], line) => {
    if (!(value instanceof SymbolicInteger)) return undefined;
    return { value: truth(binary('<', value, 0, line), line) ? unary('-', value, line) : value };
  }],
  ['Array.prototype.includes', isElement],
  ['Set.prototype.has', isElement],
]);

/** The methods of an unknown value that a class of the checker has a meaning for. */
function unknownMethod(value: unknown, name: unknown): (() => unknown) | undefined {
  if (value instanceof SymbolicDate) return name === 'getTime' || name === 'valueOf' ? () => value.getTime() : undefined;
  const isItself = name === 'valueOf' || (name === 'toString' && value instanceof SymbolicString);
  return isItself && asSymbolic(value) ? () => value : undefined;
}

/** A method as a call finds it: behind its object. */
export type Method = (values: readonly unknown[], line: Line) => unknown;

/** The method of JavaScript that `object[name](…)` calls, when the interpreter has a meaning for it. */
export function methodOf(object: unknown, name: unknown): Method | undefined {
  if (object instanceof Foreign) return (values, line) => object.callMethod(propertyName(name, line), values, line);
  // The object has no method of its own. A function there is a value that the app put in, so it is read and called as one.
  if (object instanceof RequestValues) return undefined;
  if (object instanceof HostObject) return (values, line) => object.call(propertyName(name, line), values, line);
  const own = unknownMethod(object, name);
  if (own) {
    return (_values, line) => {
      use(object, line);
      return own();
    };
  }
  // Each call gives a new answer with the status of the exception. Only the error handler of the app may ask for one.
  if (name === 'getResponse' && isHttpException(object) && calls.role === 'error handler') return () => new Answer(object.status);
  const method = inheritedMethod(object, name);
  return method ? (values, line) => callNative(method, object, values, line) : storeMethod(object, name);
}

/** The value of a name that the app did not declare, such as `Math`. */
export function globalOf(name: string): Given | undefined {
  return nativeTable.global(name);
}

/**
 * Calls a function that the app has as a value, such as `Math.max`. Gives nothing for a function that is not in the table.
 * @param receiver what stands in front of the function in the call
 */
export function callValue(called: unknown, receiver: unknown, values: readonly unknown[], line: Line): Given | undefined {
  // A function of a library that stands in an object of the app would get that object as its `this`.
  if (called instanceof Foreign) return receiver === undefined ? { value: called.call(undefined, values, line) } : called.refuseUse(line);
  const native = nativeTable.called(called);
  return native && { value: callNative(native, receiver, values, line) };
}

/** `new called(…)`. Gives nothing for a class that is not in the table and is not `HTTPException`. */
export function construct(called: unknown, values: readonly unknown[], line: Line): Given | undefined {
  if (called instanceof Foreign) return { value: called.construct(values, line) };
  if (called === HTTPException) return { value: makeHttpException(values, line) };
  const native = nativeTable.constructed(called);
  return native && { value: callNative(native, undefined, values, line, true) };
}

function callNative(native: NativeFunction, receiver: unknown, values: readonly unknown[], line: Line, isNew = false): unknown {
  // The call can be refused for another reason, and it is a write to the object of a module all the same.
  if (native.kind !== 'modelled' && native.changes) changeModuleObject(targetOf(native, receiver, values), line);
  if (values.some(isTable)) return refuse(`the interpreter does not give a table to ${native.name}${line.describe()}`);
  switch (native.kind) {
    case 'modelled':
      return callModelled(native, receiver, values, line);
    case 'calls back':
      return callWithCallback(native, receiver, values, line);
    case 'computes':
    case 'moves': {
      const obstacle = native.look(receiver, values);
      if (!obstacle) return run(native, receiver, values, line, isNew);
      const model = obstacle === 'unknown value' ? MODELS.get(native.name)?.(receiver, values, line) : undefined;
      return model ? model.value : refuseCall(native, obstacle, line);
    }
  }
}

function refuseCall({ name }: NativeFunction, obstacle: Obstacle, line: Line): never {
  return refuse(`the interpreter does not call ${name} ${OBSTACLES[obstacle]}${line.describe()}`);
}

/** An error that code of the app, or the interpreter itself, raised inside a callback. It goes through JavaScript as it is, so nobody takes it for an error of the function that called back. */
class FromCallback {
  readonly error: unknown;

  constructor(error: unknown) {
    this.error = error;
  }
}

/** What a function changes, when it changes something. */
function targetOf({ changes }: RunFunction | CallbackFunction, receiver: unknown, values: readonly unknown[]): unknown {
  return changes === 'its first argument' ? values[0] : receiver;
}

/** JavaScript runs the function. An error that it throws is an error of the app. */
function run(native: RunFunction | CallbackFunction, receiver: unknown, values: readonly unknown[], line: Line, isNew = false): unknown {
  const target = targetOf(native, receiver, values);
  if (native.changes) changeObject(Object(target), line);
  // `Array.from` goes through an iterator, and whoever takes the next step sees that.
  for (const value of values) if (isIterator(value)) changeObject(value, line);
  const result = raising(() => (isNew ? Reflect.construct(native.called, values) : Reflect.apply(native.called, receiver, values)));
  assertFits(result, native, line);
  if (native.changes) assertFits(target, native, line);
  if (native.makes) {
    ages.made(result, line);
    moduleState.madeInside(result, line, (value) => nativeTable.holder(value) !== undefined);
    // A `throw` of an error that the app made is the intent of the app.
    appErrors.made(result);
  }
  return result;
}

function raising(work: () => unknown): unknown {
  try {
    return work();
  } catch (error) {
    if (error instanceof FromCallback) throw error.error;
    if (error instanceof Refusal || error instanceof Thrown || isFullStack(error)) throw error;
    throw new Thrown(error);
  }
}

function assertFits(value: unknown, { name }: NativeFunction, line: Line): void {
  const isTooLarge = typeof value === 'string' ? value.length > MOST_PARTS : isList(value) && value.length > LONGEST_LIST;
  if (isTooLarge) refuse(`the result of ${name} is too large for the interpreter${line.describe()}`);
}

function callModelled({ model, name }: ModelledFunction, receiver: unknown, values: readonly unknown[], line: Line): unknown {
  switch (model) {
    case 'the time':
      return outsideValues.now(line);
    case 'a date':
      return makeDate(values, line);
    case 'a random number':
      return outsideValues.random(line);
    case 'a random id':
      // Node.js throws for a function that lost its object.
      if (receiver !== crypto) return refuse(`the interpreter does not call ${name} without its object${line.describe()}`);
      if (values.length > 0) return refuse(`the interpreter does not read the options of ${name}${line.describe()}`);
      return outsideValues.id(line);
    case 'the log':
      // The values were evaluated, and nobody looks at them.
      return undefined;
  }
}

/** A day alone is in UTC, and so is a text with its zone. JavaScript reads every other text in the time zone of the machine, or in a way of its own. */
const TEXT_WITH_ZONE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d))?$/;

/** `new Date(…)`. */
function makeDate(values: readonly unknown[], line: Line): unknown {
  const [value, ...rest] = values;
  if (values.length === 0) return outsideValues.today(line);
  if (rest.length > 0) return refuse(`the interpreter does not make a date of a year and a month, which are in the time zone of the machine${line.describe()}`);
  use(value, line);
  // Nothing can change an unknown date or ask whether two are the same object, so the date stands for its copy too.
  if (value instanceof SymbolicDate) return value;
  if (value instanceof SymbolicInteger) return outsideValues.dateOf(value, line);
  if (typeof value === 'string' && !TEXT_WITH_ZONE.test(value)) return refuse(`the interpreter does not make a date of a text without a time zone${line.describe()}`);
  if (!isPrimitive(value) && !isPlainDate(value)) return refuse(`the interpreter does not make a date of ${kindOf(value)}${line.describe()}`);
  const date: unknown = Reflect.construct(Date, [value]);
  ages.made(date, line);
  return date;
}

/** The words of an `HTTPException`. JavaScript makes a text of them, and an exception without any reads as the empty text. */
function wordsOf(message: unknown, line: Line): string {
  if (message === undefined) return '';
  return isPrimitive(message) ? String(message) : refuse(`the interpreter follows the message of new HTTPException() only when it is a known text or number, and it gets ${kindOf(message)}${line.describe()}`);
}

/** `new HTTPException(status, { message, cause })`. The real constructor only keeps what it gets. */
function makeHttpException([status = 500, options, ...rest]: readonly unknown[], line: Line): HTTPException {
  if (rest.length > 0) return refuse(`the interpreter follows new HTTPException() only with a status and options${line.describe()}`);
  const known = statusOf(status, 'new HTTPException()', line);
  const given = new Map(entriesOf(options, line));
  for (const name of given.keys()) if (name !== 'message' && name !== 'cause') refuse(`the interpreter does not follow the option "${name}" of new HTTPException()${line.describe()}`);
  // The type of the package leaves out the statuses that have no name, such as 499, and its code takes them.
  const exception = new HTTPException(known as ContentfulStatusCode, { message: wordsOf(given.get('message'), line), cause: given.get('cause') });
  ages.made(exception, line);
  // A `throw` of it is the intent of the app.
  appErrors.made(exception);
  return exception;
}

/** What the callback of a list function may give, as the function reads it. */
function readResult(result: unknown, reads: Reading, name: string, line: Line): unknown {
  switch (reads) {
    case 'a condition':
      return truth(result, line);
    case 'an order':
      return orderOf(result, name, line);
    case 'a list':
      // A list of a library is a list for JavaScript, and an object of the checker here.
      if (result instanceof Foreign) return result.refuseUse(line);
      // The rows of `where()` are an iterator, in a real request too, and `flatMap()` leaves an iterator whole.
      return result;
    case 'nothing':
      return result;
  }
}

/** What a comparer gave. Of an unknown number only the sign is decided, because a sort reads nothing else. */
function orderOf(result: unknown, name: string, line: Line): unknown {
  if (typeof result === 'number') return result;
  // JavaScript makes a number of anything else, with code of the app when an object has a `valueOf`.
  if (!(result instanceof SymbolicInteger || result instanceof SymbolicFloat)) return refuse(`the comparer of ${name} must give a number, and it gives ${kindOf(result)}${line.describe()}`);
  if (truth(binary('<', result, 0, line), line)) return -1;
  return truth(binary('>', result, 0, line), line) ? 1 : 0;
}

/**
 * JavaScript itself goes through the list, so the order, the holes and a list that changes on the way are as the specification says.
 * It never gets the function of the app: it gets a wrapper, which reads each result as the interpreter reads it.
 */
function callWithCallback(native: CallbackFunction, receiver: unknown, values: readonly unknown[], line: Line): unknown {
  const { name, reads } = native;
  const [callback, ...rest] = values;
  // Without a comparer a sort makes a text of each element and compares those.
  const obstacle = reads === 'an order' && callback === undefined ? plainCall(receiver, []) : list(receiver, []);
  if (obstacle) return refuseCall(native, obstacle, line);
  if (isAppFunction(callback)) return run(native, receiver, [wrapped(callback, native, line), ...rest], line);
  if (typeof callback === 'function' || asSymbolic(callback)) return refuse(`the interpreter does not call ${name} with a callback that is no function of the app${line.describe()}`);
  // JavaScript throws its error for a value that is no function.
  return run(native, receiver, values, line);
}

function refusePending(name: string, line: Line): never {
  return refuse(`the interpreter does not give a promise to ${name}${line.describe()}`);
}

function wrapped(callback: AppFunction, { reads, name }: CallbackFunction, line: Line): AppFunction {
  return (...values) => {
    try {
      // `reduce` hands the promise of one turn to the next one.
      if (values.some(holdsPending)) return refusePending(name, line);
      const result = callback(...values);
      // A function that does not read the result moves it. The call that got the promise still knows that it is closed.
      if (result instanceof Pending && reads !== 'nothing') return refusePending(name, line);
      return readResult(result, reads, name, line);
    } catch (error) {
      throw new FromCallback(error);
    }
  };
}
