import type { Random } from './random.ts';

/** Where a piece of code stands: whether it may use `await`, and which variables it sees. */
interface Place {
  readonly isAsync: boolean;
  readonly locals: string[];
}

/** A block inside a place. It sees the variables around it, and its own ones end with it. */
function inside(place: Place, ...locals: readonly string[]): Place {
  return { ...place, locals: [...locals, ...place.locals] };
}

/** What stands at the top of each program: the state that all its functions share. */
const TOP =
  'let n = 1; let m = 2; const list = [4, 5]; const obj = { a: 1 }; const box = {}; const steps = [6, 7, 8].values(); const get = async (x) => x; const slow = async (x) => { await 0; await 0; await 0; return x; }; const n2 = (x) => x; const bump = () => { n += 1; return n; }; const put = (x) => { c.set("k", x); return x; }; put(2);';

/** Makes async programs out of deep expressions: an `await` stands at any place of a sum, a call, a list or a condition. */
export class AsyncExpressions {
  readonly #random: Random;
  /** How often an expression writes to shared state. Most programs that write are refused, so some programs hardly do it. */
  readonly #writes: number;
  readonly #functions = [{ name: 'get', isAsync: true }, { name: 'slow', isAsync: true }];
  #names = 0;

  constructor(random: Random) {
    this.#random = random;
    this.#writes = random.pick([0, 0.02, 0.1]);
  }

  program(): string {
    const random = this.#random;
    const functions = Array.from({ length: random.whole(1, 4) }, (_each, index) => {
      const isAsync = random.has(0.8);
      const code = `const h${index} = ${isAsync ? 'async ' : ''}(x) => { ${this.#body(2, { isAsync, locals: ['x'] })} };`;
      // A function calls only those above it, so no program calls itself without an end.
      this.#functions.push({ name: `h${index}`, isAsync });
      return code;
    });
    const place: Place = { isAsync: true, locals: [] };
    const first = `r = ${this.#awaited(3, place)};`;
    const second = random.has(0.5) ? `r = [r, ${this.#expression(3, place)}];` : '';
    const last = random.has(0.3) ? this.#statement(2, place) : '';
    return `${TOP}\n${functions.join('\n')}\nlet r;\ntry { ${first} ${second} } catch (error) { r = [error]; }\n${last}\nreturn [r, n, m, [...list], obj, box.own ? [...box.own] : 0, c.get('k')];`;
  }

