/** Each module of Node.js that is loaded, and each object and function that it exports, with the name of the module. */
type NodeParts = ReadonlyMap<unknown, string>;

function isPart(value: unknown): boolean {
  return typeof value === 'function' || (typeof value === 'object' && value !== null);
}

/** What Node.js loaded of itself until now, such as `NativeModule fs`. Nobody can have a module that is not here. */
function loadList(): readonly unknown[] {
  const list: unknown = Reflect.get(process, 'moduleLoadList');
  // Without the list a module of Node.js would look like a value of a library, whose functions the check calls.
  if (!Array.isArray(list)) throw new TypeError('Node.js does not say which of its modules are loaded');
  return list;
}

function readParts(list: readonly unknown[]): NodeParts {
  const parts = new Map<unknown, string>([[globalThis, 'process']]);
  const loaded = list.map((each) => /^NativeModule (.+)$/.exec(String(each))?.[1]).filter((name) => name !== undefined);
  // `process` is there without a module, and `fs.promises` is a getter that loads `fs/promises`.
  for (const name of ['process', ...loaded.flatMap((each) => [each, `${each}/promises`])]) {
    // Some modules, such as `node:sqlite`, are found only with the prefix.
    const exports: unknown = process.getBuiltinModule(`node:${name}`);
    if (!isPart(exports)) continue;
    // A getter such as `process.stdin` opens something when it is read, so only the plain values are taken.
    const values = Object.values(Object.getOwnPropertyDescriptors(exports)).map((property: PropertyDescriptor): unknown => property.value);
    for (const each of [exports, ...values]) if (isPart(each) && !parts.has(each)) parts.set(each, name);
  }
  return parts;
}

/** What was known when Node.js had loaded so many modules. A library can load more at any time. */
let known: { readonly loaded: number; readonly parts: NodeParts } | undefined;

/** The module of Node.js that a value is, or that exports the value. Gives nothing for every other value. */
export function nodeModuleOf(value: unknown): string | undefined {
  if (!isPart(value)) return undefined;
  const list = loadList();
  if (known?.loaded !== list.length) {
    const parts = readParts(list);
    // The reading itself can load a module.
    known = { loaded: loadList().length, parts };
  }
  return known.parts.get(value);
}
