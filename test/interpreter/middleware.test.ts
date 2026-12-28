import assert from 'node:assert/strict';
import { test } from '@zukhruf/parameterized-test';
import { createMiddleware } from 'hono/factory';
import { defineMiddleware } from 'hono/handler';
import { HTTPException } from 'hono/http-exception';
import * as z from 'zod';
import { database, defineApp, input } from '../../src/index.ts';
import { meetingOf } from '../../src/interpreter/paths.ts';
import { MiddlewareRegistration, RouteRegistration } from '../../src/interpreter/registrations.ts';
import { routerFaultOf } from '../../src/interpreter/routers.ts';
import { Line } from '../../src/interpreter/tree.ts';
import { EVERY_ROUTE, proofOf } from './text-apps.ts';

// The names that both kinds of app in this file use.
const IMPORTS = "import { createMiddleware } from 'hono/factory'; import { defineMiddleware } from 'hono/handler'; import { HTTPException } from 'hono/http-exception';";

/**
 * Adds the routes of a small app. The real Hono runs it, and the interpreter reads its text.
 * @param wrong writes a row that breaks the invariant
 * @param paths the paths that the cases of one function differ in
 */
type Register = (app: any, wrong: (c: any) => Promise<void>, ...paths: readonly string[]) => void;

/** What a proof must say of this one request: whether the real app keeps a wrong write. */
async function realLabel(register: Register, paths: readonly string[], path: string): Promise<'PROVED' | 'VIOLATED'> {
  let isWritten = false;
  const app = defineApp(database({}));
  register(
    app,
    async () => {
      isWritten = true;
    },
    ...paths,
  );
  try {
    const { status } = await app.request(path, { method: 'POST', body: '{"size":1}', headers: { 'Content-Type': 'application/json' } }, {});
    return isWritten && status < 500 ? 'VIOLATED' : 'PROVED';
  } catch {
    // The host undoes a request that fails.
    return 'PROVED';
  }
}

interface FollowedApp {
  readonly what: string;
  readonly register: Register;
  readonly paths?: readonly string[];
  /** The route that the case is about. */
  readonly route?: string;
  /** A request to that route. */
  readonly path?: string;
  readonly label: 'PROVED' | 'VIOLATED';
}

