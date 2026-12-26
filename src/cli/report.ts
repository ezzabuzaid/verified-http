import type { CheckResult, RouteResult } from '../check/check-result.ts';

/** Prints what the checker found, for a person to read. */
export class Report {
  readonly #lines: string[] = [];

  constructor(title: string, result: CheckResult) {
    const { replay, provedButBroken, sqlite, model } = result;
    const brokenNames = provedButBroken.length > 0 ? ` (${provedButBroken.join('; ')})` : '';
    this.#lines.push('', `=== ${title}`, ...result.invariants.map((name, index) => `  invariant ${index + 1}: ${name}`));
    for (const route of result.routes) this.#route(route);
    this.#lines.push(`prove: ${result.proveMilliseconds} ms.  replay: ${replay.states} database states and ${replay.requests} real requests, up to ${replay.depth} requests in a row, ${replay.milliseconds} ms.`);
    this.#lines.push(`soundness: invariants that the prover called PROVED and the replay broke: ${provedButBroken.length}${brokenNames}`);
    this.#lines.push(`memory against SQLite: ${sqlite.requests} real requests repeated on SQLite, ${sqlite.differences.length} with another answer or another content, ${sqlite.milliseconds} ms.`);
    this.#examples(sqlite.differences);
    this.#lines.push(`model against memory: ${model.requests} real requests, ${model.differences.length} that the symbolic model does not allow, ${model.milliseconds} ms.`);
    this.#examples(model.differences);
  }

  print(): void {
    console.log(this.#lines.join('\n'));
  }

  #route(route: RouteResult): void {
    const label = `${route.method} ${route.path}`.padEnd(34);
    const cells = route.findings.map((finding) => finding.label.padEnd(9));
    this.#lines.push(`${label} ${cells.join(' ')} ${String(route.paths).padStart(3)} paths`);
    route.findings.forEach((finding, index) => {
      if (finding.label === 'UNKNOWN' && index === 0) this.#lines.push(`      unknown: ${finding.reason}`);
      if (finding.label !== 'VIOLATED') return;
      this.#lines.push(`      invariant ${index + 1}: ${finding.counterexample}`);
      this.#lines.push(finding.reachedBy ? `        REAL BUG, reached by: ${finding.reachedBy.join('  ->  ')}` : '        NOT REACHED by real requests within the depth of the replay');
    });
  }

  #examples(differences: readonly string[]): void {
    for (const difference of differences.slice(0, 3)) this.#lines.push(`    ${difference}`);
  }
}
