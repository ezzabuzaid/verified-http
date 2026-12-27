import { Decisions, Execution, executions } from '../../src/check/execution.ts';
import type { Obligation } from '../../src/check/execution.ts';
import { Refusal } from '../../src/check/refusal.ts';
import type { Deadline } from '../../src/host/deadline.ts';
import { Satisfiable, Undecided } from '../../src/smt/smt.ts';
import type { BoolTerm, Smt } from '../../src/smt/smt.ts';
import { asSymbolic } from '../../src/symbolic/symbolic.ts';
import { show, Threw } from './ending.ts';
import type { Ending } from './ending.ts';
import type { Kind } from './kinds.ts';
import { isExactly, Likeness } from './likeness.ts';
import { runAsRoute } from './route.ts';
import type { Snippet } from './snippet.ts';
import type { Handler, SnippetLoader } from './snippet-loader.ts';

/** The checker gave up with a reason, so a route with this code becomes UNKNOWN. */
export class Refused {
  readonly name = 'REFUSED';
  readonly reason: string;

  constructor(reason: string) {
    this.reason = reason;
  }

  describe(): string {
    return `${this.name}: ${this.reason}`;
  }
}

/** Every plain result is possible on some symbolic path. It says so for the inputs that were tried, not for all. */
export class Followed {
  readonly name = 'FOLLOWED';

  describe(): string {
    return this.name;
  }
}

/** The checker refused nothing, and a plain result is possible on no symbolic path. */
export class Silent {
  readonly name = 'SILENT';
  readonly behaviour: string;

  constructor(behaviour: string) {
    this.behaviour = behaviour;
  }

  describe(): string {
    return `${this.name}: ${this.behaviour}`;
  }
}

/** The solver stopped without an answer to a question of the judge, so nothing is known about the snippet. */
export class NotDecided {
  readonly name = 'NOT DECIDED';
  readonly question: string;

  constructor(question: string) {
    this.question = question;
  }

  describe(): string {
    return `${this.name}: ${this.question}`;
  }
}

/** The rewritten code is not a module that JavaScript can load, though the plain code is. */
export class NotLoaded {
  readonly name = 'NOT LOADED';
  readonly error: unknown;

  constructor(error: unknown) {
    this.error = error;
  }

  describe(): string {
    return `${this.name}: ${show(this.error)}`;
  }
}

export type Outcome = Refused | Followed | Silent | NotDecided | NotLoaded;
export type OutcomeName = Outcome['name'];

/** One symbolic path through a snippet: what must be true to take it, what the checker must show about it, and how it ends. */
interface Path {
  readonly conditions: readonly BoolTerm[];
  readonly obligations: readonly Obligation[];
  readonly ending: Ending;
}

