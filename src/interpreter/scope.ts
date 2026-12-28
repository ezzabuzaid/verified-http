import { ages } from './ages.ts';
import { calls } from './calls.ts';
import { Thrown } from './completion.ts';
import { moduleState } from './module-state.ts';
import type { StateVariable } from './module-state.ts';
import type { Line } from './tree.ts';

/** A name that code can read, and what stands behind it. */
export interface Binding {
  /** Whether a read gives a value. */
  readonly isReady: boolean;
  read(): unknown;
  write(value: unknown, line: Line): void;
}

const CONSTANT = 'Assignment to constant variable.';

/** What an assignment to a variable does. For a variable that is `never assigned` the reader saw that no code of its file has one, and no other code can. */
export type VariableKind = 'constant' | 'never assigned' | 'variable';

/** One variable. Everything that sees the variable shares its cell. */
export class Cell implements Binding {
  readonly #name: string;
  readonly #kind: VariableKind;
  readonly #line: Line;
  readonly #madeAt = ages.next();
  /** What the paths of a handler say of the variable, when the code of a module made it. */
  readonly #state: StateVariable | undefined;
  /** Nothing until the declaration ran. A variable that holds `undefined` has a content. */
  #content: { readonly value: unknown } | undefined;

  constructor(name: string, kind: VariableKind, line: Line) {
    this.#name = name;
    this.#kind = kind;
    this.#line = line;
    this.#state = moduleState.newVariable(name, line);
  }

  initialize(value: unknown): void {
    this.#content = { value };
    if (this.#state) moduleState.objectOf(value)?.heldBy(this.#name);
  }

  /** Whether the declaration ran, so that a read gives a value. */
  get isReady(): boolean {
    return this.#content !== undefined;
  }

  /** A read before the declaration ran is an error of the app, with the words of JavaScript. */
  read(): unknown {
    const { value } = this.#ready();
    if (this.#state) moduleState.read(this.#kind === 'variable' ? this.#state : undefined, value);
    return value;
  }

  /** An assignment. It fails before the declaration ran, and always for a constant, as in JavaScript. */
  write(value: unknown, line: Line): void {
    this.#ready();
    if (this.#kind === 'constant') throw new Thrown(new TypeError(CONSTANT));
    if (this.#kind === 'never assigned') throw new TypeError(`the reader did not see an assignment to "${this.#name}"${line.describe()}`);
    calls.change(this.#madeAt, `the variable "${this.#name}"`, line, this.#state);
    this.initialize(value);
  }

  /** A variable of its own that starts with what this one holds now. */
  copy(): Cell {
    const copy = new Cell(this.#name, this.#kind, this.#line);
    copy.#content = this.#content;
    return copy;
  }

  #ready(): { readonly value: unknown } {
    if (!this.#content) throw new Thrown(new ReferenceError(`Cannot access '${this.#name}' before initialization`));
    return this.#content;
  }
}

/** What another file or a library exports, as the file that imports it sees it: always the value of now, and never written. */
class Imported implements Binding {
  readonly #exported: Binding;

  constructor(exported: Binding) {
    this.#exported = exported;
  }

  get isReady(): boolean {
    return this.#exported.isReady;
  }

  read(): unknown {
    return this.#exported.read();
  }

  write(): never {
    throw new Thrown(new TypeError(CONSTANT));
  }
}

/** The exports of a file as one value: `import * as rules from './rules.ts'`. */
export class ModuleNamespace {
  readonly #exports: ReadonlyMap<string, Binding>;

  constructor(exports: ReadonlyMap<string, Binding>) {
    this.#exports = exports;
  }

  /** The value of an export now, or `undefined` for a name that the file does not export. */
  read(name: string): unknown {
    return this.#exports.get(name)?.read();
  }
}

/** The variables of one run of a function or a block, and the scope around it. */
export class Scope {
  readonly #cells = new Map<string, Cell>();
  /** Only the scope of a file has some. */
  readonly #imports = new Map<string, Binding>();
  readonly #parent: Scope | undefined;

  constructor(parent?: Scope) {
    this.#parent = parent;
  }

  /** Makes a variable that has no value yet. @param line where its declaration stands */
  declare(name: string, line: Line, kind: VariableKind = 'variable'): void {
    this.#cells.set(name, new Cell(name, kind, line));
  }

  import(name: string, exported: Binding): void {
    this.#imports.set(name, new Imported(exported));
  }

  /** The same variables again, each with its value of now. Each turn of a `for` has its own, so a function that one turn made does not see the next turn. */
  copy(): Scope {
    const copy = new Scope(this.#parent);
    for (const [name, cell] of this.#cells) copy.#cells.set(name, cell.copy());
    return copy;
  }

  /** The declaration of a variable of this scope runs. */
  initialize(name: string, value: unknown): void {
    const cell = this.#cells.get(name);
    if (!cell) throw new TypeError(`the interpreter runs the declaration of "${name}" in a scope that did not declare it`);
    cell.initialize(value);
  }

  /** The nearest variable with this name. */
  find(name: string): Binding | undefined {
    return this.#cells.get(name) ?? this.#imports.get(name) ?? this.#parent?.find(name);
  }
}
