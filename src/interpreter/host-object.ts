import { refuse } from '../check/execution.ts';
import type { Line } from './tree.ts';

/**
 * An object that a request gets from the host, such as its context. A request may hand it on.
 * It answers for the names that it has a meaning for and refuses every other name. A plain object would give `undefined` for those without a word, and a real one does not.
 */
export abstract class HostObject {
  /** What a reason calls it, such as `c.req`. */
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  /** The value of `object[key]`. */
  read(key: string, line: Line): unknown {
    return this.refuseName(key, line);
  }

  /** The call `object[key](…)`. */
  call(key: string, _values: readonly unknown[], line: Line): unknown {
    return this.refuseName(key, line);
  }

  protected refuseName(key: string, line: Line): never {
    return refuse(`the interpreter has no model for "${this.name}.${key}"${line.describe()}`);
  }
}
