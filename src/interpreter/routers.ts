import type { Router } from 'hono/router';
import { RegExpRouter } from 'hono/router/reg-exp-router';
import { SmartRouter } from 'hono/router/smart-router';
import { TrieRouter } from 'hono/router/trie-router';
import { requestsTo } from './paths.ts';
import { RouteRegistration } from './registrations.ts';
import type { AnyRegistration } from './registrations.ts';

/** How Hono calls the method of `app.use(…)`. As the method of a request it stands for every one that no route names. */
const EVERY_METHOD = 'ALL';

function methodOf(registration: AnyRegistration): string {
  return registration instanceof RouteRegistration ? registration.method : EVERY_METHOD;
}

/** The places in the file of the calls whose functions a router gives for a request, or why it gives none. */
function answerOf(router: Router<number>, method: string, path: string): { readonly places: string } | { readonly failure: string } {
  try {
    const found: unknown = router.match(method, path)[0];
    return Array.isArray(found) ? { places: found.map(([place]) => place).join() } : { failure: 'one of them gives no list of functions' };
  } catch (error) {
    // The message can hold the regular expression of the whole app.
    return { failure: `one of them throws ${error instanceof Error ? error.name : 'something else than an error'}` };
  }
}

/**
 * Why nobody can say which functions the requests to an app meet, or nothing for an app whose routers do their work.
 * Hono puts all paths of an app into one router, and one path can break it for the requests to every other one. `meetingOf` sees two paths at a time, so it cannot tell.
 * The first router here is the one of a Hono app: it takes the `RegExpRouter`, and the `TrieRouter` when a path is too much for that. The second one takes the `TrieRouter` at once, and has to give the same.
 */
export function routerFaultOf(registrations: readonly AnyRegistration[]): string | undefined {
  // A `SmartRouter` adds the paths at the first request, so a path that no router takes fails there too, as in a Hono app.
  const routers = [[new RegExpRouter<number>(), new TrieRouter<number>()], [new TrieRouter<number>()]].map((choices) => new SmartRouter<number>({ routers: choices }));
  for (const router of routers) for (const [place, each] of registrations.entries()) router.add(methodOf(each), each.path, place);
  const methods = new Set(registrations.map(methodOf));
  const requests = requestsTo(registrations.map(({ path }) => path));
  for (const { path, line } of registrations) {
    for (const method of methods) {
      const name = `a request to ${method === EVERY_METHOD ? '' : `${method} `}${path}${line.describe()}`;
      for (const request of requests.get(path) ?? []) {
        const answers = routers.map((router) => answerOf(router, method, request));
        const failed = answers.find((answer) => 'failure' in answer);
        if (failed) return `the routers of Hono fail on ${name}: ${failed.failure}`;
        if (new Set(answers.map((answer) => 'places' in answer && answer.places)).size > 1) return `the routers of Hono do not agree on ${name}`;
      }
    }
  }
  return undefined;
}
