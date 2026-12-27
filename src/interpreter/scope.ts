import { ages } from './ages.ts';
import { calls } from './calls.ts';
import { Thrown } from './completion.ts';
import type { Line } from './tree.ts';

/** One variable. Everything that sees the variable shares its cell. */
export class Cell {
  readonly #name: string;
  readonly #isConst: boolean;
  readonly #madeAt = ages.next();
  /** Nothing until the declaration ran. A variable that holds `undefined` has a content. */
  #content: { readonly value: unknown } | undefined;

  constructor(name: string, isConst: boolean) {
    this.#name = name;
    this.#isConst = isConst;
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
    return this.#ready().value;
  }

  /** An assignment. It fails before the declaration ran, and always for a constant, as in JavaScript. */
  write(value: unknown, line: Line): void {
    this.#ready();
    if (this.#isConst) throw new Thrown(new TypeError('Assignment to constant variable.'));
    calls.change(this.#madeAt, `the variable "${this.#name}"`, line);
    this.#content = { value };
  }

  /** A variable of its own that starts with what this one holds now. */
  copy(): Cell {
    const copy = new Cell(this.#name, this.#isConst);
    copy.#content = this.#content;
    return copy;
  }

  #ready(): { readonly value: unknown } {
    if (!this.#content) throw new Thrown(new ReferenceError(`Cannot access '${this.#name}' before initialization`));
    return this.#content;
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
  declare(name: string, isConst = false): void {
    this.#cells.set(name, new Cell(name, isConst));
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
  find(name: string): Cell | undefined {
    return this.#cells.get(name) ?? this.#parent?.find(name);
  }
}
