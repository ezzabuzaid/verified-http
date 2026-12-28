import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import type { RouteRequests } from './route-requests.ts';

/** What the process of the app gets. */
export interface Order {
  readonly requests: readonly RouteRequests[];
  /** The largest number of requests in a row. */
  readonly depth: number;
  /** A deeper search does not start when all its requests together are more than this. */
  readonly requestLimit: number;
}

/** What the process of the app tells while it works. */
export type Report =
  | { readonly kind: 'started'; readonly route: string }
  | { readonly kind: 'broken'; readonly places: readonly (readonly [place: string, sequence: string])[] }
  | { readonly kind: 'explored'; readonly depth: number; readonly requests: number }
  | { readonly kind: 'finished' };

/** What real requests did to the invariants of one app. */
export interface RealRun {
  /** The shortest sequence of requests that breaks an invariant, for each place that one breaks, such as `POST /tasks / done within total`. */
  readonly broken: ReadonlyMap<string, string>;
  /** The routes that never ended, so they were stopped and left out. */
  readonly stopped: readonly string[];
  /** How far the search went, for a person to read. */
  readonly extent: string;
}

const DEPTH = 3;
const REQUEST_LIMIT = 60_000;
/** For one app, with every new start after a route that never ended. */
const TIME_LIMIT = 60_000;
/** The host ends a request that waits after 50 ms. So a request that takes this long holds the process itself, as an endless loop does. */
const STALL_LIMIT = 5_000;

/** With these, Node.js refuses each write of a file, each use of the network and each new process with an error. So a route that reaches outside fails inside its request, and nothing happens outside. */
const READ_ONLY = ['--permission', '--allow-fs-read=*'];

/** One process that sends requests to one app until it is done, or until a request or the whole search takes too long. */
class Search {
  readonly broken = new Map<string, string>();
  #explored = { depth: 0, requests: 0 };
  #route: string | undefined;
  #lastSign = performance.now();
  #isFinished = false;

  /** Gives the route that never ended, if there is one. */
  async run(file: string, requests: readonly RouteRequests[], deadline: number): Promise<string | undefined> {
    const child = fork(join(import.meta.dirname, 'real-requests-part.ts'), [file], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], execArgv: READ_ONLY });
    const printed = child.stderr ? text(child.stderr) : '';
    const exited = once(child, 'exit');
    child.on('message', (report: Report) => this.#take(report));
    let ended: 'the route' | 'the time' | undefined;
    const watch = setInterval(() => {
      const now = performance.now();
      if (this.#route !== undefined && now - this.#lastSign > STALL_LIMIT) ended = 'the route';
      else if (now > deadline) ended = 'the time';
      // The app can hold its process with a timer or a worker after the last request.
      if (ended || this.#isFinished) child.kill('SIGKILL');
    }, 50);
    try {
      const order: Order = { requests, depth: DEPTH, requestLimit: REQUEST_LIMIT };
      child.send(order);
      await exited;
    } finally {
      clearInterval(watch);
      child.kill('SIGKILL');
    }
    if (!ended && !this.#isFinished) throw new Error(`the real requests to ${file} ended with ${child.signalCode ?? `the code ${child.exitCode}`}, after ${this.#route ?? 'no request'}:\n${await printed}`);
    return ended === 'the route' ? this.#route : undefined;
  }

  get explored(): { readonly depth: number; readonly requests: number } {
    return this.#explored;
  }

  get isFinished(): boolean {
    return this.#isFinished;
  }

  #take(report: Report): void {
    this.#lastSign = performance.now();
    if (report.kind === 'started') this.#route = report.route;
    else if (report.kind === 'broken') for (const [place, sequence] of report.places) this.broken.set(place, this.broken.get(place) ?? sequence);
    else if (report.kind === 'explored') this.#explored = report;
    else this.#isFinished = true;
  }
}

/**
 * Sends real requests to the unchanged app, in every order, through the real host and the SQLite store. The app runs as on a server, in a process of its own.
 * A route that never ends is stopped, and the search starts again without it.
 * @param file the path of the file of the app
 */
export async function sendRealRequests(file: string, requests: readonly RouteRequests[]): Promise<RealRun> {
  const deadline = performance.now() + TIME_LIMIT;
  const broken = new Map<string, string>();
  const stopped: string[] = [];
  while (true) {
    const search = new Search();
    const endless = await search.run(
      file,
      requests.filter(({ method, path }) => !stopped.includes(`${method} ${path}`)),
      deadline,
    );
    for (const [place, sequence] of search.broken) broken.set(place, broken.get(place) ?? sequence);
    if (endless !== undefined) {
      stopped.push(endless);
      continue;
    }
    const { depth, requests: sent } = search.explored;
    const notes = [`every sequence of up to ${depth} requests, ${sent} requests`, ...(search.isFinished ? [] : [`stopped after ${TIME_LIMIT / 1_000} seconds`]), ...stopped.map((route) => `without ${route}, which never ended`)];
    return { broken, stopped, extent: notes.join('; ') };
  }
}
