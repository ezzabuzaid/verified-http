import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Thrown } from '../../src/interpreter/completion.ts';
import { callHandler } from '../../src/interpreter/functions.ts';
import { diskFiles, loadApp } from '../../src/interpreter/modules.ts';
import type { AppFiles } from '../../src/interpreter/modules.ts';
import type { Kind } from './kinds.ts';
import { codeFor } from './snippet.ts';
import type { Snippet } from './snippet.ts';
import { mainFile, SnippetLoader } from './snippet-loader.ts';
import type { Handler } from './snippet-loader.ts';

/** Gives the judge a handler that interprets the files of a snippet. JavaScript never runs their text. Each load evaluates the modules again, so it has a state of its own. */
export class InterpreterLoader extends SnippetLoader {
  override async rewritten(snippet: Snippet, kind: Kind): Promise<Handler> {
    // No such folder exists. As in snippet-loader.ts it stands two folders below this one, so an import of a real file finds it from there.
    const folder = join(import.meta.dirname, 'loaded', randomUUID());
    const main = join(folder, 'main.ts');
    const sources = new Map(Object.entries(snippet.files).map(([name, code]) => [join(folder, name), codeFor(kind, code)]));
    sources.set(main, mainFile(kind, snippet.setup, snippet.body));
    const files: AppFiles = {
      open: async (path) => {
        const source = sources.get(path);
        return source === undefined ? diskFiles.open(path) : { path, source };
      },
    };
    const handler = (await loadApp(main, files)).handler('default');
    return async (...values) => {
      try {
        // The list of one is made here and not in the text, as box.ts does it for JavaScript.
        return [callHandler(handler, values)];
      } catch (error) {
        throw error instanceof Thrown ? error.value : error;
      }
    };
  }
}