/**
 * Says what the checker does with a snippet.
 * The rewritten snippet runs on every symbolic path. Then the plain snippet runs on plain inputs.
 * For each plain result the solver answers whether one of the paths can give it for these inputs.
 * A path with an obligation that does not hold for these inputs is refused for them, as the prover makes such a route UNKNOWN.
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
      return error instanceof Refusal ? new Refused(error.message) : new NotLoaded(error);
    }
    const paths = await this.#paths(rewritten, kind);
    if (paths instanceof Refused) return paths;

    let refused: Refused | undefined;
    // Every pair comes twice: code that keeps something between requests can answer the second time in another way.
    for (const [index, [v, w]] of [...kind.pairs(), ...kind.pairs()].entries()) {
      const request = index + 1;
      await world.enter(request);
      const inputs = `request ${request}, v=${show(v)}, w=${show(w)}`;
      const given = [this.#input(kind, 'v', v), this.#input(kind, 'w', w)];
      const ending = await this.#deadline.race(runAsRoute(plain, v, w));
      const outcome = await this.#compare(ending, given, paths, inputs);
      if (outcome instanceof Silent || outcome instanceof NotDecided) return outcome;
      // The other inputs can keep the obligation, and a route can allow only those. So the judge looks at them too.
      if (outcome instanceof Refused) refused ??= outcome;
    }
    return refused ?? new Followed();
  }

  /** Runs the snippet once for each path, as the checker runs a route. */
  async #paths(handler: Handler, kind: Kind): Promise<readonly Path[] | Refused> {
    const paths: Path[] = [];
    for (let decisions: Decisions | undefined = new Decisions(); decisions; ) {
      const execution: Execution = new Execution(this.#smt, decisions, this.#smt.int('now'));
      // The clock is only a guard against a hang. When it ends a path, the judge fails, because that says nothing about the snippet.
      const ending = await executions.run(execution, () => this.#deadline.race(runAsRoute(handler, kind.symbolic(this.#smt, 'v'), kind.symbolic(this.#smt, 'w'))));
      // An error that nobody meant makes a route UNKNOWN, so it refuses the snippet here too.
      if (ending instanceof Threw) execution.failed(ending.value);
      paths.push({ conditions: execution.path, obligations: execution.obligations, ending });
      if (paths.length === 256) execution.abandon('the handler has more than 256 paths');
      if (execution.reasonGivenUp !== undefined) return new Refused(execution.reasonGivenUp);
      decisions = execution.nextDecisions();
    }
    return paths;
  }

  #input(kind: Kind, name: string, plain: unknown): BoolTerm {
    const symbolic = asSymbolic(kind.symbolic(this.#smt, name));
    const statement = symbolic && isExactly(this.#smt, symbolic, plain);
    if (statement === undefined) throw new TypeError(`${show(plain)} is not a value of the kind ${kind.name}`);
    return statement;
  }

  /** Says what the paths make of one plain result. */
  async #compare(ending: Ending, given: readonly BoolTerm[], paths: readonly Path[], inputs: string): Promise<Outcome> {
    let refused: Refused | undefined;
    const limits = new Set<string>();
    for (const path of paths) {
      const unmet = await this.#unmetObligation(path, given);
      if (unmet instanceof Undecided) limits.add(unmet.describe());
      else if (unmet) {
        refused ??= new Refused(`${inputs}: the checker cannot show that ${unmet.description}`);
        continue;
      }
      const possible = await this.#isPossible(path, ending, given);
      if (possible instanceof Undecided) limits.add(possible.describe());
      else if (possible) return new Followed();
    }
    if (refused) return refused;
    if (limits.size > 0) return new NotDecided(`${inputs}: ${[...limits].join('; ')}`);
    const checked = new Set(paths.map((path) => path.ending.describe()));
    return new Silent(`${inputs}: JavaScript ${ending.describe()}; checker ${[...checked].slice(0, 3).join(' or ')}`);
  }

  /** The first obligation of a path that does not hold for the inputs. */
  async #unmetObligation(path: Path, given: readonly BoolTerm[]): Promise<Obligation | Undecided | undefined> {
    for (const obligation of path.obligations) {
      const fails = await this.#canHold([...obligation.path, ...given, this.#smt.not(obligation.holds)]);
      if (fails instanceof Undecided) return fails;
      if (fails) return obligation;
    }
    return undefined;
  }

  async #isPossible(path: Path, ending: Ending, given: readonly BoolTerm[]): Promise<boolean | Undecided> {
    if (path.ending.constructor !== ending.constructor) return false;
    const likeness = new Likeness(this.#smt);
    if (!likeness.matches(path.ending.value, ending.value)) return false;
    if (path.conditions.length === 0 && likeness.statements.length === 0) return true;
    return this.#canHold([...path.conditions, ...given, ...likeness.statements]);
  }

  /** Whether all the statements can be true at once. */
  async #canHold(statements: readonly BoolTerm[]): Promise<boolean | Undecided> {
    const answer = await this.#smt.solve(statements, 20_000_000);
    return answer instanceof Undecided ? answer : answer instanceof Satisfiable;
  }
}
