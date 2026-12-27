/** A function with its name behind the object that has it. */
class Named {
  readonly value: unknown;
  readonly name: string;
  /** What the words of the user must have, so that nobody has to be told the name: `push` for a method, `Date.now` for a function of a namespace. */
  readonly shown: string;

  constructor(value: unknown, name: string, shown: string) {
    this.value = value;
    this.name = name;
    this.shown = shown;
  }
}

/** The members of an object that are values. A getter does not run. */
function valuesOf(object: object): [string, unknown][] {
  return Object.entries(Object.getOwnPropertyDescriptors(object)).map(([key, member]) => [key, member.value]);
}

function isObject(value: unknown): value is object {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

/** Each global of JavaScript, its functions, and the methods of its instances. */
function* builtIns(): Generator<Named> {
  for (const [global, value] of valuesOf(globalThis)) {
    if (!isObject(value) || value === globalThis) continue;
    yield new Named(value, global, global);
    for (const [key, member] of valuesOf(value)) yield new Named(member, `${global}.${key}`, `${global}.${key}`);
    const prototype = typeof value === 'function' && value.prototype;
    if (!isObject(prototype)) continue;
    for (const [key, member] of valuesOf(prototype)) {
      if (key !== 'constructor') yield new Named(member, `${global}.prototype.${key}`, key);
    }
  }
}

/**
 * The name of a built-in function that an app calls by another name, as in `const D = Date; D.now()`.
 * Gives nothing when the words of the call have the name already. It is asked only for the reason of a refusal, so it searches each time.
 */
export function hiddenNameOf(called: unknown, words: string): string | undefined {
  if (typeof called !== 'function') return undefined;
  const found = builtIns().find(({ value }) => value === called);
  return found && !words.includes(found.shown) ? found.name : undefined;
}
