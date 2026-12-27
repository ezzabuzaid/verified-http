import { bump, count, list } from './counter.ts';
import { count as passedOn, early } from './middle.ts';

const before = count;
bump();
bump();
const after = count;

export const seen = async () => [early, before, after, count, passedOn, list.length, list.at(1)];
