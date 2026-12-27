import { Thrown } from '../../src/interpreter/completion.ts';
import { readHandler } from '../../src/interpreter/reader.ts';
import { callFunction } from '../../src/interpreter/statements.ts';
import type { Kind } from './kinds.ts';
import type { Snippet } from './snippet.ts';
import { mainFile, SnippetLoader } from './snippet-loader.ts';
import type { Handler } from './snippet-loader.ts';

/**
 * Gives the judge a handler that interprets the text of a snippet. JavaScript never runs that text.
 * The other files of a snippet are not read: an `import` is refused, so nothing can reach them.
 */
export class InterpreterLoader extends SnippetLoader {
  override async rewritten(snippet: Snippet, kind: Kind): Promise<Handler> {
    const handler = readHandler(mainFile(kind, snippet.setup, snippet.body), 'main.ts');
    return async (...values) => {
      try {
        // The list of one is made here and not in the text, as box.ts does it for JavaScript.
        return [callFunction(handler, values)];
      } catch (error) {
        throw error instanceof Thrown ? error.value : error;
      }
    };
  }
}
