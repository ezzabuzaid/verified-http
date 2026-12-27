import { Thrown } from './completion.ts';

/** One variable. Everything that sees the variable shares its cell. */
export class Cell {
  readonly #name: string;
  /** Nothing until the declaration ran. A variable that holds `undefined` has a content. */
  #content: { readonly value: unknown } | undefined;

  constructor(name: string) {
    this.#name = name;
  }

  initialize(value: unknown): void {
    this.#content = { value };
  }

  /** Whether the declaration ran, so that a read gives a value. */
  get isReady(): boolean {
    return this.#content !== undefined;
  }

  /** A read before the declaration ran is an error of the app, with the words of JavaScript. */
  read(): unknown {
    if (!this.#content) throw new Thrown(new ReferenceError(`Cannot access '${this.#name}' before initialization`));
    return this.#content.value;
  }
}

/** The variables of one run of a function or a block, and the scope around it. */
export class Scope {
  readonly #cells = new Map<string, Cell>();
  readonly #parent: Scope | undefined;

  constructor(parent?: Scope) {
    this.#parent = parent;
  }

  /** Makes a variable that has no value yet. */
  declare(name: string): void {
    this.#cells.set(name, new Cell(name));
  }

  /** The declaration of a variable of this scope runs. */
  initialize(name: string, value: unknown): void {
    const cell = this.#cells.get(name);
    if (!cell) throw new TypeError(`the interpreter runs the declaration of "${name}" in a scope that did not declare it`);
    cell.initialize(value);
  }

  /** The nearest variable with this name. */
  find(name: string): Cell | undefined {
    return this.#cells.get(name) ?? this.#parent?.find(name);
  }
}
