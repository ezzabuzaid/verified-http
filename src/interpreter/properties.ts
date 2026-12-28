import { types } from 'node:util';
import { errorClasses, isList, isPlainDate, outsideOf } from '../check/contents.ts';
import { refuse } from '../check/execution.ts';
import { ownObjects } from '../check/own-objects.ts';
import { asSymbolic, isSymbolicRecord } from '../symbolic/symbolic.ts';
import { ages } from './ages.ts';
import { calls } from './calls.ts';
import { Thrown } from './completion.ts';
import { HostObject } from './host-object.ts';
import { isHttpException } from './http-exception.ts';
import { Foreign } from './library.ts';
import { isIterator, LONGEST_LIST } from './looks.ts';
import { moduleState } from './module-state.ts';
import { nativeTable } from './native-table.ts';
import type { NativeFunction } from './native-table.ts';
import { RequestValues } from './request-values.ts';
import { Rows } from './rows.ts';
import { ModuleNamespace } from './scope.ts';
import { isTable } from './tables.ts';
import type { Line } from './tree.ts';
import { isPrimitive, kindOf, use } from './values.ts';

// The one place that touches a property of a value of the app.

/** The names that lead from an object to its class, and from there to what every object shares. */
const CLASS_NAMES: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const errorPrototypes: ReadonlySet<unknown> = new Set(errorClasses.map((each) => each.prototype));

type PlainObject = Record<string, unknown>;

/** What a value is for somebody who reads its properties. */
type Receiver =
  | { readonly kind: 'object'; readonly object: PlainObject }
  | { readonly kind: 'list'; readonly list: unknown[] }
  /** A row or a body. Each declared field is right, but a real one can lack a field, so its names as a set are not known. */
  | { readonly kind: 'record'; readonly record: object }
  | { readonly kind: 'primitive'; readonly value: number | string | boolean }
  | { readonly kind: 'missing'; readonly value: null | undefined }
  | { readonly kind: 'collection'; readonly collection: Set<unknown> | Map<unknown, unknown> }
  /** An error that the app made. The words of any other error are those of JavaScript, and they can name code of the interpreter. */
  | { readonly kind: 'error'; readonly error: Error }
  /** An object of JavaScript with functions that an app can call, such as `Math`. */
  | { readonly kind: 'native'; readonly holder: object; readonly name: string; readonly functions: ReadonlyMap<string, unknown> }
  /** An unknown value, a function, or an object that is no plain one. */
  | { readonly kind: 'closed' };

function receiverOf(value: unknown): Receiver {
  if (value === null || value === undefined) return { kind: 'missing', value };
  if (isPrimitive(value)) return { kind: 'primitive', value };
  const native = nativeTable.holder(value);
  if (native) return { kind: 'native', holder: Object(value), name: native.name, functions: native.functions };
  if (typeof value !== 'object' || asSymbolic(value) || types.isProxy(value)) return { kind: 'closed' };
  if (isSymbolicRecord(value)) return { kind: 'record', record: value };
  if (isHttpException(value)) return { kind: 'error', error: value };
  if (outsideOf(value) !== 'plain') return { kind: 'closed' };
  if (isList(value)) return { kind: 'list', list: value as unknown[] };
  if (isCollection(value)) return { kind: 'collection', collection: value };
  if (Error.isError(value) && errorPrototypes.has(Reflect.getPrototypeOf(value)) && (ownObjects.has(value) || moduleState.objectOf(value))) return { kind: 'error', error: value };
  return isPlainObject(value) ? { kind: 'object', object: value } : { kind: 'closed' };
}

function isCollection(value: object): value is Set<unknown> | Map<unknown, unknown> {
  const prototype = Reflect.getPrototypeOf(value);
  return (types.isSet(value) && prototype === Set.prototype) || (types.isMap(value) && prototype === Map.prototype);
}

function isPlainObject(value: object): value is PlainObject {
  return Reflect.getPrototypeOf(value) === Object.prototype;
}

