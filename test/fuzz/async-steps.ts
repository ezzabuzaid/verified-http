import type { Random } from './random.ts';

const READS = ['n', 'list.length', 'list[0]', 'obj.a', 'x', '(box.own ?? [9]).length', '(box.o ?? obj).a', 'see()', "c.get('k')", 'c.var.k'];

/** The ways to write to the state that all functions of a program share. */
const WRITES = [
  'n += 1', 'n = n * 2', 'list.push(n)', 'list.unshift(x)', 'list.pop()', 'obj.a += 1', 'delete obj.b', 'bump()', 'list.sort((a, b) => b - a)', 'list[0] = 8', 'list.length = 0', 'Object.assign(obj, { a: 5 })',
  '[obj.a, n] = [n, obj.a]', '({ a: n } = obj)', 'n ||= 3', 'obj.a &&= 4', '{ const [q = 0] = steps; n2(q); }', 'out(Array.from(steps).length)', 'for (n of [6, 7]);', 'for (obj.a of [3]);',
  "c.set('k', n)", "c.set('k', c.get('k') + 1)", "c.set('k', c.var.k * 2)",
];

/** Lists and objects that a function makes, shares or reads on both sides of an `await`. */
const OWN_WORK = [
  'const w = []; box.own = w; await wait(1); w.push(1);',
  'const w = { a: 3 }; box.o = w; await wait(1); w.a = 7;',
  'const w = [1]; const v = w; await wait(1); v.push(2); own += w.length;',
  'const w = []; box.own = w; w.push(2);',
  'const [q = 0] = steps; own += q;',
  'own += Array.from(steps).length;',
  'await wait(1); const [q = 0] = steps; own += q;',
  'await wait(1); own += [...steps].length;',
  // The normal form of a middleware
  "await wait(1); c.set('k', x + 3); own += c.get('k');",
  "const v = c.var; await wait(1); c.set('k', 5); own += v.k;",
];

const DELAYS = ['', '', 'await 0;', 'await wait(1);', 'await wait(2);', 'await wait(4);'];

/** What stands at the top of each program. */
const TOP = `let n = 1; const x = 1; const list = [4, 5]; const obj = { a: 1, b: 2 }; const box = {}; const steps = [6, 7, 8, 9].values(); const n2 = (q) => { n += q; }; const out = (q) => { obj.a += q; }; const see = () => n + obj.a; const boom = () => { throw 'boom'; }; const bump = () => { n += 1; return n; }; const sum = (xs) => xs.reduce((a, b) => a * 3 + b, 0);
const wait = async (k) => { for (let i = 0; i < k; i++) await 0; return 0; }; c.set('k', 2);`;

/** Makes async programs out of steps: several functions run beside each other, wait for different times, and read and write the same state. */
export class AsyncSteps {
  readonly #random: Random;
  /** How often a step writes to shared state. Most programs that write are refused, so half of the programs seldom do it. */
  readonly #writes: number;
  #errors = 0;

  constructor(random: Random) {
    this.#random = random;
    this.#writes = random.pick([0.04, 0.18]);
  }

  program(): string {
    const random = this.#random;
    // `f` and `g` may not call each other without an end, so they are made of flat steps.
    const flat = (): string => `async (x) => { let own = 0; ${random.repeat(1, 4, () => this.#step(0))} return own * 10 + ${this.#read()}; }`;
    return `${TOP}
const f = ${flat()};
const g = ${flat()};
let r = 0, own = 0;
try { r = ${this.#group(2)}; } catch (e) { r = [e]; }
${random.has(0.4) ? `try { own = ${this.#group(1)}; } catch (e) { own = [e]; }` : ''}
${random.has(0.3) ? `${this.#write()};` : ''}
return [r, own, n, [...list], obj, box.own ? [...box.own] : 0, box.o ? box.o.a : 0, [...steps].length, c.get('k')];`;
  }

  #read(): string {
    return this.#random.pick(READS);
  }

  #write(): string {
    return this.#random.pick(WRITES);
  }

  #step(depth: number): string {
    const random = this.#random;
    const kind = random.next();
    if (kind < 0.3) return `own += ${this.#read()};`;
    if (kind < 0.3 + this.#writes) return `${this.#write()};`;
    if (kind < 0.66) return random.pick(DELAYS);
    if (kind < 0.74) return `{ ${random.pick(OWN_WORK)} }`;
    if (kind < 0.8) {
      this.#errors += 1;
      return `if (${this.#read()} > ${random.pick(['1', '3', 'x'])}) throw 'e${this.#errors}';`;
    }
    if (kind < 0.88 && depth > 0) return this.#tryStep(depth - 1);
    if (kind < 0.97 && depth > 0) return `own += ${this.#group(depth - 1)};`;
    return `for (const y of [1, 2]) { own += y; ${depth > 0 ? this.#step(depth - 1) : ''} }`;
  }

  #tryStep(depth: number): string {
    const step = (): string => this.#step(depth);
    const end = this.#random.make([
      () => `catch (e) { own += 100; ${step()} }`,
      () => `finally { ${step()} }`,
      () => `finally { ${this.#write()}; }`,
      () => `catch { own += 7; } finally { ${step()} }`,
    ]);
    return `try { ${step()} ${this.#random.has(0.35) ? `return ${this.#call(depth)};` : step()} } ${end}`;
  }

  #function(depth: number): string {
    const steps = this.#random.repeat(1, 3, () => this.#step(depth));
    const end = depth > 0 && this.#random.has(0.2) ? this.#call(depth - 1) : `own * 10 + ${this.#read()}`;
    return `async (x) => { let own = 0; ${steps} return ${end}; }`;
  }

  #call(depth: number): string {
    const random = this.#random;
    if (random.has(0.4)) return `(${this.#function(depth)})(${random.pick(['1', '2', 'x'])})`;
    const argument = random.make([() => 'x', () => '1', () => '2', () => this.#read(), () => `(${random.pick(['n = 5', 'n += 1', 'obj.a = 6', "c.set('k', 6), 6", 'x'])})`]);
    return `${random.pick(['f', 'g'])}(${argument})`;
  }

  /** One element of the list of `Promise.all`. */
  #element(depth: number): string {
    const kind = this.#random.next();
    if (kind < 0.75) return this.#call(depth);
    if (kind < 0.85) return this.#read();
    if (kind < 0.9) return `(${this.#random.pick(['n = 7', 'n += 1', 'bump()', 'list.push(1)', 'boom()', 'await wait(1)', "c.set('k', 7), 7"])})`;
    return kind < 0.95 ? '...(box.own ?? [])' : `...[1, 2].map(${this.#function(Math.max(0, depth - 1))})`;
  }

  #group(depth: number): string {
    const random = this.#random;
    const kind = random.next();
    if (kind < 0.2) return `await ${this.#call(depth)}`;
    if (kind < 0.45) return `sum(await Promise.all([${random.pick(['1', '1, 2', '1, 2, 3'])}].map(${this.#function(depth)})))`;
    if (kind < 0.5) return `(${random.pick(['[1, 2]', '[1]'])}.forEach(${this.#function(0)}), ${this.#read()})`;
    return `sum(await Promise.all([${random.repeat(1, 3, () => this.#element(depth), ', ')}]))`;
  }
}
