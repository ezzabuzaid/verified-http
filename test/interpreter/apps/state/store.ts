export const LIMIT = 5;
export let requests = 0;
export const list = [1, 2];
export const seen = new Map([['a', 1]]);
export const known = new Set([1]);
export const stats = { count: 0, days: { monday: 2 } };
export const start = new Date('2026-12-28');

export const bump = (): number => {
  requests += 1;
  return requests;
};

export const push = (into: number[], value: number): void => {
  into.push(value);
};

const counter = () => {
  let turns = 0;
  return () => {
    turns += 1;
    return turns;
  };
};
export const next = counter();
export const limitOf = () => ({ limit: LIMIT });
