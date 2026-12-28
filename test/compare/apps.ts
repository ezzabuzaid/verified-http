import { glob } from 'node:fs/promises';
import { join } from 'node:path';

const root = join(import.meta.dirname, '../..');
const examples = ['shop', 'orders', 'sessions', 'tasks', 'ledger'].map((name) => `examples/${name}.ts`);

/** The file of each app that both comparisons read: every app of the tests, and the example apps without gaps.ts, which only `npm run compare:apps` reads, as a conformance app. */
export const appFiles: readonly string[] = [...examples, ...(await Array.fromAsync(glob('test/apps/*.ts', { cwd: root }))).toSorted()].map((file) => join(root, file));