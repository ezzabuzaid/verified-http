import { mergePath } from 'hono/utils/url';
import * as z from 'zod';
import { refuse } from '../check/execution.ts';
import * as framework from '../index.ts';
import { ColumnKind } from '../schema/columns.ts';
import { DatabaseSchema, TableSchema } from '../schema/database-schema.ts';
import { calls } from './calls.ts';
import { Thrown } from './completion.ts';
import { isAppFunction } from './functions.ts';
import type { AppFunction } from './functions.ts';
import { Foreign, Library } from './library.ts';
import { moduleState } from './module-state.ts';
import type { OwnHandler } from './own-handlers.ts';
import { Pending } from './pending.ts';
import type { Result } from './pending.ts';
import { entryOf, MiddlewareRegistration, RouteRegistration } from './registrations.ts';
import type { AnyRegistration, Entry } from './registrations.ts';
import type { Line } from './tree.ts';

// The values that an app gets from src/index.ts. The interpreter knows them itself and never reads the code behind them.

/** The name of the framework in a reason. */
const NAME = 'src/index.ts';

type Values = readonly unknown[];

/** A value of the framework that the interpreter has a meaning of its own for. It follows the calls that its class names, and it refuses the whole app for any other use, because nobody knows what that does to the routes. */
abstract class FrameworkValue extends Foreign {
  protected get reason(): string {
    return `the interpreter does not follow this use of ${this.name}`;
  }

  property(key: string, line: Line): never {
    return refuse(`the interpreter does not follow "${key}" of ${this.name}${line.describe()}`);
  }

  callMethod(key: string, _values: Values, line: Line): unknown {
    return this.property(key, line);
  }

  realFor(library: string, line: Line): never {
    return refuse(`the interpreter does not give ${this.name} to ${library}${line.describe()}`);
  }
}

/** A function of the framework that the interpreter runs in its own way. */
class FrameworkFunction extends FrameworkValue {
  readonly #work: (values: Values, line: Line) => unknown;

  constructor(name: string, work: (values: Values, line: Line) => unknown) {
    super(name);
    this.#work = work;
  }

  override call(_receiver: unknown, values: Values, line: Line): unknown {
    this.assertInModule(line);
    return this.#work(values, line);
  }
}

/** What `database(…)` gives. */
export class SchemaValue extends FrameworkValue {
  readonly schema: DatabaseSchema;

  constructor(schema: DatabaseSchema) {
    super('the schema of the app');
    this.schema = schema;
  }

  override callMethod(key: string, values: Values, line: Line): unknown {
    if (key !== 'invariants') return this.property(key, line);
    this.assertInModule(line);
    const [invariants, ...rest] = values;
    if (rest.length > 0 || !areInvariants(invariants)) return refuse(`the interpreter follows schema.invariants() only with one object whose values are functions of the app${line.describe()}`);
    // The real one gives back what it got too.
    return invariants;
  }
}

/** Whether a value is an object that the code of a module made and that holds only functions of the app. */
export function areInvariants(value: unknown): value is Readonly<Record<string, AppFunction>> {
  return typeof value === 'object' && value !== null && moduleState.objectOf(value) !== undefined && Reflect.getPrototypeOf(value) === Object.prototype && Object.values(value).every(isAppFunction);
}

/** What `input(schema)` gives. */
class InputValue extends FrameworkValue {
  readonly schema: z.ZodType;

  constructor(schema: z.ZodType) {
    super('the input() of a route');
    this.schema = schema;
  }
}

/** The names of the app that add one route for one method. */
const METHODS: ReadonlySet<string> = new Set(['get', 'post', 'put', 'patch', 'delete', 'options']);

/**
 * What `defineApp(schema)` gives. It keeps each route and each middleware in the order of the file, and the last function of `onError()` and of `notFound()`: Hono asks for them when a request runs, so their place in the file does not matter.
 * Every other name, such as `route`, can change what each route does, so it refuses the whole app and is never skipped.
 */
export class AppValue extends FrameworkValue {
  readonly schema: SchemaValue;
  readonly registrations: AnyRegistration[] = [];
  #onError: OwnHandler | undefined;
  #notFound: OwnHandler | undefined;

  constructor(schema: SchemaValue) {
    super('the app');
    this.schema = schema;
  }

  /** Nothing when the app keeps the error handler of `defineApp()`. */
  get onError(): OwnHandler | undefined {
    return this.#onError;
  }

  /** Nothing when the app keeps the one of Hono. */
  get notFound(): OwnHandler | undefined {
    return this.#notFound;
  }

  // Each call gives the app back, as in Hono, so another one can stand behind it.
  override callMethod(key: string, values: Values, line: Line): this {
    if (key === 'onError') this.#onError = this.#ownHandler(key, values, line);
    else if (key === 'notFound') this.#notFound = this.#ownHandler(key, values, line);
    else if (key === 'use') this.#addMiddleware(values, line);
    else if (METHODS.has(key)) this.#addRoute(key, values, line);
    else return this.property(key, line);
    return this;
  }

