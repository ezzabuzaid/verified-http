import { Hono } from 'hono';
import type { Context } from 'hono';
import { asSymbolic } from '../../src/symbolic/symbolic.ts';
import { Returned, Threw } from './ending.ts';
import type { Ending } from './ending.ts';
import type { Handler } from './snippet-loader.ts';

/** Asks `instanceof` of plain values only: the checker can refuse the question for its own. */
function isPlain<Value>(value: unknown, type: abstract new (...parts: never[]) => Value): value is Value {
  return asSymbolic(value) === undefined && value instanceof type;
}

/** The result of a handler. A promise that the snippet itself made is followed, as Hono follows it: that reads nothing of the value in it. */
async function endingOf(handler: Handler, v: unknown, w: unknown, c: Context): Promise<Ending> {
  try {
    // A handler that ends without a result gives no list.
    const result = (await handler(v, w, c))?.[0];
    return new Returned(isPlain(result, Promise) ? await result : result);
  } catch (error) {
    return new Threw(error);
  }
}

/**
 * Runs a snippet as the handler of a route, as the checker runs an app.
 * The app and the context `c` are made here, outside the code that the checker rewrites.
 * A snippet that answers with a response ends with what a client sees of it.
 */
export async function runAsRoute(handler: Handler, v: unknown, w: unknown): Promise<Ending> {
  const { promise: ended, resolve: end } = Promise.withResolvers<Ending>();
  const app = new Hono();
  app.get('/', async (c) => {
    const ending = await endingOf(handler, v, w, c);
    end(ending);
    return ending instanceof Returned && isPlain(ending.value, Response) ? ending.value : new Response(null);
  });
  const response = await app.request('/');
  const ending = await ended;
  if (ending instanceof Threw || !isPlain(ending.value, Response)) return ending;
  return new Returned([response.status, await response.text(), response.headers.get('x-a'), response.headers.get('location')]);
}
