import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { Rewriter } from './rewriter.ts';

/** Makes Node.js load the files of an app in their rewritten form. */
export class AppLoader {
  readonly #rewriter: Rewriter;
  readonly #root: string;

  /** @param root the URL of the folder that holds the app */
  constructor(rewriter: Rewriter, root: string) {
    this.#rewriter = rewriter;
    this.#root = root;
  }

  install(): void {
    // A stack trace of rewritten code then has the lines of the app.
    process.setSourceMapsEnabled(true);
    registerHooks({
      resolve: (specifier, context, nextResolve) => {
        const isFactory = specifier === 'hono/factory' && this.#isOfApp(context.parentURL ?? '');
        return isFactory ? { url: import.meta.resolve('./hono-factory.ts'), shortCircuit: true } : nextResolve(specifier, context);
      },
      load: (url, context, nextLoad) => {
        if (!this.#isOfApp(url)) return nextLoad(url, context);
        const path = fileURLToPath(url);
        return { format: 'module', shortCircuit: true, source: this.#rewriter.rewrite(readFileSync(path, 'utf8'), path) };
      },
    });
  }

  #isOfApp(url: string): boolean {
    return url.startsWith(this.#root) && url.endsWith('.ts') && !url.includes('/node_modules/');
  }
}
