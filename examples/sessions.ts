import * as z from 'zod';
import { database, date, defineApp, input, integer, table } from '../src/index.ts';

// Dates and the clock.
export const schema = database({
  sessions: table({ userId: integer({ min: 1 }), createdAt: date(), expiresAt: date() }),
});

export const invariants = schema.invariants({
  'a session ends after it starts': (db) => db.sessions.every((session) => session.expiresAt > session.createdAt),
});

export const app = defineApp(schema);

const Id = z.int32().min(1);
const Minutes = z.int32().min(1).max(1_440);
const MINUTE = 60_000;

app.post('/sessions', input(z.object({ userId: Id, minutes: Minutes })), async (c) => {
  const { userId, minutes } = c.req.valid('json');
  const now = Date.now();
  const session = await c.env.sessions.insert({ userId, createdAt: new Date(now), expiresAt: new Date(now + minutes * MINUTE) });
  return c.json({ id: session.id }, 201);
});

app.post('/sessions/extend', input(z.object({ id: Id, minutes: Minutes })), async (c) => {
  const { id, minutes } = c.req.valid('json');
  const session = await c.env.sessions.get(id);
  if (!session) return c.json({ error: 'no such session' }, 404);
  await c.env.sessions.update(id, { expiresAt: new Date(session.expiresAt.getTime() + minutes * MINUTE) });
  return c.json({}, 200);
});

app.post('/sessions/shorten', input(z.object({ id: Id, minutes: Minutes })), async (c) => {
  const { id, minutes } = c.req.valid('json');
  const session = await c.env.sessions.get(id);
  if (!session) return c.json({ error: 'no such session' }, 404);
  const end = session.expiresAt.getTime() - minutes * MINUTE;
  if (end <= session.createdAt.getTime()) return c.json({ error: 'the session would end before it starts' }, 409);
  await c.env.sessions.update(id, { expiresAt: new Date(end) });
  return c.json({}, 200);
});

// The bug: the new end can be before the start.
app.post('/sessions/shorten-buggy', input(z.object({ id: Id, minutes: Minutes })), async (c) => {
  const { id, minutes } = c.req.valid('json');
  const session = await c.env.sessions.get(id);
  if (!session) return c.json({ error: 'no such session' }, 404);
  await c.env.sessions.update(id, { expiresAt: new Date(session.expiresAt.getTime() - minutes * MINUTE) });
  return c.json({}, 200);
});
