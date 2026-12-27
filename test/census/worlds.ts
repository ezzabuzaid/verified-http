import { setTimeout as sleep } from 'node:timers/promises';

/** What is around a handler while the judge runs a snippet. Its disposer puts everything back. */
export interface World extends Disposable {
  /** Request 0 is the check run. The plain runs are the requests from 1. */
  enter(request: number): Promise<void>;
}

/** Between the check run and the plain runs the clock moves on. An environment variable and a global change with each request. */
export class MovingWorld implements World {
  readonly #variable = process.env['CENSUS'];
  readonly #milliseconds: number;

  /** @param milliseconds how far the clock moves: more than one step of the clock that the snippet reads */
  constructor(milliseconds: number) {
    this.#milliseconds = milliseconds;
  }

  async enter(request: number): Promise<void> {
    if (request === 1) await sleep(this.#milliseconds);
    process.env['CENSUS'] = String(request);
    Reflect.set(globalThis, 'census', request);
  }

  [Symbol.dispose](): void {
    if (this.#variable === undefined) delete process.env['CENSUS'];
    else process.env['CENSUS'] = this.#variable;
    Reflect.deleteProperty(globalThis, 'census');
  }
}

/** The machine is in another time zone at each request, and never in UTC: there a local hour is the same as an hour in UTC. */
export class TravellingWorld implements World {
  readonly #home = process.env['TZ'];

  async enter(request: number): Promise<void> {
    process.env['TZ'] = request % 2 === 1 ? 'Asia/Amman' : 'America/New_York';
  }

  [Symbol.dispose](): void {
    if (this.#home === undefined) delete process.env['TZ'];
    else process.env['TZ'] = this.#home;
  }
}

/** The snippet itself writes the property `census` on a global object. */
export class WrittenWorld implements World {
  async enter(): Promise<void> {}

  [Symbol.dispose](): void {
    Reflect.deleteProperty(globalThis, 'census');
    Reflect.deleteProperty(Array.prototype, 'census');
  }
}

/** The snippet prints, and nobody has to read it. */
export class QuietWorld implements World {
  readonly #log = console.log;

  async enter(): Promise<void> {
    console.log = () => {};
  }

  [Symbol.dispose](): void {
    console.log = this.#log;
  }
}
