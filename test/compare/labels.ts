import { basename } from 'node:path';
import { AppFile } from '../../src/check/app-file.ts';
import { replayBudget } from '../../src/check/manual-clock.ts';
import { RouteProver } from '../../src/check/route-prover.ts';
import type { RouteReport } from '../../src/check/route-prover.ts';
import { AppFailed } from '../../src/check/stray-rejections.ts';
import type { Verdict } from '../../src/check/verdict.ts';
import { proveApp } from '../../src/interpreter/prove-app.ts';
import { startSmt } from '../../src/smt/smt.ts';
import { takeCensus } from '../census/census.ts';
import type { Census } from '../census/census.ts';
import type { OutcomeName } from '../census/judge.ts';
import { describeSnippet } from '../census/snippet.ts';
import type { Snippet } from '../census/snippet.ts';
import { requestsOf } from './route-requests.ts';
import type { RouteRequests } from './route-requests.ts';
import type { Side } from './side.ts';

export type VerdictLabel = Verdict['label'];
export type Label = VerdictLabel | OutcomeName;

/** What a front end says about each place: a route and an invariant, or a pair of the census. */
export type Labels = readonly (readonly [place: string, label: Label])[];

interface AppLabels {
  readonly kind: 'app';
  readonly name: string;
  readonly routes: number;
  readonly labels: Labels;
}

/** The labels of an app that a front end proved, and what it knows about the bodies of its requests. */
export interface ProvedLabels extends AppLabels {
  readonly labels: readonly (readonly [place: string, label: VerdictLabel])[];
  readonly requests: readonly RouteRequests[];
}

/** The checker gives no verdict for any route, because something failed that belongs to no route. */
export interface FailedApp {
  readonly kind: 'failed app';
  readonly name: string;
}

/** The interpreter does not follow the app as a whole, so it cannot name the routes. Each of them is UNKNOWN. */
export interface UnknownLabels {
  readonly kind: 'unknown app';
  readonly name: string;
  readonly reason: string;
}

interface GroupLabels {
  readonly kind: 'group';
  readonly name: string;
  readonly labels: Labels;
}

/** What one front end makes of one app or of one group of the census. It is plain data, so a process can send it to another one. */
export type Part = AppLabels | FailedApp | GroupLabels;

/** Snippets of the census under one name. */
export interface SnippetGroup {
  readonly name: string;
  readonly snippets: readonly Snippet[];
}

/** The labels of an app. Each front end names a place in this way, so two of them can be compared. */
function labelReports(name: string, reports: readonly RouteReport[]): ProvedLabels {
  const labels = reports.flatMap(({ route, verdicts }) => [...verdicts].map(([invariant, { label }]) => [`${name} ${route.method} ${route.path} / ${invariant}`, label] as const));
  return { kind: 'app', name, routes: reports.length, labels, requests: requestsOf(reports) };
}

/** Proves each route of an app with the interpreter, which reads the file itself and runs no code of it. */
export async function labelInterpretedApp(file: string): Promise<ProvedLabels | UnknownLabels> {
  const name = basename(file);
  const proof = await proveApp(file);
  return proof.kind === 'unknown app' ? { kind: 'unknown app', name, reason: proof.reason } : labelReports(name, proof.reports);
}

/** Proves each route of an app with a front end that needs the loaded app. It sends no real request. */
export async function labelApp(side: Side, file: string): Promise<ProvedLabels | FailedApp> {
  const name = basename(file);
  // Only the replay refills the budget, so without this a loop of the module has no steps in a process that did not replay yet. test/apps/module-in-order.ts has one.
  replayBudget.refill();
  const smt = await startSmt();
  using appFile = new AppFile(file);
  try {
    const app = await appFile.load();
    const { frontEnd, invariants } = side.read(smt, app, file);
    const prover = new RouteProver(smt, frontEnd, app.schema, invariants);
    const reports: RouteReport[] = [];
    for (const route of app.routes) reports.push(await prover.prove(route));
    appFile.refuseFailure();
    return labelReports(name, reports);
  } catch (error) {
    if (error instanceof AppFailed) return { kind: 'failed app', name };
    throw error;
  }
}

/** The outcomes of a census as labels. */
export function labelCensus(name: string, { entries }: Census): GroupLabels {
  return { kind: 'group', name, labels: entries.map(({ snippet, kind, outcome }) => [`census, ${name}, ${kind.name}: ${describeSnippet(snippet, kind)}`, outcome.name]) };
}

/** Judges each pair of a snippet and a kind of value with the loader of one front end. */
export async function labelGroup(side: Pick<Side, 'loader'>, { name, snippets }: SnippetGroup): Promise<GroupLabels> {
  using loader = side.loader();
  return labelCensus(name, await takeCensus(snippets, loader));
}
