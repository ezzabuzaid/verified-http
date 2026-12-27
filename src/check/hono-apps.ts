import { HonoBase } from 'hono/hono-base';
import { checkSessionOf } from '../app/check-session.ts';
import { executions } from './execution.ts';
import type { Executions } from './execution.ts';
import { handlerCalls } from './handler-calls.ts';
import { requestGuard } from './request-guard.ts';
import { workingFunctions } from './working-functions.ts';

type ErrorHandler = (...parts: unknown[]) => unknown;

/**
 * Sees each error that ends a handler of a Hono app. Hono gives such an error only to the error handler of the app, which answers it as it likes.
 * So each app that the code makes is watched: its error handler tells the checker first, also the one that Hono itself gives to a new app.
 * It also runs each handler of these apps in a call of its own, and remembers which entries of `app.routes` are middleware.
 */
export class HonoApps {
  readonly #executions: Executions;
  readonly #watched = new WeakSet<object>();
  readonly #defined = new WeakSet<object>();
  readonly #routers = new WeakSet<object>();
  /** The entries of `use`. Hono lists them among the routes, with the method ALL, as it lists those of `all`. */
  readonly #middleware = new WeakSet<object>();
  /** Hono compares or copies an error handler now, so it must get the handler itself. */
  #isPlain = false;

  constructor(runs: Executions) {
    this.#executions = runs;
  }

  /** The app of `defineApp`: the only one that a file may export. */
  define(app: object): void {
    this.watch(app);
    this.#defined.add(app);
  }

  isDefined(app: object): boolean {
    return this.#defined.has(app);
  }

  /** Whether an entry of `app.routes` is a middleware of `use`. */
  isMiddleware(entry: object): boolean {
    return this.#middleware.has(entry);
  }

  /** Watches a value when it is a Hono app. */
  watch(app: unknown): void {
    if (!(app instanceof HonoBase) || this.#watched.has(app)) return;
    this.#watched.add(app);
    // The constructor of a class of the app can have called `onError` already.
    let handler: ErrorHandler = app['errorHandler'];
    const { route, basePath, fetch, use } = app;
    const seen: ErrorHandler = (error, ...rest) => {
      this.#executions.failed(error);
      return this.#handle(() => handler(error, ...rest));
    };
    const answer = (request: unknown, env: unknown, ...rest: unknown[]): unknown => {
      // Without the session, `input()` would take the empty body of the stand-in for the body of a client.
      if (this.#executions.isInRun && !checkSessionOf(env)) this.#executions.refuse('a request is given to a Hono app without the whole of c.env, so the checker cannot give it a body');
      return requestGuard.passOn(request, (real) => Reflect.apply(fetch, app, [real, env, ...rest]));
    };
    workingFunctions.handOut(answer);
    this.#watchRouter(app.router);
    Object.defineProperties(app, {
      fetch: { value: answer },
      use: {
        value: (...parts: unknown[]) => {
          const before = app.routes.length;
          Reflect.apply(use, app, parts);
          for (const added of app.routes.slice(before)) this.#middleware.add(added);
          return app;
        },
      },
      errorHandler: {
        configurable: false,
        get: () => (this.#isPlain ? handler : seen),
        set: () => this.#executions.refuse('a write of "errorHandler" of a Hono app, which is private. Use onError()'),
      },
      onError: {
        value: (next: ErrorHandler) => {
          handler = next;
          return app;
        },
      },
      // An app without a handler of its own leaves its errors to the app above it. Hono knows it by the handler that each new app has.
      route: {
        value: (path: string, below: typeof app) => {
          this.watch(below);
          const before = app.routes.length;
          const copied = [...below.routes];
          this.#plainly(() => Reflect.apply(route, app, [path, below]));
          // Hono makes a new entry for each entry of the app below, in the same order.
          copied.forEach((entry, index) => {
            const copy = app.routes[before + index];
            if (copy && this.#middleware.has(entry)) this.#middleware.add(copy);
          });
          return app;
        },
      },
      // The result is a new app with the same routes and a copy of the handler.
      basePath: {
        value: (path: string) => {
          const based: object = this.#plainly(() => Reflect.apply(basePath, app, [path]));
          if (this.isDefined(app)) this.define(based);
          else this.watch(based);
          return based;
        },
      },
    });
  }

  /** Runs a handler, and tells the run when it answered. */
  #handle(work: () => unknown): unknown {
    const run = this.#executions.current();
    return handlerCalls.handle(work, () => run?.answered());
  }

  /**
   * Each handler that Hono adds to the router runs in a call of its own, so the guard of the request knows whether code of the app runs in it, and late work is known.
   * Hono calls a handler with the context and with a new `next`.
   */
  #watchRouter(router: HonoBase['router']): void {
    if (this.#routers.has(router)) return;
    this.#routers.add(router);
    const { add } = router;
    Object.defineProperty(router, 'add', {
      value: (method: string, path: string, [handler, entry]: [(...parts: unknown[]) => unknown, unknown]) => {
        const called = (context: unknown, next: unknown): unknown => {
          workingFunctions.handOut(next);
          return this.#handle(() => handler(context, next));
        };
        Reflect.apply(add, router, [method, path, [called, entry]]);
      },
    });
  }

  /** The work of Hono here has no `await`, so no request is answered in between. */
  #plainly<Result>(work: () => Result): Result {
    const outer = this.#isPlain;
    this.#isPlain = true;
    try {
      return work();
    } finally {
      this.#isPlain = outer;
    }
  }
}

export const honoApps = new HonoApps(executions);
