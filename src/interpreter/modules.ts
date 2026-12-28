import { readFile, realpath } from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HTTPException } from 'hono/http-exception';
import { describeError } from '../check/ending.ts';
import { refuse } from '../check/execution.ts';
import { calls, Frame } from './calls.ts';
import { Thrown } from './completion.ts';
import { frameworkExports, honoFunctions } from './framework.ts';
import { isAppFunction } from './functions.ts';
import type { AppFunction } from './functions.ts';
import { libraryValue, NodeValue } from './library.ts';
import type { Foreign } from './library.ts';
import { moduleState } from './module-state.ts';
import { readModule } from './reader.ts';
import { ModuleNamespace, Scope } from './scope.ts';
import type { Binding } from './scope.ts';
import { executeAll } from './statements.ts';
import type { Export, Import, Line, ModuleTree, Request, UnreadFunction } from './tree.ts';

// The one place that loads a file of an app or a package.

/** One file of an app, as the interpreter gets it. */
export interface AppFile {
  /** The real path. Two ways to one file give the same one. */
  readonly path: string;
  readonly source: string;
}

/** Where the files of an app are. */
export interface AppFiles {
  /** Fails as `readFile` does when no file is there. */
  open(path: string): Promise<AppFile>;
}

export const diskFiles: AppFiles = {
  open: async (path) => {
    const real = await realpath(path);
    return { path: real, source: await readFile(real, 'utf8') };
  },
};

/** The files that Node.js reads as a module with the grammar that the reader takes for their end. */
const MODULE_FILES: ReadonlySet<string> = new Set(['.ts', '.mts', '.js', '.mjs']);

const DEFAULT = 'default';

/** What is not there, in the words of `readFile` and `realpath`. */
function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && ['ENOENT', 'ENOTDIR', 'EISDIR'].includes(String(error.code));
}

/** Two files that a star passes on have an export of this name, so JavaScript gives neither. */
const AMBIGUOUS = Symbol('ambiguous');

/** What an import finds behind `from`: a file of the app, or a library. */
interface Exporter {
  /** Gives nothing for a name that is not exported. */
  exported(name: string): Binding | typeof AMBIGUOUS | undefined;
  /** What `export *` passes on: every name but `default`. */
  readonly names: Iterable<string>;
  /** What `import * as name` gives. */
  readonly namespace: unknown;
}

/** A value that is there from the start and that nobody writes, such as the namespace of a file. */
class Fixed implements Binding {
  readonly isReady = true;
  readonly #value: () => unknown;

  constructor(value: () => unknown) {
    this.#value = value;
  }

  read(): unknown {
    return this.#value();
  }

  write(): never {
    throw new TypeError('the interpreter writes to an import');
  }
}

/** Whether an import names a module of Node.js itself, such as `node:fs` or `fs`. */
function isOfNode(specifier: string): boolean {
  return process.getBuiltinModule(specifier) !== undefined;
}

/** A package or a module of Node.js. The real one is loaded. A few functions of Hono are the ones of the interpreter. */
class LibraryModule implements Exporter {
  readonly #specifier: string;
  readonly #exports: Readonly<Record<string, unknown>>;
  readonly #bindings = new Map<string, Binding>();

  constructor(specifier: string, exports: Readonly<Record<string, unknown>>) {
    this.#specifier = specifier;
    this.#exports = exports;
  }

  #valueOf(name: string, value: unknown): Foreign {
    return isOfNode(this.#specifier) ? new NodeValue(this.#specifier, name, value) : libraryValue(this.#specifier, name, value);
  }