const followedApps: readonly FollowedApp[] = [
  // Who answered. Hono drops what a middleware returns after somebody answered, and it takes the answer to an error always.
  {
    what: 'a middleware that returns 500 after next()',
    register: (app, wrong) => {
      app.use(async (c: any, next: any) => {
        await next();
        return c.json({}, 500);
      });
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({});
      });
    },
    label: 'VIOLATED',
  },
  {
    what: 'a middleware that returns 200 after a handler that answers 500',
    register: (app, wrong) => {
      app.use(async (c: any, next: any) => {
        await next();
        return c.json({});
      });
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({}, 500);
      });
    },
    label: 'PROVED',
  },
  {
    what: 'a middleware that throws 500 after next()',
    register: (app, wrong) => {
      app.use(async (_c: any, next: any) => {
        await next();
        throw new HTTPException(500);
      });
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({});
      });
    },
    label: 'PROVED',
  },
  {
    what: 'a middleware that throws 409 after a handler that answers 500',
    register: (app, wrong) => {
      app.use(async (_c: any, next: any) => {
        await next();
        throw new HTTPException(409);
      });
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({}, 500);
      });
    },
    label: 'VIOLATED',
  },
  {
    what: 'a middleware that answers 403 and never calls next()',
    register: (app, wrong) => {
      app.use((c: any, _next: any) => c.json({}, 403));
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({});
      });
    },
    label: 'PROVED',
  },
  {
    what: 'a middleware without a second parameter that answers',
    register: (app, wrong) => {
      app.use((c: any) => c.json({}, 403));
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({});
      });
    },
    label: 'PROVED',
  },
  {
    what: 'a middleware that throws in front of next()',
    register: (app, wrong) => {
      app.use(async (_c: any, next: any) => {
        if (Math.max(1, 2) === 2) throw new HTTPException(403);
        await next();
      });
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({});
      });
    },
    label: 'PROVED',
  },
  {
    what: 'a middleware that gives c.notFound()',
    register: (app, wrong) => {
      app.use(async (c: any, _next: any) => c.notFound());
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({});
      });
    },
    label: 'PROVED',
  },
  // The forms of a call of `next`.
  {
    what: '(c, next) => next()',
    register: (app, wrong) => {
      app.use((_c: any, next: any) => next());
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({});
      });
    },
    label: 'VIOLATED',
  },
  {
    what: 'return next() of an async function',
    register: (app, wrong) => {
      app.use(async (_c: any, next: any) => {
        return next();
      });
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({}, 500);
      });
    },
    label: 'PROVED',
  },
  {
    what: 'a function inside the middleware that calls next()',
    register: (app, wrong) => {
      app.use(async (_c: any, next: any) => {
        const goOn = async () => next();
        await goOn();
      });
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({});
      });
    },
    label: 'VIOLATED',
  },
  {
    what: 'await Promise.all([next()])',
    register: (app, wrong) => {
      app.use(async (_c: any, next: any) => {
        await Promise.all([next()]);
      });
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({});
      });
    },
    label: 'VIOLATED',
  },
  {
    what: 'the value of next(), which is the context',
    register: (app, wrong) => {
      app.use(async (c: any, next: any) => {
        const value = await next();
        if (value === c) throw new HTTPException(500);
      });
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({});
      });
    },
    label: 'PROVED',
  },
  // Errors. Each one is handled at the function that threw it.
  {
    what: 'a catch around next() and a handler that throws',
    register: (app, wrong) => {
      app.use(async (c: any, next: any) => {
        try {
          await next();
        } catch {
          return c.json({}, 200);
        }
      });
      app.post('/a', async (c: any) => {
        await wrong(c);
        throw new Error('no');
      });
    },
    label: 'PROVED',
  },
  {
    what: 'a catch around next() that would throw 500, and an error handler that answers 409',
    register: (app, wrong) => {
      app.onError((_error: any, c: any) => c.json({}, 409));
      app.use(async (_c: any, next: any) => {
        try {
          await next();
        } catch {
          throw new HTTPException(500);
        }
      });
      app.post('/a', async (c: any) => {
        await wrong(c);
        throw new Error('no');
      });
    },
    label: 'VIOLATED',
  },
  {
    what: 'a catch around next() and an error handler that throws',
    register: (app, wrong) => {
      app.onError((error: any) => {
        throw error;
      });
      app.use(async (c: any, next: any) => {
        try {
          await next();
        } catch {
          return c.json({}, 409);
        }
      });
      app.post('/a', async (c: any) => {
        await wrong(c);
        throw new Error('no');
      });
    },
    label: 'VIOLATED',
  },
  // How often Hono asks an error handler that throws depends on how many functions the request meets.
  ...[
    { place: 'no middleware that meets the request', paths: ['/b', '/b'], label: 'PROVED' as const },
    { place: 'a middleware in front', paths: ['*', '/b'], label: 'VIOLATED' as const },
    { place: 'a middleware behind the route', paths: ['/b', '*'], label: 'VIOLATED' as const },
  ].map(({ place, paths, label }): FollowedApp => ({
    what: `an error handler that throws only the first time, and ${place}`,
    register: (app, wrong, front, behind) => {
      app.onError((error: any, c: any) => {
        if (error instanceof TypeError) throw new RangeError();
        return c.json({}, 200);
      });
      app.use(front, (_c: any, next: any) => next());
      app.post('/a', async (c: any) => {
        await wrong(c);
        throw new TypeError('no');
      });
      app.use(behind, (_c: any, next: any) => next());
    },
    paths,
    label,
  })),
  // The functions of one route, and the place of `input()` among them.
  {
    what: 'a middleware of the route that throws 500 after next()',
    register: (app, wrong) => {
      app.post(
        '/a',
        async (_c: any, next: any) => {
          await next();
          throw new HTTPException(500);
        },
        async (c: any) => {
          await wrong(c);
          return c.json({});
        },
      );
    },
    label: 'PROVED',
  },
  {
    what: 'a middleware in front of input()',
    register: (app, wrong) => {
      app.post(
        '/a',
        (_c: any, next: any) => next(),
        input(z.object({ size: z.int32() })),
        async (c: any) => {
          if (c.req.valid('json').size === 1) await wrong(c);
          return c.json({});
        },
      );
    },
    label: 'VIOLATED',
  },
  {
    what: 'a middleware behind input() that reads the body',
    register: (app, wrong) => {
      app.post(
        '/a',
        input(z.object({ size: z.int32() })),
        async (c: any, next: any) => {
          await next();
          if (c.req.valid('json').size > -5_000_000_000) throw new HTTPException(500);
        },
        async (c: any) => {
          await wrong(c);
          return c.json({});
        },
      );
    },
    label: 'PROVED',
  },
  {
    what: 'a first function of a route that answers',
    register: (app, wrong) => {
      app.post(
        '/a',
        (c: any) => c.json({}),
        async (c: any) => {
          await wrong(c);
          return c.json({});
        },
      );
    },
    label: 'PROVED',
  },
  {
    what: 'two middleware of one use()',
    register: (app, wrong) => {
      app.use(
        '/a',
        async (_c: any, next: any) => {
          await next();
          throw new HTTPException(500);
        },
        async (_c: any, next: any) => {
          await next();
          throw new HTTPException(409);
        },
      );
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({});
      });
    },
    label: 'PROVED',
  },
  {
    what: 'a middleware behind the route, which nobody reaches',
    register: (app, wrong) => {
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({});
      });
      app.use(async (_c: any, next: any) => {
        await next();
        throw new HTTPException(500);
      });
    },
    label: 'VIOLATED',
  },
  {
    what: 'the functions that createMiddleware() and defineMiddleware() give back',
    register: (app, wrong) => {
      app.use(
        createMiddleware(async (_c: any, next: any) => {
          await next();
          throw new HTTPException(500);
        }),
      );
      app.use(defineMiddleware((_c: any, next: any) => next()));
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({});
      });
    },
    label: 'PROVED',
  },
  // Two routes for one request: the first one answers.
  {
    what: 'a right route in front of a wrong one on the same path',
    register: (app, wrong) => {
      app.post('/a', (c: any) => c.json({}));
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({});
      });
    },
    label: 'PROVED',
  },
  {
    what: 'a wrong route in front of a right one on the same path',
    register: (app, wrong) => {
      app.post('/a', async (c: any) => {
        await wrong(c);
        return c.json({});
      });
      app.post('/a', (c: any) => c.json({}));
    },
    label: 'VIOLATED',
  },
  {
    what: 'a wrong route with a parameter in front of the right one',
    register: (app, wrong) => {
      app.post('/:id', async (c: any) => {
        await wrong(c);
        return c.json({});
      });
      app.post('/a', (c: any) => c.json({}));
    },
    label: 'VIOLATED',
  },
  {
    what: 'a right route on one path in front of a wrong one with a parameter',
    register: (app, wrong) => {
      app.post('/a', (c: any) => c.json({}));
      app.post('/:id', async (c: any) => {
        await wrong(c);
        return c.json({});
      });
    },
    route: '/:id',
    path: '/7',
    label: 'VIOLATED',
  },
];

void test.each(followedApps, ({ what, register, paths = [], route = '/a', path = '/a', label }) =>
  test(`chain: with ${what} a wrong write is ${label}, as in the real Hono`, async () => {
    const real = await realLabel(register, paths, path);
    const proof = await proofOf(`${IMPORTS}\n(${register})(${['app', 'wrong', ...paths.map((each) => `'${each}'`)].join(', ')});`);

    assert.equal(real, label);
    assert.ok(typeof proof === 'object', String(proof));
    assert.equal(proof[`POST ${route}`], label);
  }),
);

const THEN_500 = 'async (c: any, next: any) => { await next(); throw new HTTPException(500); }';

