import { basename } from 'node:path';
import { conformanceApps, executorFaults } from '../interpreter/conformance.ts';
import { appFiles } from './apps.ts';
import { compareApps } from './compared-apps.ts';
import type { ComparedApp } from './compared-apps.ts';
import { measureApp } from './measured-app.ts';
import { fourAtATime } from './tasks.ts';

// Compares the executor, which is the first, with the interpreter, which is the second, on the apps. Names such as `shop.ts` choose some of them.
// In each app where the second follows more or gives another verdict than the first, real requests to the unchanged app say whether it is right.
const names = process.argv.slice(2);
// The apps of the tests that no front end gives a verdict for are not conformance apps, but a verdict of one front end alone must show.
const files = [...new Set([...appFiles, ...conformanceApps.map(({ file }) => file)])].filter((file) => names.length === 0 || names.includes(basename(file)));
if (files.length === 0) throw new TypeError(`no app has one of the names ${names.join(', ')}`);

const apps = await fourAtATime(files, async (file): Promise<ComparedApp> => {
  const { executor, interpreter } = await measureApp(file);
  return { file, first: executor, second: interpreter };
});
const { text, exitCode } = await compareApps(apps, new Set([...executorFaults].flatMap(([name, places]) => places.map((place) => `${name} ${place}`))));
console.log(text);
process.exitCode = exitCode;