  exported(name: string): Binding | undefined {
    if (!Object.hasOwn(this.#exports, name)) return undefined;
    const known = honoFunctions.get(this.#specifier)?.get(name);
    const binding = this.#bindings.get(name) ?? new Fixed(() => known ?? this.#valueOf(name, this.#exports[name]));
    this.#bindings.set(name, binding);
    return binding;
  }

  get names(): Iterable<string> {
    return Object.keys(this.#exports).filter((name) => name !== DEFAULT);
  }

  get namespace(): unknown {
    return this.#valueOf(this.#specifier, this.#exports);
  }
}

/** A module whose values the interpreter knows itself, every one of them. */
class KnownModule implements Exporter {
  readonly #bindings: ReadonlyMap<string, Binding>;
  readonly namespace: ModuleNamespace;

  constructor(exports: ReadonlyMap<string, unknown>) {
    this.#bindings = new Map([...exports].map(([name, value]) => [name, new Fixed(() => value)]));
    this.namespace = new ModuleNamespace(this.#bindings);
  }

  exported(name: string): Binding | undefined {
    return this.#bindings.get(name);
  }

  get names(): Iterable<string> {
    return this.#bindings.keys();
  }
}

const frameworkModule = new KnownModule(frameworkExports);

/** The packages that the interpreter knows as it knows the framework. The class is the real one, like the classes of errors of JavaScript. */
const knownPackages: ReadonlyMap<string, KnownModule> = new Map([['hono/http-exception', new KnownModule(new Map([['HTTPException', HTTPException]]))]]);

/** The file that an app imports the framework from. An app finds it by a path or through a link, and the interpreter never reads it. */
const FRAMEWORK_FILE = await realpath(join(import.meta.dirname, '../index.ts'));

async function isFramework(path: string): Promise<boolean> {
  try {
    return (await realpath(path)) === FRAMEWORK_FILE;
  } catch (error) {
    // Whoever opens the file says that it is not there. The files of a test are in no folder.
    if (isMissing(error)) return false;
    throw error;
  }
}

/** A file of the app that was read, with everything that it needs. */
interface SourceFile {
  /** Its path from the folder of the main file, as a reason names it. */
  readonly name: string;
  readonly tree: ModuleTree;
  /** What stands behind each `from` of the file: another file, the name of a library, or a module that is there already. */
  readonly needs: ReadonlyMap<string, Need>;
}

type Need = { readonly kind: 'file'; readonly file: SourceFile } | { readonly kind: 'library'; readonly specifier: string } | { readonly kind: 'framework' };

/** The folder of the package that an import in a file finds. Node.js itself looks for it. */
async function packageFolder({ specifier, line }: Request, from: string): Promise<string | undefined> {
  let manifest: string | undefined;
  try {
    manifest = findPackageJSON(specifier, from);
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if (code === 'ERR_MODULE_NOT_FOUND' || code === 'ERR_INVALID_MODULE_SPECIFIER') return undefined;
    if (code === 'ERR_INVALID_PACKAGE_CONFIG') return refuse(`Node.js cannot read a package.json (${describeError(error)})${line.describe()}`);
    throw error;
  }
  return manifest === undefined ? undefined : realpath(dirname(manifest));
}

/**
 * The checker loads each library once, as this file finds it, and every file of the app gets that one. So every file that imports it must find the same package.
 * @param name the file, as a reason names it
 */
async function assertSamePackage(request: Request, from: string, name: string): Promise<void> {
  const { specifier, line } = request;
  if (isOfNode(specifier)) return;
  if (/^[#/\\]|:/.test(specifier)) refuse(`the interpreter does not load "${specifier}", which is no file of the app and no package${line.describe()}`);
  const [found, own] = await Promise.all([packageFolder(request, from), packageFolder(request, import.meta.filename)]);
  if (found === undefined || own === undefined) refuse(`the interpreter does not find the package of "${specifier}", or finds another one than the app does${line.describe()}`);
  if (found !== own) refuse(`the file ${name} finds the package of "${specifier}" in ${found}, and the checker finds it in ${own}${line.describe()}`);
}

/** Reads the main file of an app and every file that it reaches. No code runs yet. */
class SourceReader {
  readonly #files: AppFiles;
  readonly #folder: string;
  readonly #read = new Map<string, SourceFile>();
  /** The paths of the files whose imports are read now, each one imported by the one before it. */
  readonly #ongoing: string[] = [];
  /** Each file after the files that it imports. JavaScript evaluates them in this order. */
  readonly order: SourceFile[] = [];
  /** The first import of each library, in the order in which the files name them. */
  readonly libraries = new Map<string, Request>();

  constructor(files: AppFiles, folder: string) {
    this.#files = files;
    this.#folder = folder;
  }

  async read({ path, source }: AppFile): Promise<SourceFile> {
    const tree = readModule(source, path);
    const needs = new Map<string, Need>();
    const file: SourceFile = { name: this.#nameOf(path), tree, needs };
    this.#read.set(path, file);
    this.#ongoing.push(path);
    for (const request of tree.requests) if (!needs.has(request.specifier)) needs.set(request.specifier, await this.#needed(request, path));
    this.#ongoing.pop();
    this.order.push(file);
    return file;
  }

  #nameOf(path: string): string {
    return relative(this.#folder, path);
  }

  async #needed(request: Request, from: string): Promise<Need> {
    const { specifier, line } = request;
    if (!/^\.\.?\//.test(specifier)) {
      await assertSamePackage(request, from, this.#nameOf(from));
      if (!this.libraries.has(specifier)) this.libraries.set(specifier, request);
      return { kind: 'library', specifier };
    }
    const url = new URL(specifier, pathToFileURL(from));
    if (url.search !== '' || url.hash !== '') refuse(`the interpreter does not read "${specifier}", because a "?" or a "#" makes a second module of one file${line.describe()}`);
    const path = fileURLToPath(url);
    if (await isFramework(path)) return { kind: 'framework' };
    const opened = await this.#open(path, specifier, line);
    const known = this.#read.get(opened.path);
    if (!known) return { kind: 'file', file: await this.read(opened) };
    if (this.#ongoing.includes(opened.path)) refuse(`the files ${this.#nameOf(from)} and ${known.name} import each other, and the interpreter follows no such cycle${line.describe()}`);
    return { kind: 'file', file: known };
  }

  async #open(path: string, specifier: string, line: Line): Promise<AppFile> {
    if (!MODULE_FILES.has(extname(path))) refuse(`the interpreter reads only files with the end .ts, .mts, .js or .mjs, and not "${specifier}"${line.describe()}`);
    try {
      return await this.#files.open(path);
    } catch (error) {
      if (isMissing(error)) return refuse(`the file "${specifier}" is not there${line.describe()}`);
      throw error;
    }
  }
}

/** Loads a library for real. An `import()` looks from this file and not from the app, so `assertSamePackage` must hold for every file that imports it. */
async function importLibrary({ specifier, line }: Request): Promise<Exporter> {
  // Every file of the app finds the package of the checker, so the class is the one that the framework asks for.
  const known = knownPackages.get(specifier);
  if (known) return known;
  let exports: Readonly<Record<string, unknown>>;
  try {
    exports = await import(specifier);
  } catch (error) {
    return refuse(`the library "${specifier}" does not load (${describeError(error)})${line.describe()}`);
  }
  return new LibraryModule(specifier, exports);
}

/** A file of the app whose code ran. */
class AppModule implements Exporter {
  readonly #exports = new Map<string, Binding | typeof AMBIGUOUS>();

  /** @param exporterOf what stands behind a `from` of the file */
  constructor({ name, tree }: SourceFile, exporterOf: (specifier: string) => Exporter) {
    const scope = new Scope();
    const imports = new Map<string, Binding>();
    for (const each of tree.imports) {
      const binding = bindingBehind(each, exporterOf(each.specifier));
      imports.set(each.local, binding);
      scope.import(each.local, binding);
    }
    evaluate(name, tree, scope);
    for (const each of tree.exports) {
      if (each.kind === 'all') continue;
      if (each.kind === 'local') {
        // An import that is passed on is the variable of the first file, and not a second one.
        const binding = imports.get(each.local) ?? scope.find(each.local);
        this.#exports.set(each.exported, binding ?? refuse(`the file exports the name "${each.local}", and it has no such variable${each.line.describe()}`));
      } else {
        this.#exports.set(each.exported, bindingBehind(each, exporterOf(each.specifier)));
      }
    }
    this.#passAllOn(tree.exports, exporterOf);
  }

  /** The names of each `export *`. A name that the file itself exports comes first. */
  #passAllOn(exports: readonly Export[], exporterOf: (specifier: string) => Exporter): void {
    const own = new Set(this.#exports.keys());
    for (const each of exports) {
      if (each.kind !== 'all') continue;
      const exporter = exporterOf(each.specifier);
      for (const name of exporter.names) {
        const binding = exporter.exported(name);
        if (own.has(name) || binding === undefined) continue;
        const other = this.#exports.get(name);
        this.#exports.set(name, other === undefined || other === binding ? binding : AMBIGUOUS);
      }
    }
  }

  exported(name: string): Binding | typeof AMBIGUOUS | undefined {
    return this.#exports.get(name);
  }

  get names(): Iterable<string> {
    return [...this.#exports.keys()].filter((name) => name !== DEFAULT);
  }

  get namespace(): unknown {
    const bindings = new Map<string, Binding>();
    for (const [name, binding] of this.#exports) if (binding !== AMBIGUOUS) bindings.set(name, binding);
    return new ModuleNamespace(bindings);
  }
}

/** JavaScript does not load a file that imports a name which is not there. */
function bindingOf(name: string, { specifier, line }: Request, exporter: Exporter): Binding {
  const binding = exporter.exported(name);
  if (binding === AMBIGUOUS) return refuse(`"${specifier}" gets the export "${name}" from two files${line.describe()}`);
  return binding ?? refuse(`"${specifier}" has no export "${name}"${line.describe()}`);
}

function namespaceOf(exporter: Exporter): Binding {
  const { namespace } = exporter;
  return new Fixed(() => namespace);
}

/** What an import, or an export with a `from`, takes out of the file or the library behind it. */
function bindingBehind(each: Import | Extract<Export, { kind: 'forwarded' | 'namespace' }>, exporter: Exporter): Binding {
  return each.kind === 'namespace' ? namespaceOf(exporter) : bindingOf(each.imported, each, exporter);
}

/** Runs the code of a file from top to bottom. An error of the app there ends the app, as in Node.js. */
function evaluate(name: string, { statements, line }: ModuleTree, scope: Scope): void {
  moduleState.load(() => {
    try {
      calls.run(
        new Frame(),
        () => {
          const { kind } = executeAll(statements, scope);
          // JavaScript does not load such a file, and the parser of TypeScript does not say so.
          if (kind !== 'normal') refuse(`a "${kind}" stands ${kind === 'return' ? 'outside a function' : 'in nothing that it can end'}${line.describe()}`);
        },
        line,
      );
    } catch (error) {
      if (error instanceof Thrown) refuse(`${name} ends with an error while it loads (${describeError(error.value)})`);
      throw error;
    }
  });
}

/** An app whose modules are evaluated. */
export class App {
  readonly #main: Exporter;
  /** The functions in all the files that the interpreter could not read. Nobody knows what they do. */
  readonly unread: readonly UnreadFunction[];

  constructor(main: Exporter, unread: readonly UnreadFunction[]) {
    this.#main = main;
    this.unread = unread;
  }

  /** The value of an export of the main file. A function in it is a function of the app, and `callHandler` can run it. */
  exported(name: string): unknown {
    const binding = this.#main.exported(name);
    if (binding === undefined || binding === AMBIGUOUS) return refuse(`the app has no export "${name}"`);
    return binding.read();
  }

  /** The function that the main file exports under this name. */
  handler(name: string): AppFunction {
    const value = this.exported(name);
    return isAppFunction(value) ? value : refuse(`the export "${name}" of the app is no function of the app`);
  }
}

/**
 * Reads an app and evaluates its modules once, before any handler runs. A relative import is a file of the app, and the interpreter evaluates it. Every other import is a library, and Node.js loads it.
 * It refuses the whole app when it cannot follow the code of one of the files. A function that it cannot read is refused when somebody calls it.
 * @param path the path of the main file
 */
export async function loadApp(path: string, files: AppFiles = diskFiles): Promise<App> {
  const main = await files.open(path);
  const reader = new SourceReader(files, dirname(main.path));
  const file = await reader.read(main);
  const libraries = new Map<string, Exporter>();
  for (const [specifier, request] of reader.libraries) libraries.set(specifier, await importLibrary(request));

  const modules = new Map<SourceFile, AppModule>();
  const found = (exporter: Exporter | undefined): Exporter => {
    if (!exporter) throw new TypeError('the interpreter evaluates a file before a module that it imports');
    return exporter;
  };
  const exporterOf = (need: Need | undefined): Exporter | undefined => {
    switch (need?.kind) {
      case 'file':
        return modules.get(need.file);
      case 'library':
        return libraries.get(need.specifier);
      case 'framework':
        return frameworkModule;
      case undefined:
        return undefined;
    }
  };
  for (const each of reader.order) modules.set(each, new AppModule(each, (specifier) => found(exporterOf(each.needs.get(specifier)))));
  return new App(found(modules.get(file)), reader.order.flatMap(({ tree }) => tree.unread));
}
