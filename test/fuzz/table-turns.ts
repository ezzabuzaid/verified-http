import type { Random } from './random.ts';

/** What stands at the top of each handler. A filter may call each of the functions, and only the first one just computes. */
const TOP =
  'let count = 0, limit = 2; const seen = []; const once = [1].values(); const isOpen = (r) => r.done < r.total; const note = (r) => { count += 1; return true; }; const fails = (r) => { if (count === 0) throw new Error("no"); return true; };';

/** Makes handlers whose loops over rows and filters write to what is older than one turn, end early, or catch what the store refuses. */
export class TableTurns {
  readonly #random: Random;

  constructor(random: Random) {
    this.#random = random;
  }

  body(): string {
    return `${TOP} ${this.#random.repeat(1, 2, () => this.#statement())}`;
  }

  #condition(row: string, depth = 0): string {
    const random = this.#random;
    if (depth < 2 && random.has(0.35)) {
      const other = (): string => this.#condition(row, depth + 1);
      const isOpen = (): string => `isOpen(${row})`;
      const right = random.make([other, other, other, isOpen, isOpen, () => (random.has(0.2) ? `note(${row})` : isOpen()), () => (random.has(0.2) ? `fails(${row})` : 'true')]);
      return `(${other()} ${random.pick(['&&', '||'])} ${right})`;
    }
    return random.make([
      () => `${row}.done > ${random.pick(['0', '1', '3'])}`,
      () => `${row}.done < ${row}.total`,
      () => `${row}.total === ${random.pick(['0', '1', '2'])}`,
      () => `${row}.id === 1`,
      () => `${row}.done <= limit`,
      () => 'true',
      () => `!(${row}.done > 1)`,
    ]);
  }

  #filter(): string {
    const random = this.#random;
    if (random.has(0.8)) return `(r) => ${this.#condition('r')}`;
    const step = random.make([() => 'ok = ok && r.total > 0;', () => 'let n = 0; n += 1;', () => (random.has(0.2) ? 'count += 1;' : '')]);
    return `(r) => { let ok = ${this.#condition('r')}; ${step} return ok; }`;
  }

  #update(row: string): string {
    const random = this.#random;
    const value = (): string => random.pick(['0', '1', '2', '5', `${row}.done`, `${row}.total`, `${row}.total`, `${row}.done + 1`, `${row}.total - 1`, '5_000']);
    const fields = random.make([() => `done: ${value()}`, () => `total: ${value()}`, () => `total: ${value()}, done: ${value()}`]);
    return `await tasks.update(${random.has(0.95) ? `${row}.id` : '1'}, { ${fields} });`;
  }

  /** The body of a loop whose row is `t`. */
  #turn(depth: number): string {
    return this.#random.repeat(1, 2, () => this.#step(depth));
  }

  #step(depth: number): string {
    const random = this.#random;
    const kind = random.next();
    const block = (): string => this.#turn(depth + 1);
    if (kind < 0.4 || depth > 2) return this.#update('t');
    if (kind < 0.6) return `if (${this.#condition('t')}) { ${block()} }${random.has(0.4) ? ` else { ${block()} }` : ''}`;
    if (kind < 0.75) return `try { ${block()} } catch (e) { ${random.make([block, () => 'throw e;', () => '', () => 'break;', () => 'continue;'])} }`;
    if (kind < 0.8) return '{ let n = 0; [1, 2].forEach((x) => { n += x; }); await tasks.update(t.id, { done: n }); }';
    return random.pick([
      'continue;',
      'break;',
      "throw new Error('x');",
      'count += 1;',
      'seen.push(1);',
      'limit = 1;',
      'if (!(await tasks.update(t.id, { done: 0 }))) count = 1;',
      'const [f] = once; if (f === undefined) await tasks.update(t.id, { total: 0, done: 1 });',
    ]);
  }

  #statement(): string {
    const random = this.#random;
    const kind = random.next();
    const filter = (): string => this.#filter();
    const inner = (): string => this.#statement();
    if (kind < 0.45) {
      const link = random.make([
        () => '',
        () => '',
        () => `.filter(${filter()})`,
        () => '.map((r) => r)',
        () => `.filter(${filter()}).map((r) => ({ id: r.id, total: r.done, done: r.done }))`,
      ]);
      return `for (${random.pick(['const', 'const', 'const', 'let'])} t of (await tasks.where(${filter()}))${link}) { ${this.#turn(0)} }`;
    }
    if (kind < 0.6) return `if (${random.pick(['', '!'])}(await tasks.where(${filter()})).${random.pick(['some', 'every'])}(${filter()})) { ${inner()} }`;
    if (kind < 0.68) return `if (await tasks.some(${filter()})) { ${inner()} }`;
    if (kind < 0.76) return `{ const kept = await tasks.where(${filter()}); ${inner()} for (const t of kept) { ${this.#turn(1)} } ${random.has(0.2) ? `for (const t of kept) { ${this.#turn(1)} }` : ''} }`;
    if (kind < 0.82) return `await tasks.insert({ total: ${random.pick(['0', '1', '2'])}, done: ${random.pick(['0', '0', '1'])} });`;
    if (kind < 0.87) return 'await tasks.delete(1);';
    if (kind < 0.93) return `try { ${inner()} } catch { ${random.has(0.5) ? inner() : ''} }`;
    return random.pick([
      'if (count > 0) await tasks.insert({ total: 0, done: 1 });',
      'if (seen.length > 1) await tasks.insert({ total: 0, done: 1 });',
      'await Promise.all([tasks.get(1), tasks.update(2, { done: 0 })]);',
      '{ const [a, b] = await Promise.all([tasks.get(1), tasks.get(2)]); if (a && b) await tasks.update(1, { total: 5, done: b.done }); }',
    ]);
  }
}