  #ownHandler(key: string, [handler, ...rest]: Values, line: Line): OwnHandler {
    this.assertInModule(line);
    return isAppFunction(handler) && rest.length === 0 ? { handler, line } : refuse(`the interpreter follows app.${key}() only with one function of the app${line.describe()}`);
  }

  #addRoute(key: string, [path, ...parts]: Values, line: Line): void {
    this.assertInModule(line);
    if (typeof path !== 'string' || !path.startsWith('/')) return refuse(`the interpreter follows app.${key}() only with a path that is a text and starts with "/"${line.describe()}`);
    const method = key.toUpperCase();
    const refuseForm = (): never => refuse(`the interpreter follows a route only with functions of the app and at most one input() in front of the last one, and ${method} ${path} has something else${line.describe()}`);
    const last = parts.length - 1;
    const entries = parts.map((part, index): Entry => {
      if (part instanceof InputValue && index < last) return { kind: 'input', schema: part.schema };
      if (part instanceof Library) return part.refuseInChain(line);
      return isAppFunction(part) ? entryOf(part, index === last ? 'last of a route' : 'elsewhere', line) : refuseForm();
    });
    if (entries.length === 0 || entries.filter(({ kind }) => kind === 'input').length > 1) refuseForm();
    this.registrations.push(new RouteRegistration({ method, path }, entries, line));
  }

  /** `app.use(…)` adds functions for every method. Without a path they meet every request. */
  #addMiddleware(values: Values, line: Line): void {
    this.assertInModule(line);
    const [first, ...rest] = values;
    const [path, parts] = typeof first === 'string' ? [first, rest] : ['*', values];
    const refuseForm = (): never => refuse(`the interpreter follows app.use() only with functions of the app behind at most one path${line.describe()}`);
    const entries = parts.map((part): Entry => {
      if (part instanceof Library) return part.refuseInChain(line);
      return isAppFunction(part) ? entryOf(part, 'elsewhere', line) : refuseForm();
    });
    if (entries.length === 0) refuseForm();
    this.registrations.push(new MiddlewareRegistration(mergePath('/', path), entries, line));
  }
}

/** The value of a real function of the framework. It gets plain values, and what it gives is a value of a library. */
function real(name: 'database' | 'date' | 'float' | 'integer' | 'reference' | 'table' | 'text'): Library {
  return new Library(NAME, name, framework[name]);
}

function isColumn(value: unknown): boolean {
  return value instanceof ColumnKind;
}

function isTableSchema(value: unknown): boolean {
  return value instanceof TableSchema && Object.values(value.columns).every(isColumn);
}

function makeDatabase(values: Values, line: Line): SchemaValue {
  const { value } = real('database').call(undefined, values, line);
  const isSchema = value instanceof DatabaseSchema && typeof value.tables === 'object' && value.tables !== null && Object.values(value.tables).every(isTableSchema);
  return isSchema ? new SchemaValue(value) : refuse(`the interpreter follows database() only with an object of tables${line.describe()}`);
}

function defineApp([schema, ...rest]: Values, line: Line): AppValue {
  if (schema instanceof SchemaValue && rest.length === 0) return new AppValue(schema);
  return refuse(`the interpreter follows defineApp() only with what database() gives${line.describe()}`);
}

function makeInput([schema, ...rest]: Values, line: Line): InputValue {
  // A schema that another library made can have functions in it that nobody saw.
  if (schema instanceof Library && schema.isOfZod && schema.value instanceof z.ZodType && rest.length === 0) return new InputValue(schema.value);
  return refuse(`the interpreter follows input() only with a schema of zod${line.describe()}`);
}

/** Each export of the framework, as an app sees it. */
export const frameworkExports: ReadonlyMap<string, Foreign> = new Map<string, Foreign>([
  ...(['date', 'float', 'integer', 'reference', 'table', 'text'] as const).map((name) => [name, real(name)] as const),
  ['database', new FrameworkFunction('database()', makeDatabase)],
  ['defineApp', new FrameworkFunction('defineApp()', defineApp)],
  ['input', new FrameworkFunction('input()', makeInput)],
]);

/** A function of Hono that gives back the function that it gets. The type of that one is all that it is for. */
function identity(name: string): FrameworkFunction {
  return new FrameworkFunction(`${name}()`, ([middleware, ...rest], line) => (isAppFunction(middleware) && rest.length === 0 ? middleware : refuse(`the interpreter follows ${name}() only with one function of the app${line.describe()}`)));
}

/** The functions of Hono that the interpreter knows itself, by the name behind `from`. Every other export of these packages is a value of a library. */
export const honoFunctions: ReadonlyMap<string, ReadonlyMap<string, Foreign>> = new Map([
  ['hono/factory', new Map([['createMiddleware', identity('createMiddleware')]])],
  ['hono/handler', new Map([['defineMiddleware', identity('defineMiddleware')]])],
]);

/**
 * What Hono gives a function beside the context: `next`, which runs the rest of the chain. Each function of a chain gets its own one.
 * The app can only call it, and the promise that it gives follows the rules of every other promise. So an app that keeps it or hands it on is refused.
 */
export class NextFunction extends FrameworkValue {
  readonly #work: () => unknown;
  #isCalled = false;

  /** @param work runs the rest of the chain and gives the value of the promise. An error of the app leaves it as `Thrown` */
  constructor(work: () => unknown) {
    super('the second value of a handler, which leads to the next handler');
    this.#work = work;
  }

  /** Every request may call it. */
  override assertCallable(): void {}

  override call(_receiver: unknown, _values: Values, line: Line): Pending {
    calls.goOn(line);
    // The error of Hono is one that no code of the app made, and a real `catch` sees it.
    if (this.#isCalled) refuse(`a function of the app calls next() a second time, and Hono throws an error of its own then${line.describe()}`);
    this.#isCalled = true;
    // The rest of the chain can write, and nobody looks for the case where it does not.
    const pending = new Pending(this.#result(), true);
    calls.current?.add(pending);
    return pending;
  }

  #result(): Result {
    try {
      return { value: this.#work() };
    } catch (error) {
      if (error instanceof Thrown) return error;
      throw error;
    }
  }
}
