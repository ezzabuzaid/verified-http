import { appFiles } from './apps.ts';
import { Differences } from './differences.ts';
import { censusTasks, runAll } from './tasks.ts';
import type { Task } from './tasks.ts';

// Runs the executor on both sides, on the example apps, on every app of the tests and on the whole census.
// So it proves the program and not the checker: a difference means that a front end does not always say the same.
// The interpreter is compared with the executor by compare-apps.ts and compare-census.ts.
const tasks: Task[] = [...appFiles.map((file): Task => ['executor', 'app', file]), ...censusTasks('executor')];

const parts = await runAll([...tasks, ...tasks]);
const differences = new Differences(parts.slice(0, tasks.length), parts.slice(tasks.length));
console.log(differences.describe());
process.exitCode = differences.exitCode;
