import { InterruptedCheck } from '../check/check-result.ts';
import type { CheckResult, RouteResult } from '../check/check-result.ts';

/** Prints what the checker found, for a person to read. */
export class Report {
  readonly #lines: string[] = [];

  constructor(title: string, end: CheckResult | InterruptedCheck) {
    this.#lines.push('', `=== ${title}`);
    if (end instanceof InterruptedCheck) this.#lines.push(`INTERRUPTED: ${end.describe()}`);
    else this.#result(end);
  }

  print(): void {
    console.log(this.#lines.join('\n'));
  }

  #result(result: CheckResult): void {
    const { replay, provedButBroken, sqlite, model } = result;
    const brokenNames = provedButBroken.length > 0 ? ` (${provedButBroken.join('; ')})` : '';
    this.#lines.push(...result.invariants.map((name, index) => `  invariant ${index + 1}: ${name}`));
    for (const route of result.routes) this.#route(route);
    this.#lines.push(`prove: ${result.proveMilliseconds} ms.  replay: ${replay.states} database states and ${replay.requests} real requests, up to ${replay.depth} requests in a row, ${replay.milliseconds} ms.`);
    for (const { invariant, reason } of result.notJudged) this.#lines.push(`not judged by the replay: invariant ${result.invariants.indexOf(invariant) + 1}, ${invariant} (${reason})`);
    this.#lines.push(`soundness: invariants that the prover called PROVED and the replay broke: ${provedButBroken.length}${brokenNames}`);
    this.#lines.push(`memory against SQLite: ${sqlite.requests} real requests repeated on SQLite, ${sqlite.differences.length} with another answer or another content, ${sqlite.milliseconds} ms.`);
    this.#examples(sqlite.differences);
    this.#lines.push(`model against memory: ${model.allowed} real requests that the symbolic model allows, ${model.differences.length} that it does not allow, ${model.undecided} that the solver did not decide, ${model.milliseconds} ms.`);
    this.#examples(model.differences);
  }

  #route(route: RouteResult): void {
    const label = `${route.method} ${route.path}`.padEnd(34);
    const cells = route.findings.map((finding) => finding.label.padEnd(9));
    this.#lines.push(`${label} ${cells.join(' ')} ${String(route.paths).padStart(3)} paths`);
    const reasons = new Set(route.findings.filter((finding) => finding.label === 'UNKNOWN').map((finding) => finding.reason));
    for (const reason of reasons) this.#lines.push(`      unknown: ${reason}`);
    route.findings.forEach((finding, index) => {
      if (finding.label !== 'VIOLATED') return;
      const notAssumed = finding.notAssumed.length > 0 ? `. The checker could not assume ${finding.notAssumed.map((name) => `"${name}"`).join(', ')}` : '';
      this.#lines.push(`      invariant ${index + 1}: ${finding.counterexample}${notAssumed}`);
      this.#lines.push(finding.reachedBy ? `        REAL BUG, reached by: ${finding.reachedBy.join('  ->  ')}` : '        NOT REACHED by real requests within the depth of the replay');
    });
  }

  #examples(differences: readonly string[]): void {
    for (const difference of differences.slice(0, 3)) this.#lines.push(`    ${difference}`);
  }
}
