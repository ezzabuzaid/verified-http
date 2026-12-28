import { isPlainDate, outsideOf } from '../check/contents.ts';
import { refuse } from '../check/execution.ts';
import { asSymbolic, isSymbolicRecord } from '../symbolic/symbolic.ts';
import { HostObject } from './host-object.ts';
import { Foreign } from './library.ts';
import { isTooLarge, partsOf } from './looks.ts';
import { Pending } from './pending.ts';
import { Rows } from './rows.ts';
import { isTable } from './tables.ts';
import type { Line } from './tree.ts';
import { isPrimitive, kindOf } from './values.ts';

// What a handler gets from Hono, as far as the interpreter has a meaning for it.

/** What `c.json(…)` gives. Nobody reads its body, so only the status is known. */
export class Answer extends HostObject {
  readonly status: number;

  constructor(status: number) {
    super('the answer of the request');
    this.status = status;
  }
}

/** A response with one of these has no body, and `c.json()` throws. */
const WITHOUT_BODY: ReadonlySet<number> = new Set([204, 205, 304]);

function statusOf(value: unknown, line: Line): number {
  if (value === undefined) return 200;
  // Outside this range `c.json()` throws too.
  const isStatus = typeof value === 'number' && Number.isInteger(value) && value >= 200 && value <= 599 && !WITHOUT_BODY.has(value);
  return isStatus ? value : refuse(`the interpreter follows c.json() only with a known status from 200 to 599 that has a body, and it gets ${kindOf(value)}${line.describe()}`);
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
  readonly #body: { readonly value: unknown } | undefined;

  constructor(body: { readonly value: unknown } | undefined) {
    super('c.req');
    this.#body = body;
  }

  override call(key: string, values: readonly unknown[], line: Line): unknown {
    if (key !== 'valid') return this.refuseName(key, line);
    const [target, ...rest] = values;
    if (target !== 'json' || rest.length > 0) return refuse(`the interpreter follows only c.req.valid('json')${line.describe()}`);
    // Every call gives the same object.
    return this.#body ? this.#body.value : refuse(`the handler asks for c.req.valid('json'), and its route has no input()${line.describe()}`);
  }
}

/** The context `c` of one request. */
export class Context extends HostObject {
  readonly #env: Readonly<Record<string, unknown>>;
  readonly #request: RequestReader;

  /**
   * @param tables the tables by their names. A real `c.env` holds them and nothing else, so an app may ask for its names.
   * @param body the value that the `input()` of the route gives, when it has one
   */
  constructor(tables: Readonly<Record<string, unknown>>, body: { readonly value: unknown } | undefined) {
    super('c');
    this.#env = tables;
    this.#request = new RequestReader(body);
  }

  override read(key: string, line: Line): unknown {
    if (key === 'env') return this.#env;
    if (key === 'req') return this.#request;
    return this.refuseName(key, line);
  }

  override call(key: string, values: readonly unknown[], line: Line): unknown {
    if (key !== 'json') return this.refuseName(key, line);
    const [body, status, ...rest] = values;
    if (rest.length > 0) return refuse(`the interpreter does not follow the headers of c.json()${line.describe()}`);
    assertHasText(body, line);
    return new Answer(statusOf(status, line));
  }
}
