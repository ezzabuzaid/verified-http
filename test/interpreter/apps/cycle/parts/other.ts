// JavaScript loads this cycle, because nobody reads the limit too early.
import { LIMIT } from '../main.ts';

export const other = (): number => LIMIT;
