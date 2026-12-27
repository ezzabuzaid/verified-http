export * from './rules.ts';
export * from './prices.ts';
export * as prices from './prices.ts';
export { default as label, isLarge as big } from './rules.ts';

import { LIMIT } from './rules.ts';

export { LIMIT as limit };
export const last = LIMIT + 1;