/** The kind of a receiver, as a reason names it. */
function describe(value: unknown): string {
  if (isTable(value)) return 'a table';
  if (value instanceof Rows) return 'the rows of where()';
  if (value instanceof ModuleNamespace) return 'a module';
  const receiver = receiverOf(value);
  if (receiver.kind === 'record') return 'a row or a body';
  if (receiver.kind === 'list') return 'a list';
  if (receiver.kind === 'collection') return types.isSet(receiver.collection) ? 'a set' : 'a map';
  if (receiver.kind === 'error') return 'an error';
  if (receiver.kind === 'native') return receiver.name;
  return receiver.kind === 'closed' && typeof value === 'object' && !asSymbolic(value) ? 'an object of a class' : kindOf(value);
}

/** What a read of a property gives. A reason has no line yet. */
type Reading =
  | { readonly kind: 'value'; readonly value: unknown }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'refused'; readonly reason: string };

type Name = { readonly kind: 'name'; readonly name: string } | { readonly kind: 'refused'; readonly reason: string };

function nameOf(key: unknown): Name {
  if (!isPrimitive(key)) return { kind: 'refused', reason: `the interpreter has no model for a property whose name is ${kindOf(key)}` };
  const name = String(key);
  return CLASS_NAMES.has(name) ? { kind: 'refused', reason: `the interpreter does not follow the property "${name}", which leads to a class` } : { kind: 'name', name };
}

/** The name of a property, as JavaScript makes it of the value in the brackets. */
export function propertyName(key: unknown, line: Line): string {
  use(key, line);
  const name = nameOf(key);
  return name.kind === 'name' ? name.name : refuse(`${name.reason}${line.describe()}`);
}

/** A property that the object itself has, or nothing. */
function ownReading(object: object, name: string): Reading | undefined {
  const property = Reflect.getOwnPropertyDescriptor(object, name);
  if (!property) return undefined;
  if (property.get || property.set) return { kind: 'refused', reason: `the interpreter has no model for the property "${name}" of ${describe(object)}, which is a getter or a setter` };
  return { kind: 'value', value: property.value };
}

function readingOf(object: unknown, key: unknown): Reading {
  const named = nameOf(key);
  if (named.kind === 'refused') return named;
  const { name } = named;
  if (object instanceof ModuleNamespace) return { kind: 'value', value: object.read(name) };
  const receiver = receiverOf(object);
  const noModel: Reading = { kind: 'refused', reason: `the interpreter has no model for the property "${name}" of ${describe(object)}` };
  switch (receiver.kind) {
    case 'missing':
      return { kind: 'error', message: `Cannot read properties of ${String(receiver.value)} (reading '${name}')` };
    case 'closed':
      return noModel;
    case 'record':
      return ownReading(receiver.record, name) ?? noModel;
    case 'object':
      return ownOrAbsent(receiver.object, name) ?? noModel;
    case 'list':
      return ownOrAbsent(receiver.list, name) ?? noModel;
    case 'primitive':
      return ownOrAbsent(Object(receiver.value), name) ?? noModel;
    case 'collection':
      if (name === 'size') return { kind: 'value', value: receiver.collection.size };
      return ownOrAbsent(receiver.collection, name) ?? noModel;
    case 'error':
      return errorReading(receiver.error, name) ?? noModel;
    case 'native':
      return nativeReading(receiver.holder, receiver.functions, name) ?? noModel;
  }
}

/** What the interpreter reads of an `HTTPException`. Its `res` and its `getResponse()` are a real response, which the interpreter does not have. */
const HTTP_EXCEPTION_NAMES: ReadonlySet<string> = new Set(['status', 'message', 'cause', 'name']);

/** The stack of an error tells of the interpreter, and not of the app. An error that was made without a message has the empty one of its class. */
function errorReading(error: Error, name: string): Reading | undefined {
  if (name === 'stack' || (isHttpException(error) && !HTTP_EXCEPTION_NAMES.has(name))) return undefined;
  if (name === 'name' || name === 'message') return ownReading(error, name) ?? { kind: 'value', value: error[name] };
  return ownOrAbsent(error, name);
}

