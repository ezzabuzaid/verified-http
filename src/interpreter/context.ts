import { isPlainDate, outsideOf } from '../check/contents.ts';
import { refuse } from '../check/execution.ts';
import { asSymbolic, isSymbolicRecord } from '../symbolic/symbolic.ts';
import { ages } from './ages.ts';
import { calls } from './calls.ts';
import { Thrown } from './completion.ts';
import { HostObject } from './host-object.ts';
import { Foreign } from './library.ts';
import { isTooLarge, partsOf } from './looks.ts';
import type { OwnHandlers } from './own-handlers.ts';
import { Pending } from './pending.ts';
import { RequestValues } from './request-values.ts';
import { Rows } from './rows.ts';
import { statusOf } from './status.ts';
import { isTable, nameTables } from './tables.ts';
import type { Line } from './tree.ts';
import { isPrimitive, kindOf } from './values.ts';

// What a handler gets from Hono, as far as the interpreter has a meaning for it.

/** What `c.json(…)` gives, and what `error.getResponse()` gives in the error handler. Nobody reads its body, so only the status is known. */
export class Answer extends HostObject {
  readonly status: number;

  constructor(status: number) {
    super('the answer of the request');
    this.status = status;
  }
}

/** The kind of a value that has no text in JSON, or whose text code of the app could make. */
function unfitKind(value: unknown): string | undefined {
  if (isPrimitive(value) || asSymbolic(value) || isPlainDate(value)) return undefined;
  if (value instanceof Foreign) return value.name;
  if (value instanceof Pending) return 'a promise';
  if (value instanceof Rows) return 'the rows of where()';
  if (isTable(value)) return 'a table';
  if (typeof value !== 'object' || value === null) return kindOf(value);
  return isSymbolicRecord(value) || outsideOf(value) === 'plain' ? undefined : 'an object that it cannot look into';
}

/** Refuses a body for which `JSON.stringify` could throw, run code of the app or never end. */
function assertHasText(body: unknown, line: Line): void {
  const done = new Set<object>();
  const around = new Set<object>();
  const look = (value: unknown): void => {
    const kind = unfitKind(value);
    if (kind !== undefined) refuse(`the interpreter does not give ${kind} to c.json()${line.describe()}`);
    if (typeof value !== 'object' || value === null || asSymbolic(value) || isSymbolicRecord(value) || done.has(value)) return;
    if (around.has(value)) refuse(`the interpreter does not give an object that holds itself to c.json()${line.describe()}`);
    // Far below the depth at which the stack of the host is full.
    if (around.size === 500) refuse(`the interpreter does not give an object that is nested so deep to c.json()${line.describe()}`);
    around.add(value);
    for (const part of partsOf(value)) look(part);
    around.delete(value);
    done.add(value);
  };
  look(body);
  if (isTooLarge(body)) refuse(`the interpreter does not give an object with so many parts to c.json()${line.describe()}`);
}

/** `c.req`. */
class RequestReader extends HostObject {
  #body: { readonly value: unknown } | undefined;

  constructor() {
    super('c.req');
  }

  /** The `input()` of the route takes the body. The functions in front of it see the value only after their `next()`. */
  accept(value: unknown): void {
    this.#body = { value };
  }

  override call(key: string, values: readonly unknown[], line: Line): unknown {
    if (key !== 'valid') return this.refuseName(key, line);
    const [target, ...rest] = values;
    if (target !== 'json' || rest.length > 0) return refuse(`the interpreter follows only c.req.valid('json')${line.describe()}`);
    // The error handler and the notFound handler run for a request without a body too.
    const { role } = calls;
    if (role === 'error handler' || role === 'notFound handler') return refuse(`the interpreter does not follow c.req.valid() in the ${role} of the app${line.describe()}`);
    // Every call gives the same object.
    if (this.#body) return this.#body.value;
    return refuse(`${role === 'middleware' ? "a middleware asks for c.req.valid('json'), and no input() in front of it read the body" : "the handler asks for c.req.valid('json'), and its route has no input()"}${line.describe()}`);
  }
}

/** The name in `c.set(name, value)` or `c.get(name)`. The real map takes every value as a name, and the interpreter only one that it can compare. */
function valueName(name: unknown, call: 'c.set()' | 'c.get()', line: Line): string {
  return typeof name === 'string' ? name : refuse(`the interpreter follows ${call} only with a known text as the name, and it gets ${kindOf(name)}${line.describe()}`);
}

/** The context `c` of one request. */
export class Context extends HostObject {
  /** What the functions of the request hand on with `c.set()`. The error handler and the notFound handler get the same context, so they see the same values. */
  readonly #values = new Map<string, unknown>();
  readonly #madeAt = ages.next();
  readonly #env: Readonly<Record<string, unknown>>;
  readonly #request = new RequestReader();
  readonly #handlers: OwnHandlers;

  /**
   * @param tables the tables by their names. A real `c.env` holds them and nothing else, so an app may ask for its names.
   * @param handlers who answers `c.notFound()`
   */
  constructor(tables: Readonly<Record<string, object>>, handlers: OwnHandlers) {
    super('c');
    nameTables(tables);
    this.#env = tables;
    this.#handlers = handlers;
  }

  /** The value of `c.req.valid('json')` from now on. */
  accept(value: unknown): void {
    this.#request.accept(value);
  }

  override read(key: string, line: Line): unknown {
    if (key === 'env') return this.#env;
    if (key === 'req') return this.#request;
    if (key === 'var') return new RequestValues(this.#values);
    return this.refuseName(key, line);
  }

  override call(key: string, values: readonly unknown[], line: Line): unknown {
    switch (key) {
      case 'json':
        return this.#json(values, line);
      case 'notFound':
        return this.#handlers.notFoundInside(this);
      case 'get':
        return this.#values.get(valueName(values[0], 'c.get()', line));
      case 'set':
        return this.#set(values, line);
      default:
        return this.refuseName(key, line);
    }
  }

  #set([name, value]: readonly unknown[], line: Line): void {
    const known = valueName(name, 'c.set()', line);
    calls.changeContext(this.#madeAt, line);
    this.#values.set(known, value);
  }

  #json(values: readonly unknown[], line: Line): Answer {
    const [body, status = 200, ...rest] = values;
    if (rest.length > 0) return refuse(`the interpreter does not follow the headers of c.json()${line.describe()}`);
    // Hono looks at the body before the status. `undefined` inside an object or a list is fine.
    if (body === undefined) throw new Thrown(new TypeError('Value is not JSON serializable'));
    assertHasText(body, line);
    return new Answer(statusOf(status, 'c.json()', line));
  }
}
