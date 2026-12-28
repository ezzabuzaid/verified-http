import * as z from 'zod';
import { refuse } from '../check/execution.ts';
import * as framework from '../index.ts';
import { ColumnKind } from '../schema/columns.ts';
import { DatabaseSchema, TableSchema } from '../schema/database-schema.ts';
import { isAppFunction } from './functions.ts';
import type { AppFunction } from './functions.ts';
import { Foreign, Library } from './library.ts';
import { moduleState } from './module-state.ts';
import type { OwnHandler } from './own-handlers.ts';
import { Registration } from './registration.ts';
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
 * What `defineApp(schema)` gives. It keeps each route in the order of the file, and the last function of `onError()` and of `notFound()`: Hono asks for them when a request runs, so their place in the file does not matter.
 * Every other name, such as `use`, can change what each route does, so it refuses the whole app and is never skipped.
 */
export class AppValue extends FrameworkValue {
  readonly schema: SchemaValue;
  readonly registrations: Registration[] = [];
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
    else if (METHODS.has(key)) this.#addRoute(key, values, line);
    else return this.property(key, line);
    return this;
  }

  #ownHandler(key: string, [handler, ...rest]: Values, line: Line): OwnHandler {
    this.assertInModule(line);
    return isAppFunction(handler) && rest.length === 0 ? { handler, line } : refuse(`the interpreter follows app.${key}() only with one function of the app${line.describe()}`);
  }

  #addRoute(key: string, values: Values, line: Line): void {
    this.assertInModule(line);
    const [path, ...parts] = values;
    if (typeof path !== 'string' || !path.startsWith('/')) return refuse(`the interpreter follows app.${key}() only with a path that is a text and starts with "/"${line.describe()}`);
    const [first] = parts;
    const input = first instanceof InputValue ? first.schema : undefined;
    const [handler, ...rest] = input ? parts.slice(1) : parts;
    const route = { method: key.toUpperCase(), path };
    if (!isAppFunction(handler) || rest.length > 0) return refuse(`the interpreter follows a route only with at most one input() and one function of the app, and ${route.method} ${path} has something else, such as a middleware${line.describe()}`);
    this.registrations.push(new Registration(route, input, handler, line));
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

/** What Hono gives a handler beside the context: a function that goes on to the next handler. A route has one handler here, so nobody may use it. */
export const nextHandler: Foreign = new FrameworkFunction('the second value of a handler, which leads to the next handler', (_values, line) => refuse(`the interpreter does not follow the next handler${line.describe()}`));
