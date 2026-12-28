import { types } from 'node:util';
import { isPlainDate, outsideOf } from '../check/contents.ts';
import { executions, refuse } from '../check/execution.ts';
import type { Execution } from '../check/execution.ts';
import { isIterator, partsOf } from './looks.ts';
import type { Line } from './tree.ts';

/** How many calls, and how many turns of loops, the code of one file may take. They are the limits of a run of a handler. */
const MOST_STEPS = 1_000;

/** A variable that the code of a module made. */
export class StateVariable {
  readonly name: string;
  readonly #line: Line;

  constructor(name: string, line: Line) {
    this.name = name;
    this.#line = line;
  }

  describe(): string {
    return `the variable "${this.name}" of the module${this.#line.describe()}`;
  }
}

/** A list, an object, a map, a set or a date that the code of a module made. */
export class StateObject {
  /** Where the code made it. Nothing for an object that nobody told of. */
  readonly #line: Line | undefined;
  /** The first variable that held it. */
  #name: string | undefined;
  /** The library that got it from the app. From then on both can change it. */
  #library: string | undefined;

  constructor(line: Line | undefined) {
    this.#line = line;
  }

  heldBy(name: string): void {
    this.#name ??= name;
  }

  givenTo(library: string): void {
    this.#library ??= library;
  }

  get library(): string | undefined {
    return this.#library;
  }

  describe(): string {
    return `${this.#name === undefined ? 'an object' : `the object in "${this.#name}"`} of the module${this.#line?.describe() ?? ''}`;
  }
}

/** Something that outlives a request, so one request can find there what another one left. */
export type StateItem = StateVariable | StateObject;

/**
 * What one path of a handler did with the state of the modules. The items are the same objects on every path and in every route of an app.
 * So a route that reads an item which any route writes can lose its verdict.
 */
export class StateAccess {
  /** Each variable that can be assigned, and each object, that the path could read. An object stands here with everything in it, because one call such as `JSON.stringify` reads all of it. */
  readonly reads = new Set<StateItem>();
  /** What the path tried to change. The write is refused, so a path has one at most. */
  readonly writes = new Set<StateItem>();
}

/** The calls and turns that the code of one file may still take. */
class Steps {
  #calls = MOST_STEPS;
  #turns = MOST_STEPS;