/** A function of the table, or a number that no code can change, such as `Math.PI`. */
function nativeReading(holder: object, functions: ReadonlyMap<string, unknown>, name: string): Reading | undefined {
  const called = functions.get(name);
  if (called) return { kind: 'value', value: called };
  const property = Reflect.getOwnPropertyDescriptor(holder, name);
  return property?.writable === false && property.configurable === false && typeof property.value === 'number' ? { kind: 'value', value: property.value } : undefined;
}

/** The method that JavaScript finds in the class of a value, when it is in the table of the interpreter. A property of the value itself comes first. */
export function inheritedMethod(value: unknown, key: unknown): NativeFunction | undefined {
  if (value === null || value === undefined || asSymbolic(value) || types.isProxy(value) || typeof key !== 'string') return undefined;
  const holder: object = Object(value);
  if (isSymbolicRecord(holder) || typeof value === 'function' || Object.hasOwn(holder, key)) return undefined;
  for (let above = Reflect.getPrototypeOf(holder); above; above = Reflect.getPrototypeOf(above)) {
    if (Object.hasOwn(above, key)) return nativeTable.method(above, key);
  }
  return undefined;
}

/** A property that the object itself has, or `undefined` for a name that is nowhere. Gives nothing for what the object gets from its class: a function of JavaScript. */
function ownOrAbsent(holder: object, name: string): Reading | undefined {
  return ownReading(holder, name) ?? (name in holder ? undefined : { kind: 'value', value: undefined });
}

/** The value of `object[key]`. */
export function readProperty(object: unknown, key: unknown, line: Line): unknown {
  if (object instanceof Foreign) return object.property(propertyName(key, line), line);
  if (object instanceof HostObject) return object.read(propertyName(key, line), line);
  use(object, line);
  use(key, line);
  const reading = readingOf(object, key);
  switch (reading.kind) {
    case 'value':
      return reading.value;
    case 'error':
      throw new Thrown(new TypeError(reading.message));
    case 'refused':
      return refuse(`${reading.reason}${line.describe()}`);
  }
}

/** The value of `object[key]` when the read can neither throw nor be refused. Gives nothing otherwise. */
export function foreseeProperty(object: unknown, key: unknown): { readonly value: unknown } | undefined {
  const reading = readingOf(object, key);
  return reading.kind === 'value' ? { value: reading.value } : undefined;
}

function refuseNames(line: Line): never {
  return refuse(`the interpreter does not ask which names a row or a body has${line.describe()}`);
}

/**
 * The app changes an object. Only the run that made it may do that: a real request finds in an older one what the requests before it left.
 * And no code that JavaScript runs beside this code may see the change too early or too late.
 */
export function changeObject(object: object, line: Line): void {
  const state = moduleState.objectOf(object);
  if (!state && !ownObjects.has(object)) refuse(`the interpreter does not change an object that the handler did not make${line.describe()}`);
  calls.change(ages.of(object), 'a list or an object', line, state);
}

/** A write to an object that a module made counts as one, also when the interpreter has no meaning for that write. */
export function changeModuleObject(object: unknown, line: Line): void {
  if (typeof object === 'object' && object !== null && moduleState.objectOf(object)) changeObject(object, line);
}

/**
 * Refuses an object whose `then` JavaScript would call, because it stands in an `await` or is the result of an async function.
 * An object that the interpreter cannot look into can have one too.
 */
export function assertNotThenable(value: unknown, line: Line): void {
  const refuseThen = (): never => refuse(`an object with a function "then" stands where JavaScript calls that function${line.describe()}`);
  if (value instanceof RequestValues && value.isThenable) refuseThen();
  // No other object of the host has a `then`.
  if (typeof value !== 'object' || value === null || asSymbolic(value) || nativeTable.holder(value) || value instanceof HostObject) return;
  const outside = outsideOf(value);
  if (outside === 'unknown value' || isPlainDate(value) || isIterator(value) || value instanceof Rows) return;
  if (outside !== 'plain') refuse(`the interpreter does not know whether ${describe(value)} is a promise${line.describe()}`);
  const then = ownReading(value, 'then');
  if (then && (then.kind !== 'value' || typeof then.value === 'function')) refuseThen();
}

