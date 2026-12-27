import { Decisions, Execution, executions, Unsupported } from '../../src/check/execution.ts';
import { DeadlineExceeded } from '../../src/host/deadline.ts';
import type { Deadline } from '../../src/host/deadline.ts';
import { Satisfiable } from '../../src/smt/smt.ts';
import type { BoolTerm, Smt } from '../../src/smt/smt.ts';
import { Returned, show, Threw } from './ending.ts';
import type { Ending } from './ending.ts';
import type { Kind } from './kinds.ts';
import { isExactly, Likeness } from './likeness.ts';
import type { Snippet } from './snippet.ts';
import type { Handler, SnippetLoader } from './snippet-loader.ts';

/** The checker gave up with a reason, so a route with this code becomes UNKNOWN. */
export class Refused {
  readonly reason: string;

  constructor(reason: string) {
    this.reason = reason;
  }

  describe(): string {
    return `REFUSED: ${this.reason}`;
  }
}

/** Every plain result is possible on some symbolic path. It says so for the inputs that were tried, not for all. */
export class Followed {
  describe(): string {
    return 'FOLLOWED';
  }
}

/** The checker refused nothing, and a plain result is possible on no symbolic path. */
export class Silent {
  readonly behaviour: string;

  constructor(behaviour: string) {
    this.behaviour = behaviour;
  }

  describe(): string {
    return `SILENT: ${this.behaviour}`;
  }
}

/** The rewritten code is not a module that JavaScript can load, though the plain code is. */
export class NotLoaded {
  readonly error: unknown;

  constructor(error: unknown) {
    this.error = error;
  }

  describe(): string {
    return `NOT LOADED: ${show(this.error)}`;
  }
}

export type Outcome = Refused | Followed | Silent | NotLoaded;

/** One symbolic path through a snippet: what must be true to take it, and how it ends. */
interface Path {
  readonly conditions: readonly BoolTerm[];
  readonly ending: Ending;
}

/**
 * Says what the checker does with a snippet.
 * The rewritten snippet runs on every symbolic path. Then the plain snippet runs on plain inputs.
 * For each plain result the solver answers whether one of the paths can give it for these inputs.
 */
export class Judge {
  readonly #smt: Smt;
  readonly #loader: SnippetLoader;
  readonly #deadline: Deadline;

  constructor(smt: Smt, loader: SnippetLoader, deadline: Deadline) {
    this.#smt = smt;
    this.#loader = loader;
    this.#deadline = deadline;
  }

  async judge(snippet: Snippet, kind: Kind): Promise<Outcome> {
    using world = snippet.world();
    await world.enter(0);
    const plain = await this.#loader.plain(snippet, kind);
    let rewritten: Handler;
    try {
      rewritten = await this.#loader.rewritten(snippet, kind);
    } catch (error) {
      // The checker can refuse code outside the handler too, while the module loads.
      return error instanceof Unsupported ? new Refused(error.message) : new NotLoaded(error);
    }
    const paths = await this.#paths(rewritten, kind);
    if (paths instanceof Refused) return paths;

    // Every pair comes twice: code that keeps something between requests can answer the second time in another way.
    for (const [index, [v, w]] of [...kind.pairs(), ...kind.pairs()].entries()) {
      const request = index + 1;
      await world.enter(request);
      const inputs = `request ${request}, v=${show(v)}, w=${show(w)}`;
      const given = [this.#input(kind, 'v', v), this.#input(kind, 'w', w)];
      const ending = await this.#run(plain, v, w);
      if (await this.#isPossible(ending, given, paths)) continue;
      const checked = new Set(paths.map((path) => path.ending.describe()));
      return new Silent(`${inputs}: JavaScript ${ending.describe()}; checker ${[...checked].slice(0, 3).join(' or ')}`);
    }
    return new Followed();
  }

  /** Runs the snippet once for each path, as the checker runs a route. */
  async #paths(handler: Handler, kind: Kind): Promise<readonly Path[] | Refused> {
    const paths: Path[] = [];
    for (let decisions: Decisions | undefined = new Decisions(); decisions; ) {
      const execution: Execution = new Execution(this.#smt, decisions, this.#smt.int('now'));
      try {
        const ending = await executions.run(execution, () => this.#run(handler, kind.symbolic(this.#smt, 'v'), kind.symbolic(this.#smt, 'w')));
        paths.push({ conditions: execution.path, ending });
      } catch (error) {
        if (!(error instanceof DeadlineExceeded)) throw error;
        execution.abandon('the handler did not finish in time');
      }
      if (paths.length === 256) execution.abandon('the handler has more than 256 paths');
      if (execution.reasonGivenUp !== undefined) return new Refused(execution.reasonGivenUp);
      decisions = execution.nextDecisions();
    }
    return paths;
  }

  /** @throws DeadlineExceeded when the handler does not end */
  async #run(handler: Handler, v: unknown, w: unknown): Promise<Ending> {
    try {
      return new Returned(await this.#deadline.race((async () => handler(v, w))()));
    } catch (error) {
      if (error instanceof DeadlineExceeded) throw error;
      return new Threw(error);
    }
  }

  #input(kind: Kind, name: string, plain: unknown): BoolTerm {
    const statement = isExactly(this.#smt, kind.symbolic(this.#smt, name), plain);
    if (statement === undefined) throw new TypeError(`${show(plain)} is not a value of the kind ${kind.name}`);
    return statement;
  }

  async #isPossible(ending: Ending, given: readonly BoolTerm[], paths: readonly Path[]): Promise<boolean> {
    for (const path of paths) {
      if (path.ending.constructor !== ending.constructor) continue;
      const likeness = new Likeness(this.#smt);
      if (!likeness.matches(path.ending.value, ending.value)) continue;
      if (path.conditions.length === 0 && likeness.statements.length === 0) return true;
      if ((await this.#smt.solve([...path.conditions, ...given, ...likeness.statements])) instanceof Satisfiable) return true;
    }
    return false;
  }
}