  countCall(line: Line): void {
    this.#calls -= 1;
    if (this.#calls < 0) refuse(`the code of a module called the functions of the app more than 1,000 times${line.describe()}`);
  }

  countTurn(line: Line): void {
    this.#turns -= 1;
    if (this.#turns < 0) refuse(`a loop in the code of a module ran for more than 1,000 turns${line.describe()}`);
  }
}

/** Knows what the code of the modules made, and which path of a handler reads it or tries to change it. */
class ModuleState {
  /** The steps of the file that is evaluated now. Nothing is here while a handler runs. */
  #steps: Steps | undefined;
  readonly #objects = new WeakMap<object, StateObject>();
  /** The objects of a module that nobody told of. The interpreter does not look into them, so `objectOf` does not know them. */
  readonly #strangers = new WeakMap<object, StateObject>();
  readonly #accesses = new WeakMap<Execution, StateAccess>();
  /** The access of the invariant that is evaluated now. It belongs to no run. */
  #ofInvariant: StateAccess | undefined;

  /** Evaluates the code of one file. */
  load(work: () => void): void {
    if (this.#steps || executions.current()) throw new TypeError('the interpreter evaluates a module inside another module or inside a run of a handler');
    this.#steps = new Steps();
    try {
      work();
    } finally {
      this.#steps = undefined;
    }
  }

  /** The count for the code that runs now, when it is the code of a module. */
  get steps(): Steps | undefined {
    return this.#steps;
  }

  get isLoading(): boolean {
    return this.#steps !== undefined;
  }

  /** The running code makes a variable. Gives nothing when it belongs to a request. */
  newVariable(name: string, line: Line): StateVariable | undefined {
    return this.isLoading ? new StateVariable(name, line) : undefined;
  }

  /** The running code made this object now. */
  made(object: object, line: Line): void {
    if (this.isLoading) this.#objects.set(object, new StateObject(line));
  }

  /**
   * A function of JavaScript, or a step of an iterator, made this result now. `JSON.parse` and `Object.entries` make the objects inside it too.
   * @param isShared whether an object belongs to JavaScript itself, as `Math` does
   */
  madeInside(result: unknown, line: Line, isShared: (value: unknown) => boolean): void {
    if (!this.isLoading || typeof result !== 'object' || result === null) return;
    const waiting = [...partsOf(result)];
    while (waiting.length > 0) {
      const part = waiting.pop();
      // No such function makes an error. One that nobody told of has the words of JavaScript, and an object that is known here can be read.
      if (typeof part !== 'object' || part === null || this.#objects.has(part) || isShared(part) || types.isNativeError(part) || !(outsideOf(part) === 'plain' || isPlainDate(part))) continue;
      this.#objects.set(part, new StateObject(line));
      for (const each of partsOf(part)) waiting.push(each);
    }
  }

  /** What is known of an object that a module made. Gives nothing for every other value. */
  objectOf(value: unknown): StateObject | undefined {
    return typeof value === 'object' && value !== null ? this.#objects.get(value) : undefined;
  }

  accessOf(execution: Execution): StateAccess {
    const access = this.#accesses.get(execution) ?? new StateAccess();
    this.#accesses.set(execution, access);
    return access;
  }

  /** Evaluates an invariant, and gives what it did with the state beside its result. */
  watchInvariant<Result>(evaluate: () => Result): { readonly result: Result; readonly access: StateAccess } {
    const outer = this.#ofInvariant;
    const access = new StateAccess();
    this.#ofInvariant = access;
    try {
      return { result: evaluate(), access };
    } finally {
      this.#ofInvariant = outer;
    }
  }

  /** Who hears what the running code does with the state. Nobody does while a module loads. */
  get #access(): StateAccess | undefined {
    const execution = executions.current();
    return execution ? this.accessOf(execution) : this.#ofInvariant;
  }

  /**
   * The running code reads a variable of a module.
   * @param variable nothing for a constant, which nobody can assign
   */
  read(variable: StateVariable | undefined, value: unknown): void {
    const reads = this.#access?.reads;
    if (!reads) return;
    if (variable) reads.add(variable);
    const waiting: unknown[] = [value];
    while (waiting.length > 0) {
      const part = waiting.pop();
      const item = this.objectOf(part) ?? this.#unregistered(part);
      if (!item || reads.has(item)) continue;
      reads.add(item);
      for (const each of partsOf(part as object)) waiting.push(each);
    }
  }

  /**
   * An object that a variable of a module leads to, and that nobody told of when it was made. No request can put one there, because it can write neither the variable nor an object of the module.
   * So the object is older than every request, and it counts as state like the others. Who forgets to register an object costs a reason its line, and never hides a read.
   */
  #unregistered(value: unknown): StateObject | undefined {
    if (typeof value !== 'object' || value === null || !(outsideOf(value) === 'plain' || isPlainDate(value) || isIterator(value))) return undefined;
    // Every path and every route finds the same item.
    const item = this.#strangers.get(value) ?? new StateObject(undefined);
    this.#strangers.set(value, item);
    return item;
  }

  /** The running code changes something of a module. Only the code of a module may do that, and only as long as no library has it too. */
  change(item: StateItem, line: Line): void {
    if (this.isLoading) {
      if (item instanceof StateObject && item.library !== undefined) refuse(`the code changes ${item.describe()}, which ${item.library} got before${line.describe()}`);
      return;
    }
    this.#access?.writes.add(item);
    refuse(`a request changes ${item.describe()}, and a later request finds the change${line.describe()}`);
  }
}

export const moduleState = new ModuleState();