// The middleware undoes each request that it meets. The samples are requests to the route, and the real Hono says which of them the middleware meets.
void test.each(
  [
    { use: '*', route: '/a', meets: 'always', samples: ['/a'] },
    { use: '/*', route: '/', meets: 'always', samples: ['/'] },
    { use: '/a', route: '/a', meets: 'always', samples: ['/a'] },
    { use: 'a', route: '/a', meets: 'always', samples: ['/a'] },
    { use: '/a/*', route: '/a', meets: 'always', samples: ['/a'] },
    { use: '/a/*', route: '/a/b/:id', meets: 'always', samples: ['/a/b/c', '/a/b/7'] },
    { use: '/a/:x', route: '/a/:id', meets: 'always', samples: ['/a/b', '/a/7'] },
    { use: '/a/:x', route: '/a/b', meets: 'always', samples: ['/a/b'] },
    { use: '/a/:x/*', route: '/a/:id', meets: 'always', samples: ['/a/b'] },
    { use: '*', route: '/a/:id{[0-9]+}', meets: 'always', samples: ['/a/7'] },
    { use: '/a/*', route: '/a/:id?', meets: 'always', samples: ['/a', '/a/7'] },
    { use: '/a/*', route: '/a/*', meets: 'always', samples: ['/a', '/a/b/c'] },
    { use: '/b', route: '/a', meets: 'never', samples: ['/a'] },
    { use: '/a', route: '/a/b', meets: 'never', samples: ['/a/b'] },
    { use: '/a', route: '/a/', meets: 'never', samples: ['/a/'] },
    { use: '/a/', route: '/a/:id', meets: 'never', samples: ['/a/b'] },
    { use: '/a/:x', route: '/a', meets: 'never', samples: ['/a'] },
    { use: '/a/:x/*', route: '/a', meets: 'never', samples: ['/a'] },
    { use: '/b/:id{[0-9]+}', route: '/a/:id', meets: 'never', samples: ['/a/7'] },
    { use: '/a/b', route: '/a/:id', meets: 'sometimes', samples: ['/a/b', '/a/7'] },
    { use: '/a/b/*', route: '/a/:id', meets: 'sometimes', samples: ['/a/b', '/a/7'] },
    { use: '/a/:x{[0-9]+}', route: '/a/:id', meets: 'sometimes', samples: ['/a/b', '/a/7'] },
    { use: '/a/:x/*', route: '/a/*', meets: 'sometimes', samples: ['/a', '/a/b'] },
    { use: '/a/b', route: '/*', meets: 'sometimes', samples: ['/a/b', '/a'] },
    { use: '/a', route: '/a/*', meets: 'sometimes', samples: ['/a', '/a/b'] },
    // Hono decides these, and the interpreter does not.
    { use: '/a/:x?', route: '/a', meets: 'sometimes', samples: ['/a'] },
    { use: '/a/:x{[0-9]+}', route: '/a/7', meets: 'sometimes', samples: ['/a/7'] },
    { use: '/a/*/c', route: '/a/b/c', meets: 'sometimes', samples: ['/a/b/c'] },
    // The routers of Hono agree on these characters.
    { use: '/a-b.c_d/:x', route: '/a-b.c_d/:id', meets: 'always', samples: ['/a-b.c_d/7'] },
    { use: '/a-b.c_d/*', route: '/a-b.c_d/e', meets: 'always', samples: ['/a-b.c_d/e'] },
    { use: '/a-b.c_d/*', route: '/a-bxc_d/:id', meets: 'never', samples: ['/a-bxc_d/7'] },
  ],
  ({ use, route, meets, samples }) =>
    test(`paths: a middleware of ${use} ${meets} meets the route ${route}`, async () => {
      const met = await Promise.all(
        samples.map(async (path) => {
          let isMet = false;
          const app = defineApp(database({}));
          app.use(use, async (_c, next) => {
            isMet = true;
            await next();
          });
          app.post(route, (c) => c.json({}));
          const { status } = await app.request(path, { method: 'POST' }, {});
          assert.equal(status, 200);
          return isMet;
        }),
      );
      const proof = await proofOf(`${IMPORTS} app.use('${use}', ${THEN_500});\napp.post('${route}', async (c) => { await wrong(c); return c.json({}); });`);

      assert.ok(typeof proof === 'object', String(proof));
      if (meets === 'sometimes') {
        const path = use.startsWith('/') ? use : `/${use}`;
        assert.equal(proof[`POST ${route}`], `UNKNOWN: a request to POST ${route} (main.ts:3) can meet the middleware of ${path} (main.ts:2) or not, and the interpreter does not follow which`);
      } else {
        assert.deepEqual(new Set(met), new Set([meets === 'always']));
        assert.equal(proof[`POST ${route}`], meets === 'always' ? 'PROVED' : 'VIOLATED');
      }
    }),
);

const RIGHT = "app.post('/right', (c) => c.json({}));";
const WRONG_ROUTE = "app.post('/a', async (c) => { await wrong(c); return c.json({}); });";
const CLOSED = 'the interpreter follows a promise only in "await", in the "return" of an async function and in "await Promise.all(list)"';
const USE_OF_NEXT = 'the interpreter does not follow this use of the second value of a handler, which leads to the next handler';
const TWICE = 'a function of the app calls next() a second time, and Hono throws an error of its own then';
const NO_ANSWER = 'a middleware neither gives an answer nor calls next()';

// An app with such a path is UNKNOWN as a whole, so these ask the guard for a pair itself.
// For the path of the middleware alone the two routers of Hono do not agree, or one of them gives no list.
void test.each(
  [
    { use: '/a|b/:x', route: '/a|b/:id' },
    { use: '/a@0/:x', route: '/a@0/:id' },
    { use: '/a?b/*', route: '/a/c' },
    { use: '/a:b/*', route: '/a:b/c' },
    { use: '/a*b/*', route: '/a*b/c' },
  ],
  ({ use, route }) =>
    test(`paths: the guard for a pair does not decide whether ${use} meets ${route}`, () => {
      assert.equal(meetingOf(use, route), 'unknown');
    }),
);

