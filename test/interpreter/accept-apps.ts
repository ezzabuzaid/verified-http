import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { conformanceApps, expectationPath, measure, sortOf, unexplained } from './conformance.ts';

// Proves each app with both front ends, and makes the measured labels the expected ones. Names such as `shop.ts` choose some of the apps.
// A contradiction is a fault of one front end. It is printed, and it is written only when `executorFaults` names it.
const names = process.argv.slice(2);
const chosen = conformanceApps.filter(({ name }) => names.length === 0 || names.includes(name));
if (chosen.length === 0) throw new TypeError(`no app has one of the names ${names.join(', ')}`);

const waiting = chosen.values();
const work = async (): Promise<void> => {
  for (const app of waiting) {
    const conformance = await measure(app);
    const count = Object.entries(Object.groupBy(conformance.lines, sortOf)).map(([sort, lines]) => `${lines.length} ${sort}`);
    console.log(`${app.group} ${app.name}: ${new Set(conformance.lines.map(({ place }) => place.split(' / ')[0])).size} routes, ${count.join(', ')}${conformance.reason === undefined ? '' : `; UNKNOWN as a whole: ${conformance.reason}`}`);
    for (const line of conformance.lines) if (['follows more', 'contradicting'].includes(sortOf(line))) console.log(`  ${sortOf(line)}: ${line.place}: ${line.interpreter}, and the executor ${line.executor}`);
    if (unexplained(app, conformance.lines).length > 0) {
      process.exitCode = 1;
      continue;
    }
    await mkdir(dirname(expectationPath(app)), { recursive: true });
    await writeFile(expectationPath(app), conformance.toText());
  }
};
await Promise.all(Array.from({ length: 4 }, work));
