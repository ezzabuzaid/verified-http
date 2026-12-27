import type { Random } from './random.ts';

/** What stands at the top of each handler: the state that its filters and its loops read. */
const TOP = 'let n = 0; let flag = true; const o = { k: 5 }; const ok = (r) => r.done < r.total; const put = async (r, v) => { await tasks.update(r.id, v); };';

/** What a handler does behind a condition. The first one breaks the invariant. */
const ACTIONS = [
  'await tasks.insert(wrong);',
  'await tasks.insert({ total: 1, done: 1 });',
  'n += 1;',
  'await tasks.delete(1);',
  'return;',
  'return 500;',
  'await tasks.update(1, { total: 0, done: 0 });',
  'await tasks.update(2, { done: 1 });',
];

const NUMBERS = ['0', '1', '5', '1_000'];

/** Makes handlers that keep the rows of `where()`, change the tables and the state of their filters, and read the rows after that. */
export class TableReads {
  readonly #random: Random;
  #names = 0;

  constructor(random: Random) {
    this.#random = random;
  }

  body(): string {
    return `${TOP} ${this.#random.repeat(2, 3, () => this.#statement(0))}`;
  }

  #name(): string {
    this.#names += 1;
    return `w${this.#names}`;
  }

  #condition(row: string): string {
    const random = this.#random;
    const part = (): string => this.#condition(row);
    return random.make([
      () => `${row}.done ${random.pick(['<', '<=', '>', '===', '!=='])} ${row}.total`,
      () => `${row}.done ${random.pick(['<', '>', '==='])} ${random.pick(NUMBERS)}`,
      () => `${row}.total ${random.pick(['<', '>', '==='])} ${random.pick(NUMBERS)}`,
      () => `(${part()} && ${part()})`,
      () => `(${part()} || ${part()})`,
      () => `!(${part()})`,
      () => `${row}.done < o.k`,
      () => `ok(${row})`,
      () => `flag && ${part()}`,
      () => `[0, 5].includes(${row}.done)`,
      () => `${row}.id === ${random.pick(['1', '2'])}`,
    ]);
  }

  #filter(): string {
    return `(r) => ${this.#condition('r')}`;
  }

  #fields(row: string): string {
    return this.#random.pick([
      '{ done: 0 }',
      '{ total: 1_000 }',
      `{ done: ${row}.total }`,
      `{ total: ${row}.done }`,
      '{ total: 5, done: 5 }',
      `{ total: ${row}.total, done: ${row}.done }`,
      `{ done: ${row}.done }`,
      `{ total: ${row}.total }`,
      `{ done: ${row}.done + 1 }`,
      `{ total: ${row}.total + 1 }`,
      'wrong',
      '{ done: o.k }',
      '{ done: 5_000 }',
      '{ total: o.k, done: 0 }',
    ]);
  }

  #update(row: string): string {
    const write = (): string => `await tasks.update(${row}.id, ${this.#fields(row)})`;
    return this.#random.make([
      () => `${write()};`,
      () => `try { ${write()}; } catch { ${write()}; }`,
      () => `if (!(${write()})) ${this.#random.pick(['n += 1;', '{ }', 'o.k = 1;'])}`,
      () => `await put(${row}, ${this.#fields(row)});`,
    ]);
  }

  /** The body of a loop over rows. */
  #turn(row: string): string {
    const random = this.#random;
    const update = (): string => this.#update(row);
    const condition = (): string => this.#condition(row);
    return random.make([
      update,
      update,
      () => `if (${condition()}) ${update()}`,
      () => `if (${condition()}) { ${update()} } else { ${this.#turn(row)} }`,
      () => `if (${condition()}) continue;`,
      () => `{ ${update()} } ${this.#turn(row)}`,
      () => `{ let m = 0; for (const k of [1, 2]) { if (k === 2 && ${condition()}) ${random.pick(['break', 'continue'])}; m += k; } if (m === ${random.pick(['1', '3'])}) { ${update()} } }`,
      () => `{ const own = { d: ${row}.done }; const lift = () => { own.d = ${row}.total; }; if (${condition()}) lift(); await tasks.update(${row}.id, { done: own.d }); }`,
      () => `if (await notes.some((x) => x.size > ${row}.done)) { ${update()} }`,
      () => `{ const v = await ${row}.done; if (v > 5) { ${update()} } }`,
      () => `{ const it = [1].values(); if ([...it].length + [...it].length === 1) { ${update()} } }`,
      () => 'n += 1;',
    ]);
  }

  #rows(): string {
    return `await tasks.where(${this.#random.has(0.5) ? this.#filter() : '() => true'})`;
  }

  /** The rows, perhaps behind `filter()` and `map()`. */
  #chain(rows: string): string {
    return this.#random.make([
      () => rows,
      () => rows,
      () => `(${rows}).filter(${this.#filter()})`,
      () => `(${rows}).map((r) => ({ ...{ id: r.id }, total: r.total, done: r.done }))`,
      () => `(${rows}).filter(${this.#filter()}).map((r) => ({ id: r.id, done: r.done, total: r.total }))`,
    ]);
  }

  #loop(rows: string): string {
    return `for (const t of ${this.#chain(rows)}) { ${this.#turn('t')} }`;
  }

  #question(rows: string): string {
    const random = this.#random;
    return `if (${random.pick(['', '!'])}${rows}.${random.pick(['some', 'every'])}(${this.#filter()})) { ${random.pick(ACTIONS)} }`;
  }

  #statement(depth: number): string {
    const random = this.#random;
    const action = (): string => random.pick(ACTIONS);
    const inner = (): string => (depth < 2 ? this.#statement(depth + 1) : '');
    const loop = (): string => this.#loop(this.#rows());
    return random.make([
      loop,
      loop,
      () => {
        const name = this.#name();
        return `const ${name} = ${this.#rows()}; ${inner()} ${this.#loop(name)}`;
      },
      () => {
        const name = this.#name();
        return `const ${name} = ${this.#rows()}; ${inner()} ${this.#question(name)}`;
      },
      () => {
        const name = this.#name();
        return `const ${name} = (${this.#rows()}).filter(${this.#filter()}); o.k = ${random.pick(NUMBERS)}; flag = !flag; ${this.#question(name)}`;
      },
      () => `o.k = ${random.pick(NUMBERS)};`,
      () => `flag = ${random.pick(['true', 'false'])};`,
      () => `if (${random.pick(['', '!'])}(await tasks.some(${this.#filter()}))) { ${action()} }`,
      () => `{ const g = await tasks.get(${random.pick(['1', '2'])}); if (g && ${this.#condition('g')}) { ${this.#update('g')} } }`,
      () => `if (n ${random.pick(['===', '>'])} ${random.pick(['0', '1'])}) { ${action()} }`,
      action,
      () => `try { ${inner()} } catch { ${action()} }`,
      () => `for (const k of [0, 5]) { o.k = k; ${inner()} }`,
      () => `{ const [a, b] = await Promise.all([tasks.get(1), notes.get(1)]); if (a && b && b.size < a.done) { ${this.#update('a')} } }`,
    ]);
  }
}
