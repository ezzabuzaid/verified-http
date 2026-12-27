import { join } from 'node:path';
import { AppCheck } from '../../src/check/app-check.ts';

// A process that checks an app beside its own work. A promise of its own fails as soon as the check listens for rejections, so no clock decides when.
process.once('newListener', (event) => {
  if (event === 'unhandledRejection') void Promise.reject(new Error('a bug of the process around the check'));
});
const end = await new AppCheck(join(import.meta.dirname, '../apps/full-log.ts'), 1).check().catch((error: unknown) => error);
console.log(end instanceof Error ? `${end.constructor.name}: ${end.message}` : 'a result');
console.log(`listeners left: ${process.listenerCount('unhandledRejection')}`);
// The solver keeps threads that never end.
process.exit(0);
