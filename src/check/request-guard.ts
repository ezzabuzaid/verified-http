import { AsyncLocalStorage } from 'node:async_hooks';
import { Context } from 'hono';
import { HonoRequest } from 'hono/request';
import { checkSessionOf } from '../app/check-session.ts';
import { executions } from './execution.ts';
import type { Executions } from './execution.ts';

/** The members of a request that say nothing about what a client sent, or that the guard judges in their own way. */
const UNGUARDED = new Set<PropertyKey>(['constructor', 'routeIndex', 'addValidatedData', 'valid', 'raw']);

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

/** One call of one handler or middleware. */
class HandlerCall {
  /** Whether code of the app ran in this call. Until then only Hono ran in it. */
  isOfApp = false;
  /** The parts of the request that Hono read in this call. */
  readonly reads: Set<string>;

  constructor(...reads: string[]) {
    this.reads = new Set(reads);
  }
}

/**
 * Keeps code of the app from reading the request of a check run past `input()`. That request is a stand-in without a query, a header or a real body, so a condition on them says nothing.
 * Hono reads the same object, so the guard asks who runs. Each handler and each middleware runs in a call of its own, and the rewriter reports each entry of a function of the app.
 * A read is allowed as long as no code of the app ran in the call. A read outside each call is refused too.
 * What Hono read may not reach the app either: after such a read, a function of the app may get only the context.
 */
export class RequestGuard {
  readonly #executions: Executions;
  readonly #calls = new AsyncLocalStorage<HandlerCall>();
  readonly #guarded = new WeakSet<object>();
  /** What `input()` gave. */
  readonly #declared = new WeakSet<object>();
  /** The real request behind each object that the app got for `c.req.raw`. */
  readonly #hidden = new WeakMap<object, Request>();

  constructor(runs: Executions) {
    this.#executions = runs;
    this.#watchContexts();
  }

  /** Runs one handler, or code of the checker that reads for the app. */
  call<Result>(work: () => Result): Result {
    return this.#calls.run(new HandlerCall(), work);
  }

  /**
   * A function of the app starts.
   * @param received the values of its parameters
   */
  enter(received: readonly unknown[]): void {
    const call = this.#calls.getStore();
    if (!call) return;
    call.isOfApp = true;
    if (call.reads.size > 0 && !received.every((value) => this.#isHarmless(value))) this.#refuse([...call.reads].join(', '));
  }

  /** Data that `input()` gives, so the app may read it with `c.req.valid()`. */
  declare(data: unknown): void {
    if (isObject(data)) this.#declared.add(data);
  }

  /** Gives a request to a Hono app. The app above it can only pass `c.req.raw` on, so the app below gets the real request, and its handlers are guarded as all others are. */
  passOn<Result>(request: unknown, answer: (request: unknown) => Result): Result {
    const real = isObject(request) ? this.#hidden.get(request) : undefined;
    // The app below can have a `getPath` of its own. That function would get the real request, so the read counts here.
    return real ? this.#calls.run(new HandlerCall('c.req.raw'), () => answer(real)) : answer(request);
  }

  /** Every context gives its request here, also one of a Hono app that the checker does not know. */
  #watchContexts(): void {
    const own = Object.getOwnPropertyDescriptor(Context.prototype, 'req')?.get;
    if (!own) throw new TypeError('the context of this Hono has no getter "req", so the checker cannot guard the request');
    const guard = this;
    Object.defineProperty(Context.prototype, 'req', {
      configurable: true,
      get(this: Context): HonoRequest {
        const request: HonoRequest = Reflect.apply(own, this, []);
        if (guard.#executions.isInRun || checkSessionOf(this.env)) guard.#guard(request);
        return request;
      },
    });
  }

  /** Puts a guard before each member that this Hono has, so a member of a later Hono is guarded too. */
  #guard(request: HonoRequest): void {
    if (this.#guarded.has(request)) return;
    this.#guarded.add(request);
    // The own members come first, because each guard becomes an own member too.
    for (const [owner, enumerable] of [[request, true], [HonoRequest.prototype, false]] as const) {
      for (const key of Reflect.ownKeys(owner)) if (!UNGUARDED.has(key)) this.#guardMember(request, owner, key, enumerable);
    }
    this.#guardRaw(request);
    const { valid } = request;
    Object.defineProperty(request, 'valid', {
      value: (target: string) => {
        const data: unknown = Reflect.apply(valid, request, [target]);
        const isDeclared = data === undefined || (isObject(data) && this.#declared.has(data));
        if (!isDeclared) this.#read(`c.req.valid('${target}')`);
        return data;
      },
    });
  }

  #guardMember(request: HonoRequest, owner: object, key: PropertyKey, enumerable: boolean): void {
    const member = Object.getOwnPropertyDescriptor(owner, key);
    let value: unknown = member?.value;
    const name = typeof key === 'symbol' ? 'the matched routes of c.req' : `c.req.${String(key)}`;
    Object.defineProperty(request, key, {
      enumerable,
      get: () => {
        this.#read(name);
        // A getter of Hono reads `raw` for itself. That is part of this read, and no read of its own.
        const get = member?.get;
        return get ? this.call(() => Reflect.apply(get, request, [])) : value;
      },
      set: (next: unknown) => (value = next),
    });
  }

  /** Hono gets the real `raw`. The app gets an object that it can pass on, but not read. */
  #guardRaw(request: HonoRequest): void {
    let { raw } = request;
    let hidden = this.#hide(raw);
    Object.defineProperty(request, 'raw', {
      enumerable: true,
      get: () => {
        const call = this.#calls.getStore();
        if (!call || call.isOfApp) return hidden;
        this.#read('c.req.raw');
        return raw;
      },
      set: (next: Request) => {
        raw = this.#hidden.get(next) ?? next;
        hidden = this.#hide(raw);
      },
    });
  }

  #hide(raw: Request): Request {
    const refuse = (): never => this.#refuse('c.req.raw');
    const hidden = new Proxy(raw, {
      // An `async` function that gives the object asks whether it is a promise.
      get: (_raw, key) => (key === 'then' ? undefined : this.#refuse(`c.req.raw.${String(key)}`)),
      has: refuse,
      ownKeys: refuse,
      getOwnPropertyDescriptor: refuse,
    });
    this.#hidden.set(hidden, raw);
    return hidden;
  }

  #read(what: string): void {
    const call = this.#calls.getStore();
    if (!call || call.isOfApp) this.#refuse(what);
    else call.reads.add(what);
  }

  #refuse(what: string): never {
    return this.#executions.refuse(`the handler reads the request directly (${what}), and the checker knows only the input that input() declares`);
  }

  /** Whether a value that Hono gives to the app can hold no part of the request: the context, its request and its tables, which are guarded, and the function `next`. */
  #isHarmless(value: unknown): boolean {
    if (value === undefined || typeof value === 'function' || value instanceof Context) return true;
    return isObject(value) && (this.#guarded.has(value) || checkSessionOf(value) !== undefined);
  }
}

export const requestGuard = new RequestGuard(executions);
