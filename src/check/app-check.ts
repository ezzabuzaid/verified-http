import { setImmediate as nextTurn } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { METHODS } from 'hono/router';
import type { RequestTarget } from '../host/transactional-host.ts';
import { AdmissionCheck } from '../replay/admission-check.ts';
import { AgreementCheck } from '../replay/agreement-check.ts';
import { Action, StateExplorer } from '../replay/state-explorer.ts';
import type { Exploration } from '../replay/state-explorer.ts';
import type { DatabaseSchema } from '../schema/database-schema.ts';
import { ClockEnded, startSmt } from '../smt/smt.ts';
import { MemoryDatabase } from '../store/memory-database.ts';
import { SqliteDatabase } from '../store/sqlite-database.ts';
import { AppLoader } from './app-loader.ts';
import { InterruptedCheck } from './check-result.ts';
import type { CheckResult, Finding, RouteResult } from './check-result.ts';
import { executions } from './execution.ts';
import { honoApps } from './hono-apps.ts';
import { replayClock } from './manual-clock.ts';
import type { AppModule } from './owner.ts';
import { Rewriter } from './rewriter.ts';
import { RouteProver } from './route-prover.ts';
import type { AnyInvariant, RouteReport } from './route-prover.ts';
import { AppFailed, StrayRejections } from './stray-rejections.ts';
import { SymbolicRunner } from './symbolic-runner.ts';
import type { Route } from './symbolic-runner.ts';
import { Unknown, Violated } from './verdict.ts';

/** What the file of an app exports. */
interface AppExports {
  readonly app: RequestTarget & { readonly routes: readonly Route[] };
  readonly schema: DatabaseSchema;
  readonly invariants: Readonly<Record<string, AnyInvariant>>;
}

/**
 * The routes that answer one method, each of them once. Hono lists a route again for each of its handlers.
 * A route of `app.all` becomes one route for each method that Hono or the app names. A handler cannot treat a method without a name in its own way: it would have to read the method, and that is refused.
 */
function distinctRoutes(entries: readonly Route[]): Route[] {
  const routes = entries.filter((entry) => !honoApps.isMiddleware(entry));
  const named = new Set([...METHODS.map((method) => method.toUpperCase()), ...routes.map((route) => route.method)]);
  named.delete('ALL');
  const byLabel = new Map<string, Route>();
  for (const { method, path } of routes) {
    const answered = method === 'ALL' ? named : [method];
    for (const each of answered) byLabel.set(`${each} ${path}`, { method: each, path });
  }
  return [...byLabel.values()];
}

/**
 * Every body to try for each route.
 * Each field takes its own samples, and each value of a counterexample that its schema allows:
 * the solver found those values for a reason, so they are the ones most likely to lead to a real bug.
 */
function actionsOf(reports: readonly RouteReport[]): Action[] {
  const verdicts = reports.flatMap((report) => [...report.verdicts.values()]);
  const found = verdicts.filter((verdict) => verdict instanceof Violated).flatMap((violated) => violated.counterexample.values);
  return reports.flatMap((report) => {
    const fields = report.shape?.fields ?? [];
    const combine = (index: number): Record<string, unknown>[] => {
      const field = fields[index];
      if (!field) return [{}];
      const values = [...new Set([...field.samples(), ...found.filter((value) => field.allows(value))])];
      return values.flatMap((value) => combine(index + 1).map((rest) => ({ [field.name]: value, ...rest })));
    };
    return combine(0).map((body) => new Action(report.route, body));
  });
}

function everyNth<Item>(items: readonly Item[], wanted: number): Item[] {
  const step = Math.max(1, Math.floor(items.length / wanted));
  return items.filter((_item, index) => index % step === 0).slice(0, wanted);
}

/** Each route and invariant that the prover called PROVED and the replay broke. */
function provedButBroken(reports: readonly RouteReport[], exploration: Exploration): string[] {
  return reports.flatMap(({ route, verdicts }) => {
    const broken = [...verdicts].filter(([invariant, verdict]) => verdict.label === 'PROVED' && exploration.witness(route, invariant));
    return broken.map(([invariant]) => `${route.path} / ${invariant}`);
  });
}

function millisecondsSince(started: number): number {
  return Math.round(performance.now() - started);
}

