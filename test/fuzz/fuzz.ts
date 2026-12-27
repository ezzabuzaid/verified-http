import { parseArgs } from 'node:util';
import * as z from 'zod';

/** What one random program came to. */
export interface Outcome {
  /** What the checker said of the program, such as `proved`. */
  readonly label: string;
  /** The program and its real result, when the checker is wrong about it. */
  readonly difference: string | undefined;
}

/** One of the tools: it makes a random program of a seed, and compares what the checker says of it with what really happens. */
export interface Fuzzer {
  /** The name behind `npm run fuzz:`. */
  readonly name: string;
  /** How many programs a run without arguments makes: about a minute of work. */
  readonly count: number;
  /** What the checker can say of a program. A label that no program got is printed with 0. */
  readonly labels: readonly string[];
  tryProgram(seed: number): Promise<Outcome>;
}

/** The text is checked before it becomes a number, because JavaScript reads an empty text as 0. */
const Whole = z.string().regex(/^\d+$/, 'a seed and a count are whole numbers, such as 17 and 1').transform(Number).pipe(z.int());

/** An error of the checker, or of the tool itself, is a fault too. */
async function outcomeOf(fuzzer: Fuzzer, seed: number): Promise<Outcome> {
  try {
    return await fuzzer.tryProgram(seed);
  } catch (error) {
    return { label: 'ended with an error', difference: error instanceof Error ? String(error.stack) : String(error) };
  }
}

/**
 * Runs a tool with the arguments of the command line: the first seed and the number of programs, one for each seed from there on.
 * Without a seed each run tries other programs. The process ends with 1 when the checker was wrong about one of them.
 */
export async function runFuzzer(fuzzer: Fuzzer): Promise<void> {
  const [seed = String(Date.now() % 1_000_000_000), count = String(fuzzer.count), ...others] = parseArgs({ allowPositionals: true }).positionals;
  if (others.length > 0) throw new TypeError(`usage: npm run fuzz:${fuzzer.name} -- [seed] [count]`);
  const first = Whole.parse(seed);
  const programs = Whole.parse(count);
  const totals = new Map(fuzzer.labels.map((label) => [label, 0]));
  let different = 0;
  for (let each = first; each < first + programs; each += 1) {
    const { label, difference } = await outcomeOf(fuzzer, each);
    totals.set(label, (totals.get(label) ?? 0) + 1);
    if (difference === undefined) continue;
    different += 1;
    console.log(`DIFFERENT: npm run fuzz:${fuzzer.name} -- ${each} 1\n${difference}\n`);
  }
  console.log(`fuzz:${fuzzer.name}: ${programs} programs from seed ${first}: ${[...totals].map(([label, total]) => `${total} ${label}`).join(', ')}; ${different} different`);
  if (different > 0) process.exitCode = 1;
}
