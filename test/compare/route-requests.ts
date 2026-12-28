import type { RouteReport } from '../../src/check/route-prover.ts';
import { Violated } from '../../src/check/verdict.ts';

type Body = Readonly<Record<string, unknown>>;

/** The bodies to send to one route. It is plain data, so a process can send it to another one. */
export interface RouteRequests {
  readonly method: string;
  readonly path: string;
  readonly bodies: readonly Body[];
}

/** Every combination of one value for each field. */
function combinations(fields: readonly (readonly [name: string, values: readonly unknown[]])[]): Body[] {
  return fields.reduce<Body[]>((bodies, [name, values]) => bodies.flatMap((body) => values.map((value) => ({ ...body, [name]: value }))), [{}]);
}

/**
 * The bodies that the replay of the checker tries: each field takes its own samples, and each value of a counterexample that its schema allows.
 * It is a copy of `actionsOf` in src/check/app-check.ts, which is not exported. That one makes an `Action`, which no process can send. Change both together.
 */
export function requestsOf(reports: readonly RouteReport[]): RouteRequests[] {
  const verdicts = reports.flatMap((report) => [...report.verdicts.values()]);
  const found = verdicts.filter((verdict) => verdict instanceof Violated).flatMap((violated) => violated.counterexample.values);
  return reports.map(({ route: { method, path }, shape }) => {
    const fields = (shape?.fields ?? []).map((field) => [field.name, [...new Set([...field.samples(), ...found.filter((value) => field.allows(value))])]] as const);
    return { method, path, bodies: combinations(fields) };
  });
}

/** The requests of two front ends for the same app, each body once. A front end that refuses a route early does not know its fields. */
export function joinRequests(first: readonly RouteRequests[], second: readonly RouteRequests[]): RouteRequests[] {
  const routes = Map.groupBy([...first, ...second], ({ method, path }) => `${method} ${path}`);
  return [...routes.values()].flatMap(([route, ...others]) => {
    if (!route) return [];
    const bodies = new Map([route, ...others].flatMap((each) => each.bodies).map((body) => [JSON.stringify(body), body]));
    return [{ method: route.method, path: route.path, bodies: [...bodies.values()] }];
  });
}