  #name(): string {
    this.#names += 1;
    return `t${this.#names}`;
  }

  #expression(depth: number, place: Place): string {
    const random = this.#random;
    if (depth <= 0) return random.pick(['0', '1', '2', 'n', 'm', 'list.length', 'obj.a', '(list[0] ?? 7)', '(box.own ?? [1, 2]).length', "c.get('k')", 'c.var.k', ...place.locals, ...place.locals]);
    const part = (): string => this.#expression(depth - 1, place);
    if (random.has(this.#writes)) {
      return random.make([
        () => `(n = ${part()})`,
        () => `(n += ${part()})`,
        () => 'n++',
        () => `list.push(${part()})`,
        () => `(obj.a = ${part()})`,
        () => '(list.pop() ?? 3)',
        () => '(list.reverse()[0] ?? 4)',
        () => 'bump()',
        () => `put(${part()})`,
        () => `put(${part()})`,
        () => 'Array.from(steps).length',
        () => '[...steps].length',
      ]);
    }
    if (place.isAsync && random.has(0.4)) return this.#awaited(depth, place);
    const sum = (): string => `(${part()} ${random.pick(['+', '-', '*'])} ${part()})`;
    return random.make([
      sum,
      sum,
      () => `(${part()} > ${part()} ? ${part()} : ${part()})`,
      () => `${this.#functionName(false) ?? ''}(${part()})`,
      () => `[${part()}, ${part()}].length`,
      () => `[1, 2].map((y) => ${this.#expression(depth - 1, { ...inside(place, 'y'), isAsync: false })}).length`,
      () => `(${part()}, ${part()})`,
      part,
    ]);
  }

  #functionName(isAsync: boolean): string | undefined {
    const names = this.#functions.filter((each) => each.isAsync === isAsync).map((each) => each.name);
    return names.length > 0 ? this.#random.pick(names) : undefined;
  }

  /** Something behind an `await`. */
  #awaited(depth: number, place: Place): string {
    const random = this.#random;
    const inTurn = inside(place, 'x');
    const kind = random.next();
    if (kind < 0.5) return `(await ${this.#promise(depth - 1, place)})`;
    if (kind < 0.6) return `(await ${this.#expression(depth - 1, place)})`;
    if (kind < 0.65) return `(await Promise.all(${random.pick(['[1, 2]', '[3]', 'list'])}.map(async (x) => { ${this.#body(depth - 1, inTurn)} }))).length`;
    if (kind < 0.7) return `(await Promise.all((${this.#expression(depth - 1, place)}, [1, 2].map(async (x) => ${this.#expression(depth - 1, inTurn)}))))[0]`;
    const element = (): string => {
      const which = random.next();
      if (which < 0.65) return this.#promise(depth - 1, place);
      if (which < 0.75) return `...[1, 2].map(async (x) => ${this.#expression(depth - 1, inTurn)})`;
      return which < 0.8 ? '...(box.own ?? [])' : this.#expression(depth - 1, place);
    };
    return `(await Promise.all([${random.repeat(1, 3, element, ', ')}])).reduce((a, b) => a * 3 + b, 0)`;
  }

  /** Something that gives a promise. */
  #promise(depth: number, place: Place): string {
    const kind = this.#random.next();
    const argument = (): string => this.#expression(depth - 1, place);
    if (kind < 0.75) return `${this.#functionName(true) ?? ''}(${argument()})`;
    if (kind < 0.82) return `(${argument()} > 1 ? ${this.#promise(depth - 1, place)} : ${this.#promise(depth - 1, place)})`;
    if (kind < 0.86) return `(${argument()}, ${this.#promise(depth - 1, place)})`;
    return `(async (z) => { ${this.#body(Math.min(depth - 1, 1), { ...inside(place, 'z'), isAsync: true })} })(${argument()})`;
  }

  #statement(depth: number, place: Place): string {
    const random = this.#random;
    const kind = random.next();
    const name = this.#name();
    const part = (): string => this.#expression(depth - 1, place);
    const block = (...locals: readonly string[]): string => this.#statement(depth - 1, inside(place, ...locals));
    if (kind < 0.3) {
      const code = `let ${name} = ${this.#expression(depth, place)};`;
      place.locals.push(name);
      return code;
    }
    const variables = place.locals.filter((local) => local.startsWith('t'));
    if (kind < 0.38 && variables.length > 0) return `${random.pick(variables)} += ${this.#expression(depth, place)};`;
    if (kind < 0.46) {
      const share = random.has(this.#writes * 3) ? `box.own = ${name};` : '';
      return `const ${name} = [${part()}]; ${share} ${name}.push(${part()}); ${place.isAsync && random.has(0.4) ? 'await get(0);' : ''} ${name}.push(5);`;
    }
    if (kind < 0.54) return `if (${part()} > ${part()}) { ${block()} }`;
    // A body that adds to the list it goes through would never end.
    if (kind < 0.62) return `for (const e of ${random.pick(['[1, 2]', 'list', '[3]'])}) { if (list.length > 20) break; ${block('e')} ${random.has(0.1) ? 'break;' : ''} }`;
    if (kind < 0.7) {
      const work = `${block()} ${place.isAsync && random.has(0.3) ? `return ${this.#promise(depth - 1, place)};` : ''}`;
      const end = random.has(0.7) ? `catch (error) { ${random.has(0.4) ? 'return error;' : block()} }` : `finally { ${block()} }`;
      return `try { ${work} } ${end}`;
    }
    if (kind < 0.78) return `if (${part()} > 2) throw '${name}';`;
    if (kind < 0.8) return random.make([() => '[1, 2].forEach(async (x) => { await get(x); });', () => 'get(1);', () => `const ${name} = () => ${this.#expression(depth - 1, { ...place, isAsync: false })}; ${name}();`]);
    if (kind < 0.88) return `const ${name} = () => ${this.#expression(depth - 1, { ...place, isAsync: false })}; ${place.isAsync ? 'await get(0);' : ''} n2(${name}());`;
    return `${this.#expression(depth, place)};`;
  }

  #body(depth: number, place: Place): string {
    const random = this.#random;
    const own = inside(place);
    const statements = depth > 0 ? random.repeat(1, 3, () => this.#statement(depth - 1, own)) : '';
    if (place.isAsync && random.has(0.08)) return `${statements} throw 'x${this.#name()}';`;
    if (place.isAsync && random.has(0.3)) return `${statements} return ${this.#promise(depth, own)};`;
    return `${statements} return ${this.#expression(depth, own)};`;
  }
}