const AT_ODDS = 'the routers of Hono do not agree on';
const FAIL = 'the routers of Hono fail on';
const NO_LIST = 'one of them gives no list of functions';

// Hono puts all paths of an app into one router, so one path can break the requests to the others.
// An app with such a path is refused before the routers are asked, so these ask the check of the routers itself.
void test.each(
  [
    { what: 'a path that breaks the requests to every other route', paths: ['/a@0/:x', '/a~/:id', '/c/:id'], reason: `${AT_ODDS} a request to POST /a@0/:x (main.ts:2)` },
    { what: 'the path that breaks the others at the end of the file', paths: ['/c/:id', '/a~/:id', '/a@0/:x'], reason: `${FAIL} a request to POST /c/:id (main.ts:2): ${NO_LIST}` },
    { what: 'a bar in a path', paths: ['/c/:id', '/a|b/:x'], reason: `${FAIL} a request to POST /a|b/:x (main.ts:3): ${NO_LIST}` },
  ],
  ({ what, paths, reason }) =>
    test(`routers: the check of the routers finds ${what}`, () => {
      const fault = routerFaultOf(paths.map((path, index) => new RouteRegistration({ method: 'POST', path }, [], new Line('main.ts', index + 2))));

      assert.equal(fault, reason);
    }),
);

void test.each(
  [
    { use: '/a/:n{[0-9]+}/c|d/:x', route: '/d/:id', reason: `${AT_ODDS} a request to /d/:id (main.ts:3)` },
    { use: '/x|y/*', route: '/x|y/c', reason: `${FAIL} a request to /x|y/* (main.ts:2): ${NO_LIST}` },
    { use: '/a@0/:x', route: '/a/:id', reason: `${AT_ODDS} a request to /a@0/:x (main.ts:2)` },
    { use: '/a#0/*', route: '/a', reason: `${AT_ODDS} a request to /a#0/* (main.ts:2)` },
    { use: '/a?b/:x', route: '/a~/:id', reason: `${FAIL} a request to /a?b/:x (main.ts:2): one of them throws SyntaxError` },
  ],
  ({ use, route, reason }) =>
    test(`routers: the check of the routers finds a middleware of ${use} beside the route ${route}`, () => {
      const fault = routerFaultOf([new MiddlewareRegistration(use, [], new Line('main.ts', 2)), new RouteRegistration({ method: 'POST', path: route }, [], new Line('main.ts', 3))]);

      assert.equal(fault, reason);
    }),
);

void test('routers: a name that no router of Hono takes makes the whole app UNKNOWN', async () => {
  const proof = await proofOf("app.use('/a/:__proto__', (_c, next) => next());\napp.post('/a', async (c) => { await wrong(c); return c.json({}); });");

  assert.equal(proof, `${FAIL} a request to /a/:__proto__ (main.ts:2): one of them throws Error`);
});

void test('routers: an app with names, a "*", an optional name and a pattern keeps its verdicts', async () => {
  const proof = await proofOf(`app.use((_c, next) => next()); app.use('/a/*', (_c, next) => next());
    app.get('/a/:id', (c) => c.json({})); app.post('/a/:id', async (c) => { await wrong(c); return c.json({}); });
    app.post('/b/:id?', async (c) => { await wrong(c); return c.json({}); }); app.post('/c/:n{[0-9]+}', (c) => c.json({}));`);

  assert.deepEqual(proof, { 'GET /a/:id': 'PROVED', 'POST /a/:id': 'VIOLATED', 'POST /b/:id?': 'VIOLATED', 'POST /c/:n{[0-9]+}': 'PROVED' });
});

const ONLY_TEXT = 'and the interpreter takes only letters, digits, "-", ".", "_" and "~" as text there, because the routers of Hono do not treat every other character as text';
const PATTERNS = 'and the routers of Hono do not agree on every such pattern';

// The routers are asked sample requests only, so a path may hold nothing but what they are known to agree on.
void test.each(
  [
    { path: '/a/:n{[0-9]+}/c|d/:x', reason: `holds "|" at character 16, ${ONLY_TEXT}` },
    { path: '/a|b', reason: `holds "|" at character 3, ${ONLY_TEXT}` },
    { path: '/a@0/:x', reason: `holds "@" at character 3, ${ONLY_TEXT}` },
    { path: '/a#0', reason: `holds "#" at character 3, ${ONLY_TEXT}` },
    { path: '/a?b', reason: `holds "?" at character 3, ${ONLY_TEXT}` },
    { path: '/b/a:id', reason: `holds ":" at character 5, ${ONLY_TEXT}` },
    { path: '/a*', reason: `holds "*" at character 3, ${ONLY_TEXT}` },
    { path: '/a*b/c', reason: `holds "*" at character 3, ${ONLY_TEXT}` },
    { path: '/a%20b', reason: `holds "%" at character 3, ${ONLY_TEXT}` },
    { path: '/a b', reason: `holds " " at character 3, ${ONLY_TEXT}` },
    { path: '/a+b', reason: `holds "+" at character 3, ${ONLY_TEXT}` },
    { path: '/caf\u00e9', reason: `holds "\u00e9" at character 5, ${ONLY_TEXT}` },
    { path: '/a{2}', reason: `holds "{" at character 3, ${ONLY_TEXT}` },
    { path: '/a/:x-y', reason: 'has the name "x-y" at character 5, and the interpreter follows only names of letters, digits and "_"' },
    { path: '/a/:id.png', reason: 'has the name "id.png" at character 5, and the interpreter follows only names of letters, digits and "_"' },
    { path: '/a/:', reason: 'has the name "" at character 5, and the interpreter follows only names of letters, digits and "_"' },
    { path: '/a/:n{[0-9]+}x', reason: 'has the part ":n{[0-9]+}x" at character 4, and that is neither a text nor a name' },
    { path: '/a/:n{a@0}', reason: `has the pattern "a@0" at character 7, ${PATTERNS}` },
    { path: '/a/:n{a#1}', reason: `has the pattern "a#1" at character 7, ${PATTERNS}` },
    { path: '/a/:n{a$}/:x', reason: `has the pattern "a$" at character 7, ${PATTERNS}` },
    { path: '/a/:n{x|^a}', reason: `has the pattern "x|^a" at character 7, ${PATTERNS}` },
    { path: '/a/:n{.+}/c/:x', reason: `has the pattern ".+" at character 7, which can match a "/" in front of another part, ${PATTERNS}` },
    { path: '/a/:n{[^b]+}/:x', reason: `has the pattern "[^b]+" at character 7, which can match a "/" in front of another part, ${PATTERNS}` },
    { path: '/a/:n{[.-9]+}/:x', reason: `has the pattern "[.-9]+" at character 7, which can match a "/" in front of another part, ${PATTERNS}` },
  ],
  ({ path, reason }) =>
    test(`routers: the path ${path} makes the whole app UNKNOWN`, async () => {
      const asRoute = await proofOf(`app.post('${path}', async (c) => { await wrong(c); return c.json({}); });`);
      const asMiddleware = await proofOf(`app.post('/right', (c) => c.json({}));\napp.use('${path}', (_c, next) => next());`);

      assert.equal(asRoute, `the path ${path} (main.ts:2) ${reason}`);
      assert.equal(asMiddleware, `the path ${path} (main.ts:3) ${reason}`);
    }),
);

