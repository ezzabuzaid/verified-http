import { parseArgs } from 'node:util';
import * as z from 'zod';
import { AppCheck } from '../check/app-check.ts';
import { InterruptedCheck } from '../check/check-result.ts';
import { AppFailed } from '../check/stray-rejections.ts';
import { Report } from './report.ts';

/**
 * The exit code of a check that the clock stopped: EX_TEMPFAIL of sysexits.h, "try again later".
 * Node.js ends with 1 for an error, which is also the usual code of a check that fails, and the command `timeout` ends with 124.
 */
const INTERRUPTED = 75;

/** The text is checked before it becomes a number, because JavaScript reads an empty text as 0. */
const Depth = z.string().regex(/^\d+$/, 'the depth must be a whole number, such as 4').transform(Number).pipe(z.int());

const [file, depth = '4', ...others] = parseArgs({ allowPositionals: true }).positionals;
if (!file || others.length > 0) throw new TypeError('usage: node src/cli/check.ts <app.ts> [depth]');
const check = new AppCheck(file, Depth.parse(depth));

try {
  const end = await check.check();
  new Report(file, end).print();
  if (end instanceof InterruptedCheck) process.exitCode = INTERRUPTED;
} catch (error) {
  if (!(error instanceof AppFailed)) throw error;
  console.error(`\n=== ${file}\nERROR: ${error.message}. No route has a verdict`);
  process.exitCode = 1;
}
