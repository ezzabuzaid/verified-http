import { refuse } from '../../check/execution.ts';
import type { DatabaseSchema, TableSchema } from '../../schema/database-schema.ts';
import type { BoolTerm, IntTerm, Smt } from '../../smt/smt.ts';
import { columnForm } from '../../symbolic/linear-form.ts';
import { describe, impersonate, symbolicRecord } from '../../symbolic/symbolic.ts';
import { conditionTerm, SymbolicBoolean } from '../../symbolic/symbolic-boolean.ts';
import { SymbolicInteger } from '../../symbolic/symbolic-integer.ts';
import type { AnyRow, TableView } from '../table.ts';
import type { RowFact } from './sum-lemmas.ts';
import type { TableState } from './table-state.ts';

type Values = Readonly<Record<string, unknown>>;
type Condition = (row: AnyRow) => boolean;

/** Reads one symbolic table for an invariant: a row, a total, a count. Every kind of view shares it. */
class TableReader {
  readonly name: string;
  readonly smt: Smt;
  readonly state: TableState;
  readonly #schema: TableSchema;

  constructor(name: string, schema: TableSchema, smt: Smt, state: TableState) {
    this.name = name;
    this.#schema = schema;
    this.smt = smt;
    this.state = state;
  }

  /** The row with this id. Each whole-number column remembers which column it is, for the lemmas about totals. */
  row(id: IntTerm, rowName: string): AnyRow {
    const columns = this.#schema.names().map((column) => {
      const kind = this.#schema.kind(column);
      return [column, kind.symbolic(this.smt, this.state.column(column).at(id), undefined, kind.summable ? columnForm(rowName, column) : undefined)] as const;
    });
    return symbolicRecord<AnyRow>([...columns, ['id', new SymbolicInteger(this.smt, id, undefined)]]);
  }

  has(id: number): boolean {
    return impersonate<boolean>(new SymbolicBoolean(this.smt, this.state.exists.at(this.#id(id)), undefined));
  }

  sum(column: string, group?: Values): number {
    const chosen = this.#schema.group(group);
    const total = chosen ? this.state.groupTotal(chosen.by, column)?.at(this.#id(chosen.key)) : this.state.total(column);
    return impersonate<number>(new SymbolicInteger(this.smt, total ?? refuse(`the column "${column}" has no total`), undefined));
  }

  count(group?: Values): number {
    const chosen = this.#schema.group(group);
    const count = chosen ? this.state.groupCount(chosen.by)?.at(this.#id(chosen.key)) : this.state.count;
    return impersonate<number>(new SymbolicInteger(this.smt, count ?? refuse('no count for this group'), undefined));
  }

  #id(value: unknown): IntTerm {
    if (value instanceof SymbolicInteger) return value.term;
    if (typeof value === 'number' && Number.isSafeInteger(value)) return this.smt.intValue(value);
    return refuse(`an id is a whole number, but the value is a ${describe(value)}`);
  }
}

/** A view that says "every row" as the solver's "for all ids". It is exact, and the solver can be slow on it. */
class QuantifiedTableView implements TableView<AnyRow> {
  readonly #reader: TableReader;
  readonly #rowFacts: RowFact[];

  constructor(reader: TableReader, rowFacts: RowFact[]) {
    this.#reader = reader;
    this.#rowFacts = rowFacts;
  }

  every(condition: Condition): boolean {
    const { smt, state, name } = this.#reader;
    const rowName = smt.fresh(`any ${name} row`);
    const id = smt.int(rowName);
    const result: unknown = condition(this.#reader.row(id, rowName));
    if (result instanceof SymbolicBoolean) this.#rowFacts.push(...result.rowFacts.map((form) => ({ table: name, row: rowName, form })));
    return impersonate<boolean>(new SymbolicBoolean(smt, smt.forAll(id, smt.implies(state.exists.at(id), conditionTerm(smt, result))), undefined));
  }

  some(condition: Condition): boolean {
    const { smt, state, name } = this.#reader;
    const rowName = smt.fresh(`some ${name} row`);
    const id = smt.int(rowName);
    return impersonate<boolean>(new SymbolicBoolean(smt, smt.exists(id, smt.and(state.exists.at(id), conditionTerm(smt, condition(this.#reader.row(id, rowName))))), undefined));
  }

  has(id: number): boolean {
    return this.#reader.has(id);
  }

  sum(column: string, group?: Values): number {
    return this.#reader.sum(column, group);
  }

  count(group?: Values): number {
    return this.#reader.count(group);
  }
}

/** What the invariants see of a symbolic database in one state, said with "for all ids". */
export class SymbolicView {
  /** What the invariants said about each row, in a form that the lemmas about totals can use. */
  readonly rowFacts: RowFact[] = [];
  readonly #tables: Readonly<Record<string, TableView<AnyRow>>>;

  constructor(smt: Smt, schema: DatabaseSchema, states: ReadonlyMap<string, TableState>) {
    this.#tables = Object.fromEntries(
      [...states].map(([name, state]) => [name, new QuantifiedTableView(new TableReader(name, schema.table(name), smt, state), this.rowFacts)]),
    );
  }

  tables(): Readonly<Record<string, TableView<AnyRow>>> {
    return this.#tables;
  }
}

/** The rows of each table that a proof names. */
export type NamedRows = (table: string) => readonly IntTerm[];

/** A view that takes "every row" as true: it says the condition of each row that the proof names. */
class AssumedTableView implements TableView<AnyRow> {
  readonly #reader: TableReader;
  readonly #rows: NamedRows;

  constructor(reader: TableReader, rows: NamedRows) {
    this.#reader = reader;
    this.#rows = rows;
  }

  every(condition: Condition): boolean {
    const { smt, state, name } = this.#reader;
    const each = this.#rows(name).map((id) => smt.implies(state.exists.at(id), conditionTerm(smt, condition(this.#reader.row(id, 'row')))));
    return impersonate<boolean>(new SymbolicBoolean(smt, smt.and(...each), undefined, [], true));
  }

  some(condition: Condition): boolean {
    const { smt, state, name } = this.#reader;
    const id = smt.int(smt.fresh(`some ${name} row`));
    return impersonate<boolean>(new SymbolicBoolean(smt, smt.exists(id, smt.and(state.exists.at(id), conditionTerm(smt, condition(this.#reader.row(id, 'row'))))), undefined, [], true));
  }

  has(id: number): boolean {
    return this.#reader.has(id);
  }

  sum(column: string, group?: Values): number {
    return this.#reader.sum(column, group);
  }

  count(group?: Values): number {
    return this.#reader.count(group);
  }
}

/** A view for a statement that the proof tries to break: "every row" becomes one row that may break it. */
class RefutedTableView implements TableView<AnyRow> {
  readonly #reader: TableReader;
  readonly #rows: NamedRows;
  readonly #view: NamedRowsView;

  constructor(reader: TableReader, rows: NamedRows, view: NamedRowsView) {
    this.#reader = reader;
    this.#rows = rows;
    this.#view = view;
  }

  every(condition: Condition): boolean {
    const { smt, state, name } = this.#reader;
    const suspect = this.#view.suspect(name, this.#rows(name));
    return impersonate<boolean>(new SymbolicBoolean(smt, smt.implies(state.exists.at(suspect), conditionTerm(smt, condition(this.#reader.row(suspect, 'row')))), undefined, [], true));
  }

  some(condition: Condition): boolean {
    const { smt, state, name } = this.#reader;
    const named = this.#rows(name);
    const each = named.map((id) => smt.and(state.exists.at(id), conditionTerm(smt, condition(this.#reader.row(id, 'row')))));
    return impersonate<boolean>(new SymbolicBoolean(smt, smt.or(...each), undefined, [], true));
  }

  has(id: number): boolean {
    return this.#reader.has(id);
  }

  sum(column: string, group?: Values): number {
    return this.#reader.sum(column, group);
  }

  count(group?: Values): number {
    return this.#reader.count(group);
  }
}

/** The classes of all views that an invariant can get in a proof. */
export const tableViews = [QuantifiedTableView, AssumedTableView, RefutedTableView] as const;

/**
 * The invariants said about named rows only, without "for all ids".
 * A request changes a few rows, so a proof needs each invariant only for those rows and for one row that may break it.
 * This is the standard way to decide statements about arrays, and the solver answers it fast.
 */
export class NamedRowsView {
  /** The new rows that may break the statement, by table. A proof also names them when it assumes the invariants. */
  readonly suspects = new Map<string, IntTerm[]>();
  /** What makes a new suspect row differ from every row that the request names. */
  readonly sideConditions: BoolTerm[] = [];
  readonly #smt: Smt;
  readonly #schema: DatabaseSchema;
  readonly #case: number;
  #cases = 1;
  #asked = false;

  /**
   * @param caseIndex which case of the first "every row" this view stands for.
   * The row that may break a statement is one of the rows that the request names, or another row.
   * The solver is fast on each of these cases and slow on all of them at once, so a proof asks one case at a time.
   */
  constructor(smt: Smt, schema: DatabaseSchema, caseIndex: number) {
    this.#smt = smt;
    this.#schema = schema;
    this.#case = caseIndex;
  }

  /** How many cases the first "every row" has. Known after the statement was read once. */
  get cases(): number {
    return this.#cases;
  }

  /** The row that may break one "every row" of the statement. */
  suspect(table: string, named: readonly IntTerm[]): IntTerm {
    const candidates = [...new Map(named.map((row) => [String(row), row])).values()];
    const isFirst = !this.#asked;
    this.#asked = true;
    if (isFirst) this.#cases = candidates.length + 1;
    const chosen = isFirst ? candidates[this.#case] : undefined;
    if (chosen) return chosen;
    const another = this.#smt.int(this.#smt.fresh(`another ${table} row`));
    this.suspects.set(table, [...(this.suspects.get(table) ?? []), another]);
    if (isFirst) this.sideConditions.push(...candidates.map((row) => this.#smt.not(this.#smt.equal(another, row))));
    return another;
  }

  assumed(states: ReadonlyMap<string, TableState>, rows: NamedRows): Readonly<Record<string, TableView<AnyRow>>> {
    return Object.fromEntries([...states].map(([name, state]) => [name, new AssumedTableView(this.#reader(name, state), rows)]));
  }

  refuted(states: ReadonlyMap<string, TableState>, rows: NamedRows): Readonly<Record<string, TableView<AnyRow>>> {
    return Object.fromEntries([...states].map(([name, state]) => [name, new RefutedTableView(this.#reader(name, state), rows, this)]));
  }

  #reader(name: string, state: TableState): TableReader {
    return new TableReader(name, this.#schema.table(name), this.#smt, state);
  }
}
