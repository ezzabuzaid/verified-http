import { AppCheck } from '../check/app-check.ts';
import { InterruptedCheck } from '../check/check-result.ts';
import { AppFailed } from '../check/stray-rejections.ts';
import { Report } from './report.ts';

/**
 * The exit code of a check that the clock stopped: EX_TEMPFAIL of sysexits.h, "try again later".
 * Node.js ends with 1 for an error, which is also the usual code of a check that fails, and the command `timeout` ends with 124.
 */
const INTERRUPTED = 75;

const file = process.argv[2];
if (!file) throw new TypeError('usage: node src/cli/check.ts <app.ts> [depth]');
const depth = Number(process.argv[3] ?? 4);

const end = await new AppCheck(file, depth).check().catch((error: unknown) => {
  if (!(error instanceof AppFailed)) throw error;
  console.error(`\n=== ${file}\nERROR: ${error.message}. No route has a verdict`);
  process.exit(1);
});
new Report(file, end).print();
process.exit(end instanceof InterruptedCheck ? INTERRUPTED : 0);