void test.each(
  ['/', '/a/', '/api/v1/users/:id', '/.well-known/x-y_z~1', '/files/*', '/a/:id?', '/a/:n{[0-9]+}', '/a/:n{[0-9]{2}|new}/c', '/a/:n{[^/]+}/c', '/a/:n{^[0-9]+$}/c', '/files/:path{.+}'].map((path) => ({ path })),
  ({ path }) =>
    test(`routers: an app with the path ${path} keeps its verdicts`, async () => {
      const proof = await proofOf(`app.get('${path}', (c) => c.json({}));\napp.post('${path}', async (c) => { await wrong(c); return c.json({}); });`);

      assert.deepEqual(proof, { [`GET ${path}`]: 'PROVED', [`POST ${path}`]: 'VIOLATED' });
    }),
);

// When these two fail, Hono mended its routers, and the rule for the whole app can go.
void test('Hono: a path with "@0" makes the requests to another route fail in front of its handler', async () => {
  let isReached = false;
  const app = defineApp(database({}));
  app.post('/a@0/:x', (c) => c.json({}));
  app.post('/a~/:id', (c) => c.json({}));
  app.post('/c/:id', (c) => {
    isReached = true;
    return c.json({});
  });

  await assert.rejects(async () => app.request('/c/7', { method: 'POST' }, {}), TypeError);

  assert.equal(isReached, false);
});

void test('Hono: a middleware with a bar behind a pattern runs for a path that it does not name', async () => {
  let isMet = false;
  const app = defineApp(database({}));
  app.use('/a/:n{[0-9]+}/c|d/:x', async (_c, next) => {
    isMet = true;
    await next();
  });
  app.post('/d/:id', (c) => c.json({}));

  await app.request('/d/7', { method: 'POST' }, {});

  assert.equal(isMet, true);
});

// The body of a middleware. Each refusal stands on line 3, and no `catch` of the app sees it.
void test.each(
  [
    { body: 'next();', reason: 'a promise is neither awaited nor returned when its statement ends' },
    { body: 'void next();', reason: CLOSED },
    { body: 'const p = next(); await p;', reason: CLOSED },
    { body: 'next().then(() => 1);', reason: CLOSED },
    { body: 'await next(); await next();', reason: TWICE },
    { body: 'await next(); try { await next(); } catch { return c.json({}, 500); }', reason: TWICE },
    { body: 'await Promise.all([next(), c.env.tasks.count()]);', reason: 'one element of "Promise.all" changes something that is older than itself, and another element can see that' },
    // A function that is not async hands on no promise, whoever made it.
    { body: 'const goOn = () => next(); await goOn();', reason: CLOSED },
    { body: 'const goOn = next; await goOn();', reason: USE_OF_NEXT },
    { body: 'const helper = async (f: any) => { await f(); }; await helper(next);', reason: USE_OF_NEXT },
    { body: 'const box = { next }; await box.next();', reason: USE_OF_NEXT },
    { body: 'if (next) await next();', reason: USE_OF_NEXT },
    { body: 'await next?.();', reason: USE_OF_NEXT },
    { body: 'for (const task of await c.env.tasks.where(() => true)) { if (task.id > 0) await next(); }', reason: 'a loop over rows calls next(), and the check runs the body of the loop once for all rows' },
    { body: 'await next(); if (c.res.status > 499) return;', reason: 'the interpreter has no model for "c.res"' },
    { body: 'await next(); c.res = c.json({}, 500);', reason: 'the interpreter does not write the property "res" of an object of a class' },
    { body: 'await next(); if (c.error) return;', reason: 'the interpreter has no model for "c.error"' },
    { body: "c.header('a', 'b'); await next();", reason: 'the interpreter has no model for "c.header"' },
    { body: "c.req.valid('json'); await next();", reason: "a middleware asks for c.req.valid('json'), and no input() in front of it read the body" },
  ],
  ({ body, reason }) =>
    test(`next: ${body} in a middleware is refused`, async () => {
      const proof = await proofOf(`app.use(async (c: any, next: any) => {\n${body} });\n${WRONG_ROUTE}`);

      assert.deepEqual(proof, { 'POST /a': `UNKNOWN: ${reason} (main.ts:3)` });
    }),
);

