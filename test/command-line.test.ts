import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from '@zukhruf/parameterized-test';

const run = promisify(execFile);

void test.each(
  [
    { given: 'a depth that is no number', parameters: ['examples/shop.ts', 'abc'], says: /the depth must be a whole number, such as 4/ },
    { given: 'an empty depth', parameters: ['examples/shop.ts', ''], says: /the depth must be a whole number, such as 4/ },
    { given: 'a depth with a fraction', parameters: ['examples/shop.ts', '1.5'], says: /the depth must be a whole number, such as 4/ },
    { given: 'an unknown option', parameters: ['examples/shop.ts', '--dept', '1'], says: /Unknown option '--dept'/ },
    { given: 'an argument too many', parameters: ['examples/shop.ts', '1', '2'], says: /usage: node src\/cli\/check\.ts <app\.ts> \[depth\]/ },
    { given: 'no app', parameters: [], says: /usage: node src\/cli\/check\.ts <app\.ts> \[depth\]/ },
  ],
  ({ given, parameters, says }) =>
    test(`the command ends with an error and prints no report for ${given}`, async () => {
      const root = join(import.meta.dirname, '..');

      const ended = run(process.execPath, ['src/cli/check.ts', ...parameters], { cwd: root });

      await assert.rejects(ended, { code: 1, stdout: '', stderr: says });
    }),
);
