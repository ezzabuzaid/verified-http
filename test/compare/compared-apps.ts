import { Differences } from './differences.ts';
import type { FailedApp, ProvedLabels } from './labels.ts';
import { sendRealRequests } from './real-requests.ts';
import type { RealRun } from './real-requests.ts';
import { joinRequests } from './route-requests.ts';
import { fourAtATime } from './tasks.ts';

/** One app with the labels of two front ends. */
export interface ComparedApp {
  readonly file: string;
  readonly first: ProvedLabels | FailedApp;
  readonly second: ProvedLabels | FailedApp;
}

/** A verdict of the second front end beside what real requests did. */
class Judgement {
  readonly #place: string;
  readonly #claim: 'PROVED' | 'VIOLATED';
  /** The requests that break the invariant. */
  readonly #sequence: string | undefined;
  readonly #isStopped: boolean;

  constructor(place: string, claim: 'PROVED' | 'VIOLATED', sequence: string | undefined, isStopped: boolean) {
    this.#place = place;
    this.#claim = claim;
    this.#sequence = sequence;
    this.#isStopped = isStopped;
  }

  get isFalseProof(): boolean {
    return this.#claim === 'PROVED' && this.#sequence !== undefined;
  }

  describe(): string {
    if (this.#sequence !== undefined) return `${this.isFalseProof ? 'FALSE PROVED' : 'broken'}: ${this.#place}: ${this.#sequence}`;
    return `${this.#claim === 'PROVED' ? 'not broken' : 'not reached'}: ${this.#place}${this.#isStopped ? ': the route never ended, so it was stopped' : ''}`;
  }
}

/**
 * Judges each asked place, and each other PROVED of the second that real requests break.
 * @param asked the places where the second follows more, contradicts the first, or differs by a known fault of the first
 */
function judge(second: ProvedLabels, asked: ReadonlySet<string>, run: RealRun): Judgement[] {
  return second.labels.flatMap(([place, label]) => {
    if (label === 'UNKNOWN') return [];
    const own = place.slice(second.name.length + 1);
    const sequence = run.broken.get(own);
    if (!asked.has(place) && !(label === 'PROVED' && sequence !== undefined)) return [];
    return [new Judgement(place, label, sequence, run.stopped.some((route) => own.startsWith(`${route} / `)))];
  });
}

/** Sends the requests that both front ends know, when the second says something of the app that only real requests can check. */
async function judgeApp({ file, first, second }: ComparedApp, knownFaults: ReadonlySet<string>): Promise<{ readonly judgements: readonly Judgement[]; readonly extent: string } | undefined> {
  const differences = new Differences([first], [second], knownFaults);
  const asked = new Set([...differences.followingMore, ...differences.contradicting, ...differences.knownFaults].map(({ place }) => place));
  if (first.kind !== 'app' || second.kind !== 'app' || asked.size === 0) return undefined;
  const run = await sendRealRequests(file, joinRequests(first.requests, second.requests));
  return { judgements: judge(second, asked, run), extent: `${second.name}: ${run.extent}` };
}

/**
 * Compares two front ends on whole apps. Where the second follows more or gives another verdict, no label of the first can check it, so real requests do.
 * It fails when the second is looser, contradicts the first, or says PROVED where real requests break the invariant.
 * @param knownFaults the places where a test shows that the first is wrong when it says PROVED
 */
export async function compareApps(apps: readonly ComparedApp[], knownFaults: ReadonlySet<string> = new Set()): Promise<{ readonly text: string; readonly exitCode: 0 | 1 }> {
  const differences = new Differences(apps.map(({ first }) => first), apps.map(({ second }) => second), knownFaults);
  const judged = (await fourAtATime(apps, (app) => judgeApp(app, knownFaults))).filter((each) => each !== undefined);
  const judgements = judged.flatMap((each) => each.judgements);
  const falseProofs = judgements.filter((judgement) => judgement.isFalseProof);
  const sent = judged.length > 0 ? ['what real requests do in each app where the second follows more or gives another verdict than the first:', ...judgements.map((judgement) => `  ${judgement.describe()}`), 'sent to:', ...judged.map(({ extent }) => `  ${extent}`)] : [];
  return {
    text: [differences.describe(), ...sent, `FALSE PROVED: ${falseProofs.length}`].join('\n'),
    exitCode: differences.looser.length + differences.contradicting.length + falseProofs.length === 0 ? 0 : 1,
  };
}