void test.each(
  [
    { what: 'a middleware that does nothing', code: `app.use(async () => {});\n${WRONG_ROUTE}`, reason: `${NO_ANSWER} (main.ts:2)` },
    { what: 'a middleware that gives a plain object', code: `app.use((async (_c: any, _next: any) => ({ status: 200 })) as any);\n${WRONG_ROUTE}`, reason: `${NO_ANSWER} (main.ts:2)` },
    // Without a refusal at this point the context itself would be the answer.
    { what: 'return next() in front of a handler that gives nothing', code: "app.use((_c, next) => next());\napp.post('/a', (async (c: any) => { await wrong(c); }) as any);", reason: 'the handler gives something else than the answer of c.json() (main.ts:3)' },
    { what: 'a handler that gives nothing, and a middleware that answers then', code: "app.use(async (c, next) => { await next(); return c.json({}, 500); });\napp.post('/a', (async (c: any) => { await wrong(c); }) as any);", reason: 'the handler gives something else than the answer of c.json() (main.ts:3)' },
  ],
  ({ what, code, reason }) =>
    test(`answer: ${what} is refused, because nobody answered`, async () => {
      assert.deepEqual(await proofOf(code), { 'POST /a': `UNKNOWN: ${reason}` });
    }),
);

// A handler that calls `next()` at the end of the chain gets the answer of `notFound`, as in Hono.
void test('answer: the last function of a route that calls next() reaches notFound', async () => {
  const code = (status: number): string => `app.notFound((c) => { if (${status} === 404) c.req.path; return c.json({}, 404); });\napp.post('/a', async (_c, next) => { await next(); });`;
  const real = defineApp(database({}));
  real.notFound((c) => c.json({}, 418));
  real.post('/a', async (_c, next) => {
    await next();
  });

  const { status } = await real.request('/a', { method: 'POST' }, {});

  assert.equal(status, 418);
  assert.deepEqual(await proofOf(code(200)), { 'POST /a': 'PROVED' });
  assert.deepEqual(await proofOf(code(404)), { 'POST /a': 'UNKNOWN: the interpreter has no model for "c.req.path" (main.ts:2)' });
});

const DECIDES = 'and a middleware reads and decides: only the last function of a route writes, and only when it takes no next()';
const INSERT = 'await c.env.tasks.insert({ total: 1, done: 1 });';

void test.each(
  [
    { what: 'in a middleware', code: `app.use(async (c, next) => {\n${INSERT} await next(); });`, call: 'insert' },
    { what: 'after next()', code: `app.use(async (c, next) => { await next();\n${INSERT} });`, call: 'insert' },
    { what: 'in a helper of a middleware', code: `const note = async (c: any) => {\n${INSERT} }; app.use(async (c, next) => { await note(c); await next(); });`, call: 'insert' },
    { what: 'in a middleware that takes no next()', code: `app.use(async (c) => {\n${INSERT} return c.json({}); });`, call: 'insert' },
    { what: 'that updates', code: 'app.use(async (c, next) => {\nawait c.env.tasks.update(1, { done: 0 }); await next(); });', call: 'update' },
    { what: 'that deletes', code: 'app.use(async (c, next) => {\nawait c.env.tasks.delete(1); await next(); });', call: 'delete' },
  ],
  ({ what, code, call }) =>
    test(`writes: a write ${what} is refused`, async () => {
      const proof = await proofOf(`${code}\napp.post('/a', (c) => c.json({}));`);

      assert.deepEqual(proof, { 'POST /a': `UNKNOWN: a middleware calls ${call}() of the table "tasks", ${DECIDES} (main.ts:3)` });
    }),
);

void test.each(
  [
    { what: 'the first function of a route', route: `app.post('/a', async (c, next) => {\n${INSERT} await next(); }, (c) => c.json({}));` },
    { what: 'the last function of a route when it takes next()', route: `app.post('/a', async (c, next) => { if (Math.max(1, 2) === 1) await next();\n${INSERT} return c.json({}); });` },
    { what: 'the last function of a route when it takes every value', route: `app.post('/a', async (...values: any[]) => { const [c] = values;\n${INSERT} return c.json({}); });` },
  ],
  ({ what, route }) =>
    test(`writes: ${what} is a middleware`, async () => {
      assert.deepEqual(await proofOf(route), { 'POST /a': `UNKNOWN: a middleware calls insert() of the table "tasks", ${DECIDES} (main.ts:3)` });
    }),
);

void test('writes: a middleware may read, and the handler that it reaches may write', async () => {
  const proof = await proofOf(`app.use(async (c, next) => { if ((await c.env.tasks.count()) > 3) return c.json({}, 403); await next(); await c.env.tasks.count(); });
    app.post('/right', async (c) => { ${INSERT} return c.json({}); }); app.post('/bug', async (c) => { await wrong(c); return c.json({}); });`);

  assert.deepEqual(proof, { 'POST /right': 'PROVED', 'POST /bug': 'VIOLATED' });
});

void test.each(
  [
    { code: "import { logger } from 'hono/logger';\napp.use(logger());", reason: 'the interpreter does not follow logger(…), a middleware of the package "hono/logger"' },
    { code: "import { logger } from 'hono/logger';\napp.post('/a', logger(), (c) => c.json({}));", reason: 'the interpreter does not follow logger(…), a middleware of the package "hono/logger"' },
    { code: "import { cors } from 'hono/cors';\napp.use('/a/*', cors());", reason: 'CORS is a setting of the framework, and the interpreter does not follow cors(…), a middleware of the package "hono/cors"' },
    { code: "import { cors } from 'hono/cors';\napp.post('/a', cors(), (c) => c.json({}));", reason: 'CORS is a setting of the framework, and the interpreter does not follow cors(…), a middleware of the package "hono/cors"' },
    { code: "import { createMiddleware } from 'hono/factory';\ncreateMiddleware(1 as any);", reason: 'the interpreter follows createMiddleware() only with one function of the app' },
    { code: "import { defineMiddleware } from 'hono/handler';\ndefineMiddleware(1 as any);", reason: 'the interpreter follows defineMiddleware() only with one function of the app' },
    ...['', "'/a'", '1 as any', "'/a', 1 as any", 'input(z.object({})) as any', "['/a'] as any, (c: any) => c.json({})"].map((values) => ({ code: `\n(app as any).use(${values});`, reason: 'the interpreter follows app.use() only with functions of the app behind at most one path' })),
    { code: '\nconst { use } = app;', reason: 'the interpreter does not follow "use" of the app' },
  ],
  ({ code, reason }) =>
    test(`registration: ${code.replace('\n', ' ')} makes the whole app UNKNOWN`, async () => {
      assert.equal(await proofOf(`${code}\n${WRONG_ROUTE}`), `${reason} (main.ts:3)`);
    }),
);

