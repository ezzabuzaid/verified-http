// What Hono 5's defineHandler answers when the content type is wrong or the JSON is broken.
import { Hono } from 'hono';
import { defineHandler } from 'hono/handler';
import * as z from 'zod';

const app = new Hono();
app.post('/books', defineHandler({ json: z.object({ title: z.string().min(1) }) })(async (_c, { json }) => ({ title: json.title })));
const send = async (label: string, headers: Record<string, string>, body: string): Promise<void> => {
  const response = await app.request('/books', { method: 'POST', headers, body });
  console.log(`${label}: ${response.status} ${(await response.text()).slice(0, 150)}`);
};
await send('JSON with the right content type', { 'content-type': 'application/json' }, '{"title":"Dune"}');
await send('the same JSON sent as text/plain', { 'content-type': 'text/plain' }, '{"title":"Dune"}');
await send('no content type', {}, '{"title":"Dune"}');
await send('broken JSON', { 'content-type': 'application/json' }, '{"title":');
process.exit(0);
