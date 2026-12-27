import { bump, known, LIMIT, limitOf, list, next, push, requests, seen, start, stats } from './store.ts';

let own = 7;
const shared = stats;

export const readConstant = async () => LIMIT + limitOf().limit;
export const readLet = async () => requests;
export const readOwn = async () => own;
export const readList = async () => list.length;
export const readMap = async () => seen.get('a');
export const readObject = async () => stats.count;
export const readAlias = async () => shared.days.monday;
export const readAll = async () => JSON.stringify(stats);
export const readDate = async () => start.getTime();
export const readBehindCondition = async (size: number) => (size > 1 ? requests : LIMIT);

export const writeOwn = async () => {
  own = 8;
};
export const writeLet = async () => bump();
export const writeClosure = async () => next();
export const writeList = async () => push(list, 3);
export const writeMap = async () => seen.set('b', 2);
export const writeSet = async () => known.add(2);
export const writeProperty = async () => {
  stats.count += 1;
};
export const writeNested = async () => {
  const { days } = shared;
  days.monday = 3;
};
export const writeInCallback = async () => {
  [1].forEach((each) => list.push(each));
};
export const writeDate = async () => start.setUTCHours(1);
export const writeCaught = async () => {
  try {
    list.length = 0;
    return 'written';
  } catch {
    return 'nobody saw it';
  }
};
export const writeOnOnePath = async (size: number) => {
  if (size > 1) stats.count = size;
  return LIMIT;
};