/** `object[key] = value`. */
export function writeProperty(object: unknown, key: unknown, value: unknown, line: Line): void {
  use(object, line);
  const name = propertyName(key, line);
  changeModuleObject(object, line);
  const receiver = receiverOf(object);
  switch (receiver.kind) {
    case 'missing':
      throw new Thrown(new TypeError(`Cannot set properties of ${String(receiver.value)} (setting '${name}')`));
    case 'object': {
      changeObject(receiver.object, line);
      const property = Reflect.getOwnPropertyDescriptor(receiver.object, name);
      const isWritable = property ? property.writable === true : Object.isExtensible(receiver.object);
      if (!isWritable) refuse(`the interpreter does not write the property "${name}" of an object that is closed for it${line.describe()}`);
      receiver.object[name] = value;
      return;
    }
    case 'list':
      changeObject(receiver.list, line);
      return writeToList(receiver.list, name, value, line);
    case 'record':
    case 'primitive':
    case 'collection':
    case 'error':
    case 'native':
    case 'closed':
      return refuse(`the interpreter does not write the property "${name}" of ${describe(object)}${line.describe()}`);
  }
}

/** A list keeps its elements side by side, without a hole, so a write can change an element, add the next one or cut the end off. */
function writeToList(list: unknown[], name: string, value: unknown, line: Line): void {
  if (Object.isFrozen(list) || !Object.isExtensible(list)) return refuse(`the interpreter does not write to a list that is closed for it${line.describe()}`);
  if (name === 'length') {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > list.length) refuse(`the interpreter does not give a list with ${list.length} elements the length ${kindOf(value)}${line.describe()}`);
    list.length = value;
    return;
  }
  const index = Number(name);
  if (String(index) !== name || !Number.isInteger(index) || index < 0 || index > list.length) refuse(`the interpreter does not write the property "${name}" of a list with ${list.length} elements${line.describe()}`);
  list[index] = value;
}

/** `delete object[key]`. */
export function deleteProperty(object: unknown, key: unknown, line: Line): boolean {
  use(object, line);
  const name = propertyName(key, line);
  changeModuleObject(object, line);
  const receiver = receiverOf(object);
  if (receiver.kind === 'missing') throw new Thrown(new TypeError('Cannot convert undefined or null to object'));
  if (receiver.kind !== 'object') return refuse(`the interpreter does not delete the property "${name}" of ${describe(object)}${line.describe()}`);
  changeObject(receiver.object, line);
  // A property that cannot be deleted gives an error in JavaScript. No object of this version has one.
  return Reflect.deleteProperty(receiver.object, name) || refuse(`the interpreter does not delete the property "${name}" of an object that is closed for it${line.describe()}`);
}

/** `key in object`. */
export function hasProperty(object: unknown, key: unknown, line: Line): boolean {
  use(object, line);
  const receiver = receiverOf(object);
  if (receiver.kind === 'record') return refuseNames(line);
  const name = propertyName(key, line);
  if (receiver.kind !== 'object' && receiver.kind !== 'list') return refuse(`the interpreter does not ask which names ${describe(object)} has${line.describe()}`);
  const holder = receiver.kind === 'list' ? receiver.list : receiver.object;
  if (Object.hasOwn(holder, name)) return true;
  return name in holder ? refuse(`the interpreter has no model for the property "${name}" of ${describe(object)}${line.describe()}`) : false;
}

/** Refuses a value that a pattern such as `{ a }` cannot take apart. */
export function assertHasProperties(value: unknown, line: Line): void {
  if (value instanceof Foreign) return value.assertInModule(line);
  // `const { user } = c.var` reads one name, as `c.var.user` does.
  if (value instanceof RequestValues) return;
  use(value, line);
  // The words of the error that JavaScript throws for null hold the code of the pattern.
  if (value === null || value === undefined || asSymbolic(value)) refuse(`the interpreter does not take ${kindOf(value)} apart${line.describe()}`);
}

/** Refuses a question that a row or a body cannot answer: whether a field is there. */
export function assertNamesAreKnown(value: unknown, line: Line): void {
  if (receiverOf(value).kind === 'record') refuseNames(line);
}

