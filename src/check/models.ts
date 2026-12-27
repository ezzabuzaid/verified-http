import { Context } from 'hono';
import { SymbolicTable } from '../store/symbolic/symbolic-table.ts';
import { tableViews } from '../store/symbolic/symbolic-view.ts';
import { SymbolicDate } from '../symbolic/symbolic-date.ts';
import type { Callee } from './callee.ts';
import type { RequestGuard } from './request-guard.ts';

function methodsOf(prototype: object): unknown[] {
  return Reflect.ownKeys(prototype).filter((key) => key !== 'constructor').map((key) => Reflect.getOwnPropertyDescriptor(prototype, key)?.value);
}

const jsonOf = Reflect.getOwnPropertyDescriptor(Context.prototype, 'json')?.get;

/**
 * Knows the functions that work on symbolic values: the tables of a handler, the views of an invariant, `getTime` of a symbolic date, `c.req.valid` and `c.json`.
 * All but the last are known by identity.
 */
export class Models {
  readonly #requests: RequestGuard;
  readonly #functions: ReadonlySet<unknown> = new Set([...methodsOf(SymbolicTable.prototype), ...tableViews.flatMap((view) => methodsOf(view.prototype)), SymbolicDate.prototype.getTime]);

  constructor(requests: RequestGuard) {
    this.#requests = requests;
  }

  has({ called }: Callee): boolean {
    return this.#functions.has(called) || this.#requests.isReader(called);
  }

  /** `c.json` is a getter of Hono that makes a new function at each read. So it is known by its receiver, its name, and that getter. */
  isJson({ receiver, key }: Callee): boolean {
    if (key !== 'json' || typeof receiver !== 'object' || receiver === null || Reflect.getPrototypeOf(receiver) !== Context.prototype) return false;
    return !Object.hasOwn(receiver, 'json') && jsonOf !== undefined && Reflect.getOwnPropertyDescriptor(Context.prototype, 'json')?.get === jsonOf;
  }
}
