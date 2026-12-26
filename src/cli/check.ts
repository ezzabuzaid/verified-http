import { AppCheck } from '../check/app-check.ts';
import { Report } from './report.ts';

const file = process.argv[2];
if (!file) throw new TypeError('usage: node src/cli/check.ts <app.ts> [depth]');
const depth = Number(process.argv[3] ?? 4);

new Report(file, await new AppCheck(file, depth).check()).print();
process.exit(0);
