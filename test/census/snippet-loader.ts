import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import type { ModuleHooks } from 'node:module';
import type { Context } from 'hono';
import { Rewriter } from '../../src/check/rewriter.ts';
import { boxResults } from './box.ts';
import type { Kind } from './kinds.ts';
import { codeFor } from './snippet.ts';
import type { Snippet } from './snippet.ts';

/** A loaded snippet. Its result comes in a list of one, see box.ts. */
export type Handler = (v: unknown, w: unknown, c: Context) => Promise<readonly [unknown] | undefined>;

interface Source {
  readonly format: 'module' | 'module-typescript';
  readonly source: string;
}

/** Loads a snippet as a real module, from memory. Each load is a new module with its own state. */
export class SnippetLoader implements Disposable {
  readonly #rewriter = new Rewriter(import.meta.resolve('../../src/check/operators.ts'));
  readonly #sources = new Map<string, Source>();
  readonly #hooks: ModuleHooks;

  constructor() {
    this.#hooks = registerHooks({
      resolve: (specifier, context, nextResolve) => {
        const url = URL.parse(specifier, context.parentURL)?.href;
        return url !== undefined && this.#sources.has(url) ? { url, shortCircuit: true } : nextResolve(specifier, context);
      },
      load: (url, context, nextLoad) => {
        const source = this.#sources.get(url);
        return source ? { ...source, shortCircuit: true } : nextLoad(url, context);
      },
    });
  }

  /** The snippet as Node.js runs it. */
  plain(snippet: Snippet, kind: Kind): Promise<Handler> {
    return this.#load(snippet, kind, (code) => ({ format: 'module-typescript', source: code }));
  }

  /** The snippet as the checker runs it. */
  rewritten(snippet: Snippet, kind: Kind): Promise<Handler> {
    return this.#load(snippet, kind, (code, name) => ({ format: 'module', source: this.#rewriter.rewrite(code, name) }));
  }

  [Symbol.dispose](): void {
    this.#hooks.deregister();
  }

  async #load(snippet: Snippet, kind: Kind, turn: (code: string, name: string) => Source): Promise<Handler> {
    // No such folder exists. It gives the files of the snippet a place, two folders below this one, for their imports.
    const folder = new URL(`./loaded/${randomUUID()}/`, import.meta.url);
    // The body is a block of its own, so that a snippet can have a `c` of its own.
    const main = `${snippet.setup}\nexport default async function handler(v: any, w: any, c: any): Promise<any> {\n{\n${boxResults(snippet.body)}\n}\n}\n`;
    for (const [name, code] of Object.entries({ ...snippet.files, 'main.ts': main })) {
      this.#sources.set(new URL(name, folder).href, turn(codeFor(kind, code), name));
    }
    const module: { readonly default: Handler } = await import(new URL('main.ts', folder).href);
    return module.default;
  }
}
