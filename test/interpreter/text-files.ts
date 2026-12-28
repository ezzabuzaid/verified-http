import { join } from 'node:path';
import type { AppFiles } from '../../src/interpreter/modules.ts';

/** An app whose files stand in a test. Its folder is not on the disk, and an import from it finds a real file as from every other folder of `apps`. */
export class TextFiles implements AppFiles {
  readonly #folder = join(import.meta.dirname, 'apps/in-memory');
  readonly #files: Readonly<Record<string, string>>;

  constructor(files: Readonly<Record<string, string>>) {
    this.#files = files;
  }

  /** The path of the first file. */
  get main(): string {
    return join(this.#folder, 'main.ts');
  }

  async open(path: string): Promise<{ readonly path: string; readonly source: string }> {
    const source = this.#files[path.slice(this.#folder.length + 1)];
    if (source === undefined) throw Object.assign(new Error(`no file ${path}`), { code: 'ENOENT' });
    return { path, source };
  }
}
