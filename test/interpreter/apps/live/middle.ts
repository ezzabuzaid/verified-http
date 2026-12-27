import { bump, count, list } from './counter.ts';

export const early = count;
bump();
list.push(count);

export { count } from './counter.ts';