void test('registration: a request that calls use() is refused', async () => {
  const proof = await proofOf("app.post('/a', (c) => {\napp.use((_c, next) => next()); return c.json({}); });");

  assert.deepEqual(proof, { 'POST /a': 'UNKNOWN: the interpreter does not follow this use of the app (main.ts:3)' });
});

void test.each(
  [
    { what: 'takes next()', first: '(_c, next) => next()' },
    { what: 'takes every value', first: '(...values: any[]) => values[0].json({})' },
    { what: 'is not read', first: '(c: any) => { class A {} return c.json({}); }' },
  ],
  ({ what, first }) =>
    test(`routes: two routes that can meet one request are UNKNOWN when the first ${what}`, async () => {
      const proof = await proofOf(`app.post('/a', ${first});\n${WRONG_ROUTE}`);

      const reason = 'UNKNOWN: a request can match POST /a (main.ts:2) and POST /a (main.ts:3), and the interpreter does not follow which of them answers';
      assert.deepEqual(proof, { 'POST /a': reason });
    }),
);

void test('routes: a middleware that meets only some requests of a route counts behind it too, when an error handler throws', async () => {
  const proof = await proofOf("app.onError((error) => { throw error; }); app.post('/a/:id', async (c) => { await wrong(c); throw new Error('no'); });\napp.use('/a/b', (_c, next) => next());");

  assert.deepEqual(proof, { 'POST /a/:id': 'UNKNOWN: Hono asks an error handler that throws once more when a request also meets another function, and only some requests of the route do' });
});

// The requests that reach no handler, and the functions that no request of a route reaches. The refusal stands on line 3.
const MALFORMED = 'a request to POST /a whose body is no JSON';
void test.each(
  [
    { what: 'a middleware that no route meets', code: 'app.use(\'/none/*\', async (c: any, next) => {\nc.req.path; await next(); });', asks: 'a request to /none/* without a route' },
    { what: 'an unrouted request behind next()', code: "app.use('/none/*', async (c: any, next) => { await next();\nc.req.path; });", asks: 'a request to /none/* without a route' },
    { what: 'a middleware behind one that always answers', code: "app.use('/none/*', (c) => c.json({}, 403)); app.use('/none/*', async (c: any, next) => {\nc.req.path; await next(); });", asks: 'the middleware of /none/*, which no request reaches,' },
    { what: 'a handler behind a middleware that always answers', code: "app.use('/a', (c) => c.json({}, 403)); app.post('/a', (c: any) => {\nc.req.path; return c.json({}); });", asks: 'the function of POST /a, which no request reaches,' },
    { what: 'a second route on one path', code: "app.post('/a', (c) => c.json({})); app.post('/a', (c: any) => {\nc.req.path; return c.json({}); });", asks: 'the function of POST /a, which no request reaches,' },
    { what: 'a middleware in front of input() that catches the error of an error handler', code: "app.onError((error) => { throw error; }); app.post('/a', async (c: any, next) => { try { await next(); } catch {\nc.req.path; } }, input(z.object({})), (c) => c.json({}));", asks: MALFORMED },
  ],
  ({ what, code, asks }) =>
    test(`doubt: a refusal in ${what} leaves no route PROVED`, async () => {
      const proof = await proofOf(`${code}\n${RIGHT}`);

      assert.ok(typeof proof === 'object', String(proof));
      assert.equal(proof['POST /right'], `UNKNOWN: the interpreter does not follow ${asks} to its end, because the interpreter has no model for "c.req.path" (main.ts:3)${EVERY_ROUTE}`);
    }),
);

void test('doubt: a middleware that writes on a path without a route leaves no route PROVED', async () => {
  const proof = await proofOf(`app.use('/only-use', async (c: any) => {\nawait c.env.tasks.insert({ total: 1, done: 1 }); return c.json({}); }); ${RIGHT}`);

  assert.deepEqual(proof, {
    'POST /right': `UNKNOWN: the interpreter does not follow a request to /only-use without a route to its end, because a middleware calls insert() of the table "tasks", and a middleware reads and decides: only the last function of a route writes, and only when it takes no next() (main.ts:3)${EVERY_ROUTE}`,
  });
});

void test('doubt: a middleware that only reads on a path without a route holds back no proof', async () => {
  const proof = await proofOf(`app.use('/only-use', async (c: any) => {\nawait c.env.tasks.get(1); return c.json({}); }); ${RIGHT}`);

  assert.deepEqual(proof, { 'POST /right': 'PROVED' });
});

void test('doubt: a middleware in front of input() runs for a body that input() refuses, and for one that is no JSON', async () => {
  const seen: string[] = [];
  const app = defineApp(database({}));
  app.post(
    '/a',
    async (_c, next) => {
      seen.push('in');
      await next();
      seen.push('out');
    },
    input(z.object({ size: z.int32() })),
    (c) => c.json({}),
  );
  const statusOf = async (body: string): Promise<number> => (await app.request('/a', { method: 'POST', body, headers: { 'Content-Type': 'application/json' } }, {})).status;
  // The middleware reads the body after `next()`, and a body that `input()` refused is not there.
  const code = "app.post('/a', async (c, next) => { await next();\nc.req.valid('json' as never); }, input(z.object({ size: z.int32() })), (c) => c.json({}));";

  assert.deepEqual([await statusOf('{'), await statusOf('{"size":"x"}'), seen], [400, 400, ['in', 'out', 'in', 'out']]);
  assert.deepEqual(await proofOf(code), {
    'POST /a': `UNKNOWN: the interpreter does not follow ${MALFORMED} to its end, because a middleware asks for c.req.valid('json'), and no input() in front of it read the body (main.ts:3)${EVERY_ROUTE}`,
  });
});