/**
 * Checks the file of one app: it proves each route, replays real requests, and compares the two.
 * The solver keeps threads that never end, so a process that ran a check must be ended with `process.exit`.
 */
export class AppCheck {
  readonly #file: string;
  readonly #depth: number;

  /**
   * @param file the path of the file of the app
   * @param depth the largest number of requests in a row that the replay sends
   */
  constructor(file: string, depth: number) {
    this.#file = file;
    this.#depth = depth;
  }

  async check(): Promise<CheckResult | InterruptedCheck> {
    try {
      return await this.#result();
    } catch (error) {
      if (error instanceof ClockEnded) return new InterruptedCheck(error.message);
      throw error;
    }
  }

  async #result(): Promise<CheckResult> {
    const smt = await startSmt();
    const url = pathToFileURL(this.#file).href;
    const module = executions.app(url);
    using strays = new StrayRejections(module);
    const { app, schema, invariants } = await this.#load(url, module).finally(() => strays.refuseFailure());
    if (!honoApps.isDefined(app)) {
      throw new AppFailed('the export "app" is not an app that defineApp made, so the checker cannot see its errors. Export the app that defineApp(schema) gives, and add any other Hono app to it with app.route()');
    }
    const routes = distinctRoutes(app.routes);

    const proveStarted = performance.now();
    const runner = new SymbolicRunner(smt, app, schema);
    const prover = new RouteProver(smt, runner, schema, invariants);
    const reports: RouteReport[] = [];
    for (const route of routes) reports.push(await prover.prove(route));
    const proveMilliseconds = millisecondsSince(proveStarted);
    strays.refuseFailure();

    const replayStarted = performance.now();
    const explorer = new StateExplorer(app, new MemoryDatabase(schema), invariants, replayClock);
    const exploration = await executions.replay(() => explorer.explore(actionsOf(reports), this.#depth));
    const replay = { depth: this.#depth, states: exploration.states, requests: exploration.transitions.length, milliseconds: millisecondsSince(replayStarted) };

    const sqliteStarted = performance.now();
    const repeated = everyNth(exploration.transitions, 2_000);
    const agreement = new AgreementCheck(app, new SqliteDatabase(schema), replayClock);
    const disagreements = await executions.replay(() => agreement.disagreements(repeated));
    const sqlite = { requests: repeated.length, differences: disagreements, milliseconds: millisecondsSince(sqliteStarted) };

    const modelStarted = performance.now();
    const admitted = everyNth(exploration.transitions, 60);
    const { allowed, refused, undecided } = await new AdmissionCheck(smt, runner, schema).check(admitted);
    const model = { allowed, differences: refused, undecided, milliseconds: millisecondsSince(modelStarted) };

    // Node.js reports a rejection when the promise jobs are done, so the last ones need one more turn. A module that failed at any time gets no verdict.
    await nextTurn();
    strays.refuseFailure();

    return {
      invariants: Object.keys(invariants),
      routes: reports.map((report) => this.#routeResult(report, exploration)),
      proveMilliseconds,
      replay,
      notJudged: [...exploration.notJudged].map(([invariant, reason]) => ({ invariant, reason })),
      provedButBroken: provedButBroken(reports, exploration),
      sqlite,
      model,
    };
  }

  /** Loads the app in its rewritten form. */
  #load(url: string, module: AppModule): Promise<AppExports> {
    new AppLoader(new Rewriter(import.meta.resolve('./operators.ts')), new URL('.', url).href).install();
    return executions.load(module, () => import(url));
  }

  #routeResult(report: RouteReport, exploration: Exploration): RouteResult {
    const findings = [...report.verdicts].map(([invariant, verdict]): Finding => {
      if (verdict instanceof Unknown) return { invariant, label: verdict.label, reason: verdict.reason };
      if (!(verdict instanceof Violated)) return { invariant, label: verdict.label };
      const witness = exploration.witness(report.route, invariant);
      return { invariant, label: verdict.label, counterexample: verdict.counterexample.describe(), notAssumed: verdict.notAssumed, reachedBy: witness?.map((action) => action.label) };
    });
    return { method: report.route.method, path: report.route.path, paths: report.paths, findings };
  }
}
