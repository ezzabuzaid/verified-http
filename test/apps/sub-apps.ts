import { Hono } from 'hono';
import type { Context } from 'hono';
import { createFactory } from 'hono/factory';
import { mount } from 'hono/mount';
import * as z from 'zod';
import { database, defineApp, input, integer, table, text } from '../../src/index.ts';

// Each route writes a `done` that is larger than `total` and then ends in its own way, in an app that the file makes itself.
// Nobody means the error of a `/…/uses-what-the-checker-lacks` route. So the checker must see it, whatever the error handler answers in a check run.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }), status: text() }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

type Env = typeof app extends Hono<infer E> ? E : never;

const Id = z.object({ id: z.int32().min(1) });
const answers500 = (_error: unknown, c: Context) => c.json({}, 500);

const route = (path: string, on: Hono<Env>, end: (status: string) => unknown) =>
  on.post(path, input(Id), async (c) => {
    const { id } = c.req.valid('json');
    const task = await c.env.tasks.get(id);
    if (!task) return c.json({}, 404);
    await c.env.tasks.update(id, { done: task.total + 1 });
    end(task.status);
    return c.json({}, 200);
  });
const usesWhatTheCheckerLacks = (status: string) => status.length.toFixed();
const throws = () => {
  throw new Error('the printer is off');
};

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 0, status: 'open' });
  return c.json({}, 201);
});

// An error handler is seen however the app gives it.
const bracket = new Hono<Env>();
bracket['onError'](answers500);
route('/uses-what-the-checker-lacks', bracket, usesWhatTheCheckerLacks);
app.route('/bracket', bracket);

const taken = new Hono<Env>();
const { onError } = taken;
onError(answers500);
route('/uses-what-the-checker-lacks', taken, usesWhatTheCheckerLacks);
app.route('/taken', taken);

const based = new Hono<Env>().basePath('/based');
based['onError'](answers500);
route('/uses-what-the-checker-lacks', based, usesWhatTheCheckerLacks);
app.route('/', based);

class Printers extends Hono<Env> {
  constructor() {
    super();
    this['onError'](answers500);
  }
}
const printers = new Printers();
route('/uses-what-the-checker-lacks', printers, usesWhatTheCheckerLacks);
app.route('/subclass', printers);

// An app that is called through `fetch` answers its errors itself, also without an error handler of its own.
const fetched = new Hono<Env>();
route('/fetched/uses-what-the-checker-lacks', fetched, usesWhatTheCheckerLacks);
route('/fetched/throws', fetched, throws);
route('/fetched/answers', fetched, () => {});
app.post('/fetched/uses-what-the-checker-lacks', (c) => fetched.fetch(c.req.raw, c.env));
app.post('/fetched/throws', (c) => fetched.fetch(c.req.raw, c.env));
app.post('/fetched/answers', (c) => fetched.fetch(c.req.raw, c.env));

const basedFetched = new Hono<Env>().basePath('/based-fetched');
route('/uses-what-the-checker-lacks', basedFetched, usesWhatTheCheckerLacks);
app.post('/based-fetched/uses-what-the-checker-lacks', (c) => basedFetched.fetch(c.req.raw, c.env));

const mounted = new Hono<Env>();
route('/uses-what-the-checker-lacks', mounted, usesWhatTheCheckerLacks);
app.post('/mounted/*', mount(mounted.fetch, (c) => c.env));
app.post('/mounted/uses-what-the-checker-lacks', (c) => c.notFound());

const made = createFactory<Env>().createApp();
route('/factory/uses-what-the-checker-lacks', made, usesWhatTheCheckerLacks);
app.post('/factory/uses-what-the-checker-lacks', (c) => made.fetch(c.req.raw, c.env));

// An app under `route` that has no error handler gives its errors to the app above it. This one answers 409, so the wrong write stays.
const above = new Hono<Env>();
above.onError((_error, c) => c.json({}, 409));
const below = new Hono<Env>();
route('/throws', below, throws);
above.route('/below', below);
const belowBased = new Hono<Env>().basePath('/below-based');
route('/throws', belowBased, throws);
above.route('/', belowBased);
app.route('/above', above);