void test('doubt: only a body that input() refuses reaches a refusal, and it leaves no route PROVED', async () => {
  const proof = await proofOf(`${IMPORTS} app.onError((error) => { throw error; }); app.post('/a', async (c: any, next) => { let isAnswered = false; try { await next(); isAnswered = true; } catch (error) { throw error; } if (isAnswered)\nc.req.valid('json').size; }, input(z.object({ size: z.int32() })), (c) => c.json({}));`);

  assert.deepEqual(proof, {
    'POST /a': `UNKNOWN: the interpreter does not follow a request to POST /a whose body its input() refuses to its end, because a middleware asks for c.req.valid('json'), and no input() in front of it read the body (main.ts:3)${EVERY_ROUTE}`,
  });
});

void test('doubt: a body that input() does not accept reaches no function behind it', async () => {
  const proof = await proofOf("app.post('/a', (_c, next) => next(), input(z.object({ size: z.int32() })), (c) => c.json({ size: c.req.valid('json').size }));");

  assert.deepEqual(proof, { 'POST /a': 'PROVED' });
});

void test('doubt: a refused middleware makes each route behind it UNKNOWN for its reason, and the others doubtful', async () => {
  const proof = await proofOf(`app.use('/a/*', async (c: any, next) => {\nc.req.path; await next(); }); app.post('/a/b', (c) => c.json({})); ${RIGHT}`);

  const reason = 'the interpreter has no model for "c.req.path" (main.ts:3)';
  assert.deepEqual(proof, { 'POST /a/b': `UNKNOWN: ${reason}`, 'POST /right': `UNKNOWN: the interpreter does not follow POST /a/b to its end, because ${reason}${EVERY_ROUTE}` });
});

void test('doubt: middleware on paths inside each other hold back no proof, and two that only cross do', async () => {
  const uses = (first: string, second: string): string => `app.use('${first}', (_c, next) => next());\napp.use('${second}', (_c, next) => next()); ${RIGHT}`;

  assert.deepEqual(await proofOf(uses('/a/*', '/a/b/*')), { 'POST /right': 'PROVED' });
  assert.deepEqual(await proofOf(uses('/a/:x', '/:y/b')), {
    'POST /right': `UNKNOWN: the interpreter does not follow a request to /a/:x without a route to its end, because a request to /a/:x (main.ts:2) can meet the middleware of /:y/b (main.ts:3) or not, and the interpreter does not follow which${EVERY_ROUTE}`,
  });
});

void test('depth: a chain that is too deep is refused, and one of 40 middleware is followed', async () => {
  const deep = (count: number): string => `for (let index = 0; index < ${count}; index += 1) app.use(async (_c, next) => { if (index >= 0) { try { await next(); } finally { index; } } });\n${WRONG_ROUTE}`;

  assert.deepEqual(await proofOf(deep(40)), { 'POST /a': 'VIOLATED' });
  assert.deepEqual(await proofOf(deep(60)), { 'POST /a': 'UNKNOWN: the app called its functions more than 50 deep, as an endless recursion does' });
});

// The model states these facts, and the interpreter never runs Hono. So here the real one says in which order its functions run.
void test.each(
  [
    { what: 'the order of the file', path: '/a/b', seen: ['use *', 'use /a/*', 'mw', 'handler', '/mw', '/use /a/*', '/use *'] },
    { what: 'a path without a route', path: '/a/none', seen: ['use *', 'use /a/*', 'notFound', '/use /a/*', '/use *'] },
    { what: 'a path that only * meets', path: '/none', seen: ['use *', 'notFound', '/use *'] },
    { what: 'a throw, which the middleware around it do not see', path: '/a/throws', seen: ['use *', 'use /a/*', 'error no', '/use /a/*', '/use *'] },
  ],
  ({ what, path, seen }) =>
    test(`Hono: ${what}`, async () => {
      const log: string[] = [];
      const noting = (name: string) => async (_c: unknown, next: () => Promise<void>) => {
        log.push(name);
        await next();
        log.push(`/${name}`);
      };
      const app = defineApp(database({}));
      app.onError((error, c) => {
        log.push(`error ${error.message}`);
        return c.json({}, 500);
      });
      app.notFound((c) => {
        log.push('notFound');
        return c.json({}, 404);
      });
      app.use(noting('use *'));
      app.use('/a/*', noting('use /a/*'));
      app.post('/a/throws', () => {
        throw new Error('no');
      });
      app.post('/a/b', noting('mw'), (c) => {
        log.push('handler');
        return c.json({});
      });
      app.use(noting('behind the route'));

      await app.request(path, { method: 'POST' }, {});

      // A request that no route answers reaches the middleware at the end of the file too.
      assert.deepEqual(log.filter((name) => !name.endsWith('behind the route')), seen);
    }),
);

// One question for each function that the request meets, from the one that threw to the first one, and one for the request as a whole.
void test.each(
  [
    { functions: 1, asked: 1 },
    { functions: 2, asked: 3 },
    { functions: 3, asked: 4 },
  ],
  ({ functions, asked }) =>
    test(`Hono: an error handler that throws each time is asked ${asked} times for ${functions} functions`, async () => {
      let count = 0;
      const app = defineApp(database({}));
      app.onError((error) => {
        count += 1;
        throw error;
      });
      for (let index = 1; index < functions; index += 1) app.use((_c, next) => next());
      app.post('/a', async () => {
        throw new Error('no');
      });

      await assert.rejects(async () => app.request('/a', { method: 'POST' }, {}));

      assert.equal(count, asked);
    }),
);

// `next()` twice throws an error of Hono, which a `catch` can see. So the interpreter refuses it.
void test('Hono: a second call of next() throws in the middleware', async () => {
  const seen: unknown[] = [];
  const app = defineApp(database({}));
  app.use(async (_c, next) => {
    await next();
    await next().catch((error: unknown) => seen.push(String(error)));
  });
  app.post('/a', (c) => c.json({}));

  await app.request('/a', { method: 'POST' }, {});

  assert.deepEqual(seen, ['Error: next() called multiple times']);
});
