import { isPlainDate } from '../check/contents.ts';
import { describeError } from '../check/ending.ts';
import { refuse } from '../check/execution.ts';
import { Refusal } from '../check/refusal.ts';
import { sweepOf } from '../store/symbolic/swept-rows.ts';
import { SymbolicTable } from '../store/symbolic/symbolic-table.ts';
import { tableViews } from '../store/symbolic/symbolic-view.ts';
import { StoreRejection } from '../store/table.ts';
import type { AnyRow, TableView } from '../store/table.ts';
import { impersonate } from '../symbolic/symbolic.ts';
import { calls, isFullStack } from './calls.ts';
import { Thrown } from './completion.ts';
import type { Method } from './natives.ts';
import { Pending } from './pending.ts';
import type { Result } from './pending.ts';
import { fieldsOf } from './properties.ts';
import { conditionInInvariant, filterOf, Rows } from './rows.ts';
import type { Line } from './tree.ts';
import { kindOf } from './values.ts';

// The one place that calls the store for an app.

type Values = readonly unknown[];

/** One method of a table. */
interface TableCall {
  readonly writes: boolean;
  answer(table: SymbolicTable, values: Values, line: Line): unknown;
}

function reading(answer: TableCall['answer']): TableCall {
  return { writes: false, answer };
}

function writing(answer: TableCall['answer']): TableCall {
  return { writes: true, answer };
}

/** The store itself refuses an id that is no whole number. */
const idOf = (value: unknown): number => impersonate<number>(value);

/** The values of a new row. */
function draftOf(value: unknown, line: Line): Readonly<Record<string, unknown>> {
  const fields = fieldsOf(value, line);
  // The row that `insert()` gives has the very date of the app, so a later `setTime` of the app changes the row too.
  if (Object.values(fields).some(isPlainDate)) refuse(`the interpreter does not insert a known date, which the app can still change${line.describe()}`);
  return fields;
}

function columnOf(value: unknown, line: Line): string {
  return typeof value === 'string' ? value : refuse(`the interpreter does not follow a total of a column whose name is ${kindOf(value)}${line.describe()}`);
}

function groupOf(value: unknown, line: Line): Readonly<Record<string, unknown>> | undefined {
  return value === undefined ? undefined : fieldsOf(value, line);
}

const TABLE_CALLS: ReadonlyMap<unknown, TableCall> = new Map<unknown, TableCall>([
  ['get', reading((table, [id]) => table.get(idOf(id)))],
  ['insert', writing((table, [values], line) => table.insert(draftOf(values, line)))],
  ['update', writing((table, [id, changes], line) => table.update(idOf(id), fieldsOf(changes, line)))],
  ['delete', writing((table, [id]) => table.delete(idOf(id)))],
  ['where', reading((table, [filter], line) => new Rows(sweepOf(table.where(filterOf(filter, 'where()', line))), line))],
  ['some', reading((table, [filter], line) => table.some(filterOf(filter, 'some()', line)))],
  ['sum', reading((table, [column, group], line) => table.sum(columnOf(column, line), groupOf(group, line)))],
  ['count', reading((table, [group], line) => table.count(groupOf(group, line)))],
]);

/** One method of the table that an invariant gets. It answers at once. */
type ViewCall = (view: TableView<AnyRow>, values: Values, line: Line) => unknown;

const VIEW_CALLS: ReadonlyMap<unknown, ViewCall> = new Map<unknown, ViewCall>([
  ['every', (view, [condition], line) => view.every(conditionInInvariant(condition, 'every()', line))],
  ['some', (view, [condition], line) => view.some(conditionInInvariant(condition, 'some()', line))],
  ['has', (view, [id]) => view.has(idOf(id))],
  ['sum', (view, [column, group], line) => view.sum(impersonate<never>(columnOf(column, line)), groupOf(group, line))],
  ['count', (view, [group], line) => view.count(groupOf(group, line))],
]);

function isView(value: unknown): value is TableView<AnyRow> {
  return tableViews.some((view) => value instanceof view);
}

/** Whether a value is a table of the store, also as an invariant gets it. The app knows it by any name. */
export function isTable(value: unknown): boolean {
  return value instanceof SymbolicTable || isView(value);
}

/** What the store answers. A rejection is an error of the app, and it waits in the promise. */
function resultOf(name: unknown, line: Line, work: () => unknown): Result {
  try {
    return { value: work() };
  } catch (error) {
    if (error instanceof StoreRejection) return new Thrown(error);
    if (error instanceof Refusal || isFullStack(error)) throw error;
    return refuse(`the store has no answer for this call of ${String(name)}() (${describeError(error)})${line.describe()}`);
  }
}

/** The name of each table that a handler can get. */
const tableNames = new WeakMap<object, string>();

/** The tables of one run, by their names. */
export function nameTables(tables: Readonly<Record<string, object>>): void {
  for (const [name, table] of Object.entries(tables)) tableNames.set(table, name);
}

/** Only the handler of a route writes. A request that reaches no handler runs the other functions of the app too, and no proof looks at that request. */
function assertMayWrite(table: SymbolicTable, method: unknown, line: Line): void {
  const { role } = calls;
  if (role === 'middleware') {
    refuse(`a middleware calls ${String(method)}() of the table "${tableNames.get(table)}", and a middleware reads and decides: only the last function of a route writes, and only when it takes no next()${line.describe()}`);
  }
  if (role === 'error handler' || role === 'notFound handler') refuse(`the ${role} of the app calls ${String(method)}() of a table, and it may only read${line.describe()}`);
}

function callTable(table: SymbolicTable, name: unknown, { writes, answer }: TableCall, values: Values, line: Line): Pending {
  calls.startWork(`calls ${String(name)}() of a table`, line);
  if (writes) {
    assertMayWrite(table, name, line);
    calls.changeStore();
  }
  const pending = new Pending(
    resultOf(name, line, () => answer(table, values, line)),
    writes,
  );
  calls.current?.add(pending);
  return pending;
}

/** The method behind `object[name](…)`, when the object belongs to the store. */
export function storeMethod(object: unknown, name: unknown): Method | undefined {
  if (object instanceof SymbolicTable) {
    const call = TABLE_CALLS.get(name);
    return call && ((values, line) => callTable(object, name, call, values, line));
  }
  if (object instanceof Rows) return typeof name === 'string' ? ([callback], line) => object.call(name, callback, line) : undefined;
  if (!isView(object)) return undefined;
  const call = VIEW_CALLS.get(name);
  return call && ((values, line) => call(object, values, line));
}
