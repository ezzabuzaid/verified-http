import { pathToFileURL } from 'node:url';
import { METHODS } from 'hono/router';
import type { RequestTarget } from '../host/transactional-host.ts';
import type { DatabaseSchema } from '../schema/database-schema.ts';
import { AppLoader } from './app-loader.ts';
import { executions } from './execution.ts';
import type { Route } from './front-end.ts';
import { honoApps } from './hono-apps.ts';
import type { AppModule } from './owner.ts';
import { Rewriter } from './rewriter.ts';
import type { AnyInvariant } from './route-prover.ts';
import { AppFailed, StrayRejections } from './stray-rejections.ts';

/** What the file of an app exports. */
interface AppExports {
  readonly app: RequestTarget & { readonly routes: readonly Route[] };
  readonly schema: DatabaseSchema;
  readonly invariants: Readonly<Record<string, AnyInvariant>>;
}

/** An app that is loaded, and what the checker needs to check it. */
export interface LoadedApp {
  readonly app: RequestTarget;
  /** Each route that answers one method, once. */
  readonly routes: readonly Route[];
  readonly schema: DatabaseSchema;
  readonly invariants: Readonly<Record<string, AnyInvariant>>;
}

/**
 * The routes that answer one method, each of them once. Hono lists a route again for each of its handlers.
 * A route of `app.all` becomes one route for each method that Hono or the app names. A handler cannot treat a method without a name in its own way: it would have to read the method, and that is refused.
 */
function distinctRoutes(entries: readonly Route[]): Route[] {
  const routes = entries.filter((entry) => !honoApps.isMiddleware(entry));
  const named = new Set([...METHODS.map((method) => method.toUpperCase()), ...routes.map((route) => route.method)]);
  named.delete('ALL');
  const byLabel = new Map<string, Route>();
  for (const { method, path } of routes) {
    const answered = method === 'ALL' ? named : [method];
    for (const each of answered) byLabel.set(`${each} ${path}`, { method: each, path });
  }
  return [...byLabel.values()];
}

/** The file of the app that is checked now. Until it is disposed, it takes every rejection that nothing handles. */
export class AppFile implements Disposable {
  readonly #url: string;
  readonly #module: AppModule;
  readonly #strays: StrayRejections;

  /** @param file the path of the file of the app */
  constructor(file: string) {
    this.#url = pathToFileURL(file).href;
    this.#module = executions.app(this.#url);
    this.#strays = new StrayRejections(this.#module);
  }

  /** Loads the app in its rewritten form. */
  async load(): Promise<LoadedApp> {
    const { app, schema, invariants } = await this.#exports().finally(() => this.refuseFailure());
    if (!honoApps.isDefined(app)) {
      throw new AppFailed('the export "app" is not an app that defineApp made, so the checker cannot see its errors. Export the app that defineApp(schema) gives, and add any other Hono app to it with app.route()');
    }
    return { app, routes: distinctRoutes(app.routes), schema, invariants };
  }

  /** Ends the check with `AppFailed` when something went wrong that belongs to no run. Then no route has a verdict. */
  refuseFailure(): void {
    this.#strays.refuseFailure();
  }

  [Symbol.dispose](): void {
    this.#strays[Symbol.dispose]();
  }

  #exports(): Promise<AppExports> {
    new AppLoader(new Rewriter(import.meta.resolve('./operators.ts')), new URL('.', this.#url).href).install();
    return executions.load(this.#module, () => import(this.#url));
  }
}
