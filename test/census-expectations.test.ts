import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { Census } from './census/census.ts';
import { Expectations } from './census/expectations.ts';
import { Followed, NotDecided, NotLoaded, Refused, Silent } from './census/judge.ts';
import type { Outcome } from './census/judge.ts';
import { integer, text } from './census/kinds.ts';
import type { Kind } from './census/kinds.ts';
import { bare } from './census/snippet.ts';

/** A measurement with a known result. The real checker gets better, so no real pair keeps its outcome. */
function measured(...pairs: readonly (readonly [kind: Kind, body: string, outcome: Outcome])[]): Census {
  return new Census(pairs.map(([kind, body, outcome]) => ({ snippet: { ...bare, kinds: [kind], body }, kind, outcome })));
}

const followed = new Followed();
const refused = new Refused('a reason');
const silent = new Silent('a behaviour');

void test('expectations: a pair with another outcome is named with both outcomes and the command that accepts it', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'census-'));
  try {
    const expectations = new Expectations(folder);
    await expectations.accept(new Map([['calls.txt', measured([integer, 'return v + AA;', followed], [integer, 'return v;', followed])]]));

    const differences = await expectations.differences('calls.txt', measured([integer, 'return v + AA;', refused], [integer, 'return v;', followed]));

    assert.equal(
      differences,
      [
        'The measurement differs from expected/calls.txt in 1 pair.',
        'To accept a change that is wanted: npm run census:accept',
        'integer | return v + AA;',
        '    expected FOLLOWED, measured REFUSED',
      ].join('\n'),
    );
  } finally {
    await rm(folder, { recursive: true });
  }
});

void test('expectations: a pair without a line and a line without a pair are differences', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'census-'));
  try {
    const expectations = new Expectations(folder);
    await expectations.accept(new Map([['calls.txt', measured([integer, 'return v;', followed])]]));

    const differences = await expectations.differences('calls.txt', measured([text, 'return w;', silent]));

    assert.match(differences, / in 2 pairs\.\n/);
    assert.match(differences, /text {4}\| return w;\n {4}expected nothing, because the pair is new; measured SILENT/);
    assert.match(differences, /integer \| return v;\n {4}expected FOLLOWED, measured nothing/);
  } finally {
    await rm(folder, { recursive: true });
  }
});

void test('expectations: another reason for the same outcome is no difference', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'census-'));
  try {
    const expectations = new Expectations(folder);
    await expectations.accept(new Map([['calls.txt', measured([integer, 'return v;', refused], [text, 'return v;', silent])]]));

    const differences = await expectations.differences('calls.txt', measured([integer, 'return v;', new Refused('another reason')], [text, 'return v;', new Silent('another behaviour')]));

    assert.equal(differences, '');
  } finally {
    await rm(folder, { recursive: true });
  }
});

void test('expectations: the same code twice in one group is two pairs, each with its own outcome', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'census-'));
  try {
    const expectations = new Expectations(folder);
    await expectations.accept(new Map([['calls.txt', measured([text, 'return v;', followed], [text, 'return v;', followed])]]));

    const differences = await expectations.differences('calls.txt', measured([text, 'return v;', followed], [text, 'return v;', silent]));

    assert.match(differences, / in 1 pair\.\n.*\ntext #2 \| return v;\n {4}expected FOLLOWED, measured SILENT$/);
  } finally {
    await rm(folder, { recursive: true });
  }
});

void test('expectations: a line with an unknown outcome is an error that names the line', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'census-'));
  try {
    const expectations = new Expectations(folder);
    await writeFile(join(folder, 'calls.txt'), 'FOLOWED     | integer | return v;\n');

    await assert.rejects(expectations.differences('calls.txt', measured([integer, 'return v;', followed])), /calls\.txt:1 .*FOLOWED/);
  } finally {
    await rm(folder, { recursive: true });
  }
});

void test.each([{ wrong: silent }, { wrong: new NotLoaded(new SyntaxError('a reason')) }, { wrong: new NotDecided('a question') }], ({ wrong }) =>
  test(`accept: a move from a right outcome to ${wrong.name} is refused, and no file changes`, async () => {
    const folder = await mkdtemp(join(tmpdir(), 'census-'));
    try {
      const expectations = new Expectations(folder);
      const contents = async () => [await readFile(join(folder, 'calls.txt'), 'utf8'), await readFile(join(folder, 'operators.txt'), 'utf8')];
      await expectations.accept(new Map([['calls.txt', measured([integer, 'return f(v);', silent])], ['operators.txt', measured([integer, 'return v + 1;', refused], [integer, 'return -v;', followed])]]));
      const before = await contents();

      // The first group gets better. The second gets worse.
      const answer = await expectations.accept(new Map([['calls.txt', measured([integer, 'return f(v);', followed])], ['operators.txt', measured([integer, 'return v + 1;', wrong], [integer, 'return -v;', wrong])]]));

      assert.equal(answer.exitCode, 1);
      assert.equal(
        answer.describe(),
        [
          'Nothing is written: 2 pairs would go from an outcome that is right to one that is wrong.',
          'integer | return v + 1;',
          `    expected REFUSED, measured ${wrong.name}`,
          'integer | return -v;',
          `    expected FOLLOWED, measured ${wrong.name}`,
        ].join('\n'),
      );
      assert.deepEqual(await contents(), before);
    } finally {
      await rm(folder, { recursive: true });
    }
  }),
);

void test('accept: moves out of a wrong outcome and between FOLLOWED and REFUSED are written, and counted by sort', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'census-'));
  try {
    const expectations = new Expectations(folder);
    await expectations.accept(
      new Map([
        ['calls.txt', measured([integer, 'return 1;', silent], [integer, 'return 2;', followed])],
        ['operators.txt', measured([integer, 'return 3;', silent], [integer, 'return 4;', refused], [integer, 'return 5;', followed])],
      ]),
    );
    const calls = measured([integer, 'return 1;', refused], [integer, 'return 2;', refused]);
    const operators = measured([integer, 'return 3;', refused], [integer, 'return 4;', followed], [integer, 'return 5;', followed]);

    const answer = await expectations.accept(new Map([['calls.txt', calls], ['operators.txt', operators]]));

    assert.equal(answer.exitCode, 0);
    assert.equal(answer.describe(), '2 pairs went from SILENT to REFUSED; 1 pair went from FOLLOWED to REFUSED; 1 pair went from REFUSED to FOLLOWED.');
    assert.equal(await expectations.differences('calls.txt', calls), '');
    assert.equal(await expectations.differences('operators.txt', operators), '');
  } finally {
    await rm(folder, { recursive: true });
  }
});

void test('accept: a new snippet is written whatever its outcome, and adds only its own line', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'census-'));
  try {
    const expectations = new Expectations(folder);
    await expectations.accept(new Map([['calls.txt', measured([integer, 'return v;', followed], [text, 'return w;', refused])]]));

    const answer = await expectations.accept(new Map([['calls.txt', measured([integer, 'return v;', followed], [text, 'switch (v) {}', silent], [text, 'return w;', refused])]]));

    assert.equal(answer.exitCode, 0);
    assert.equal(answer.describe(), '1 pair came new as SILENT.');
    const [, ...lines] = (await readFile(join(folder, 'calls.txt'), 'utf8')).split('\n');
    assert.deepEqual(lines, ['FOLLOWED    | integer | return v;', 'SILENT      | text    | switch (v) {}', 'REFUSED     | text    | return w;', '']);
  } finally {
    await rm(folder, { recursive: true });
  }
});