/** The names that `for (const name in object)` goes through. A name that the loop deletes before its turn gets no turn. */
export function namesOf(object: unknown, line: Line): Iterable<string> {
  use(object, line);
  const receiver = receiverOf(object);
  switch (receiver.kind) {
    case 'missing':
      return [];
    case 'object':
      return namesLeft(receiver.object);
    case 'list':
      return namesLeft(receiver.list);
    case 'record':
      return refuseNames(line);
    case 'primitive':
    case 'collection':
    case 'error':
    case 'native':
    case 'closed':
      return refuse(`the interpreter does not ask which names ${describe(object)} has${line.describe()}`);
  }
}

function* namesLeft(object: object): Generator<string> {
  for (const name of Object.keys(object)) if (Object.hasOwn(object, name)) yield name;
}

/** The elements of a list, a set, a map or an iterator, or the characters of a text, one after the other. A list that changes on the way shows its new elements, as in JavaScript. */
export function elementsOf(value: unknown, line: Line): Iterator<unknown, undefined> & Iterable<unknown> {
  use(value, line);
  const receiver = receiverOf(value);
  if (receiver.kind === 'list') return elementsOfList(receiver.list);
  if (receiver.kind === 'primitive' && typeof receiver.value === 'string') return stepsOf(receiver.value, line);
  if (receiver.kind === 'collection') return stepsOf(receiver.collection, line);
  if (isIterator(value)) {
    // Each step moves the iterator on, and whoever takes the next one sees that.
    changeObject(value, line);
    return stepsOf(value, line);
  }
  return refuse(`the interpreter does not go through the elements of ${describe(value)}${line.describe()}`);
}

function* elementsOfList(list: readonly unknown[]): Generator<unknown, undefined> {
  for (let index = 0; index < list.length; index += 1) yield list[index];
  return undefined;
}

/** What JavaScript itself gives step by step. A step of a map or of `entries()` makes a new pair, and a pair that the code of a module gets belongs to the module. */
function* stepsOf(steps: Iterable<unknown>, line: Line): Generator<unknown, undefined> {
  for (const step of steps) {
    moduleState.madeInside([step], line, (value) => nativeTable.holder(value) !== undefined);
    yield step;
  }
  return undefined;
}

/** A new list of the app. */
export function makeList(elements: Iterable<unknown>, line: Line): unknown[] {
  const list: unknown[] = [];
  for (const element of elements) {
    if (list.length === LONGEST_LIST) refuse(`the interpreter does not make a list of more than 10,000 elements${line.describe()}`);
    list.push(element);
  }
  ages.made(list, line);
  return list;
}

/** A new object of the app. The later one of two entries with the same name wins, and the name keeps its first place. */
export function makeObject(entries: Iterable<readonly [name: string, value: unknown]>, line: Line): PlainObject {
  const object: PlainObject = {};
  for (const [name, value] of entries) object[name] = value;
  ages.made(object, line);
  return object;
}

/**
 * The fields of an object that the app gives to the store, in an object of their own.
 * A row or a body is refused: a real one can lack a field, and the store then refuses it or leaves that column alone.
 */
export function fieldsOf(value: unknown, line: Line): Readonly<Record<string, unknown>> {
  if (receiverOf(value).kind !== 'object') refuse(`the interpreter does not give ${describe(value)} to the store as the values of a row${line.describe()}`);
  return Object.fromEntries(entriesOf(value, line));
}

/** What `{ ...value }` copies: the properties of the object itself. JavaScript finds none in null, a number or a boolean. */
export function* entriesOf(value: unknown, line: Line): Generator<readonly [name: string, value: unknown]> {
  use(value, line);
  const receiver = receiverOf(value);
  if (receiver.kind === 'missing' || (receiver.kind === 'primitive' && typeof receiver.value !== 'string')) return;
  if (receiver.kind === 'record') refuseNames(line);
  if (receiver.kind !== 'object') return refuse(`the interpreter does not spread ${describe(value)} into an object${line.describe()}`);
  if (Object.getOwnPropertySymbols(receiver.object).length > 0) refuse(`the interpreter does not spread an object that has a symbol as a name${line.describe()}`);
  for (const name of Object.keys(receiver.object)) yield [propertyName(name, line), readProperty(receiver.object, name, line)];
}
