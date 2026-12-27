import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from '@zukhruf/parameterized-test';
import { AppCheck } from '../src/check/app-check.ts';
import { InterruptedCheck } from '../src/check/check-result.ts';

void test('a handler that reads the request past input() is UNKNOWN, however the read is written, and the reason names what was read', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/direct-reads.ts'), 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  const reads = (what: string): string => `UNKNOWN: the handler reads the request directly (${what}), and the checker knows only the input that input() declares`;
  const noModel = (call: string): string => `UNKNOWN: the call of ${call}: the checker has no model for it`;
  const verdicts = result.routes.map((route) => [`${route.method} ${route.path}`, ...route.findings.map((finding) => (finding.label === 'UNKNOWN' ? `UNKNOWN: ${finding.reason}` : finding.label))]);
  const inBoth = (path: string, verdict: string): string[][] => [
    [`GET ${path}`, verdict],
    [`POST ${path}`, verdict],
  ];
  assert.deepEqual(verdicts, [
    ...inBoth('/query', reads('c.req.query')),
    ...inBoth('/queries', reads('c.req.queries')),
    ...inBoth('/param/:id', reads('c.req.param')),
    ...inBoth('/header', reads('c.req.header')),
    ...inBoth('/json', reads('c.req.json')),
    ...inBoth('/text', reads('c.req.text')),
    ...inBoth('/parse-body', reads('c.req.parseBody')),
    ...inBoth('/array-buffer', reads('c.req.arrayBuffer')),
    ...inBoth('/url', reads('c.req.url')),
    ...inBoth('/path', reads('c.req.path')),
    ...inBoth('/method', reads('c.req.method')),
    ...inBoth('/raw', reads('c.req.raw.headers')),
    ...inBoth('/raw-url', reads('c.req.raw.url')),
    ...inBoth('/bracket', reads('c.req.query')),
    ...inBoth('/destructured', reads('c.req.query')),
    ...inBoth('/renamed', reads('c.req.query')),
    ...inBoth('/parameter', reads('c.req.query')),
    ...inBoth('/parameter-in-two-steps', reads('c.req.url')),
    ...inBoth('/arguments', reads('c.req.query')),
    ...inBoth('/copied', reads('c.req.path')),
    ...inBoth('/behind-a-catch', reads('c.req.query')),
    ...inBoth('/helper', reads('c.req.query')),
    ...inBoth('/matched-routes', reads('the matched routes of c.req')),
    ...inBoth('/raw-has', reads('c.req.raw')),
    ...inBoth('/raw-names', reads('c.req.raw')),
    ...inBoth('/raw-write', reads('c.req.raw')),
    ...inBoth('/in-a-worker', reads('c.req.header')),
    // The checker has no model of these functions of Hono, so it stops at the call. The call names what the handler reads, and the read inside it never starts.
    ...inBoth('/cookie', noModel('getCookie(…) of "hono/cookie" (direct-reads.ts:119)')),
    ...inBoth('/route-path', noModel('routePath(…) of "hono/route" (direct-reads.ts:120)')),
    ...inBoth('/stored', noModel('getContext() of "hono/context-storage" (direct-reads.ts:121)')),
    // Hono reads the content type first, and the query through the URL.
    ...inBoth('/validator', reads('c.req.header, c.req.raw, c.req.queries, c.req.url')),
    ...inBoth('/validator-of-the-library', reads("c.req.valid('query')")),
    ...inBoth('/validator-with-arguments', reads('c.req.header, c.req.raw, c.req.queries, c.req.url')),
    ...inBoth('/define-handler', reads('c.req.header, c.req.raw, c.req.queries, c.req.url')),
    ...inBoth('/middleware', reads('c.req.query')),
    ...inBoth('/combined', reads('c.req.query')),
    ...inBoth('/fetched', reads('c.req.query')),
    ...inBoth('/mounted', reads('c.req.query')),
    ...inBoth('/mounted-with-a-read', reads('c.req.query')),
    ...inBoth('/path-of-the-app', reads('c.req.raw')),
    ['POST /declared', 'PROVED'],
    ['POST /declared-buggy', 'VIOLATED'],
    ['GET /declared', 'PROVED'],
    ['POST /declared-by-hand', 'PROVED'],
    ...inBoth('/passed-on', 'PROVED'),
    ...inBoth('/mounted-plain', 'PROVED'),
    ...inBoth('/failing', 'PROVED'),
  ]);
  assert.deepEqual(result.model.differences, []);
});

void test('a read of the request is real in the replay', async () => {
  const check = new AppCheck(join(import.meta.dirname, 'apps/real-reads.ts'), 1);

  const result = await check.check();

  assert.ok(!(result instanceof InterruptedCheck));
  // The empty database, and the one with the note that a real request wrote.
  assert.equal(result.replay.states, 2);
  assert.deepEqual(result.sqlite.differences, []);
});
