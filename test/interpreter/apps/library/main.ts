import { uptime as secondsUp } from 'node:os';
import { Hono } from 'hono';
import { z } from 'zod';
import { alias, Item, List, STATUSES } from './schema.ts';

export const app = new Hono();
const started = z.string().parse('started');
const { env } = process;
const port = process.env['PORT'];
const later = setTimeout;

export const readKnown = async () => STATUSES.length;

export const callSchema = async (value: unknown) => Item.safeParse(value).success;
export const callLibrary = async () => z.string();
export const callImport = async () => secondsUp();
export const makeNew = async () => new Hono();
export const readResult = async () => started;
export const behindCondition = async (size: number) => size > 1 && List;
export const behindObject = async (value: unknown) => alias.schemas[0]!.parse(value);
export const behindPattern = async () => {
  const {
    schemas: [schema],
  } = alias;
  return typeof schema;
};
export const behindCallback = async () => alias.schemas.map((schema) => schema.parse([]));
export const behindCall = async () => alias.schemas.at(0)!.parse([]);

export const useEnvironment = async () => env['PORT'];
export const usePort = async () => port === undefined;
export const useTimer = async () => {
  later(() => {}, 1);
};
export const useProcess = async () => process.env['PORT'];
