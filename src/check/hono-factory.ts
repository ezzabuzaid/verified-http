import type { Env } from 'hono';
import { Factory as HonoFactory } from 'hono/factory';
import { honoApps } from './hono-apps.ts';

type Init<E extends Env> = NonNullable<ConstructorParameters<typeof HonoFactory<E>>[0]>;

/**
 * An app gets this module when it imports `hono/factory`.
 * A factory makes Hono apps inside the code of Hono, where the checker rewrites nothing, so the factory itself gives each of them to the checker.
 */
export * from 'hono/factory';

export class Factory<E extends Env = Env, P extends string = string> extends HonoFactory<E, P> {
  constructor(init: Init<E> = {}) {
    super({
      ...init,
      initApp: (app) => {
        honoApps.watch(app);
        init.initApp?.(app);
      },
    });
  }
}

export const createFactory = <E extends Env = Env, P extends string = string>(init?: Init<E>): Factory<E, P> => new Factory<E, P>(init);
