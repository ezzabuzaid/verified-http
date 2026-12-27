import labelOf, { isLarge as large, LIMIT, noteOf, smallest } from './rules.ts';
import type { Item } from './rules.ts';
import text, { applePrice, first, others, second, total, type prices } from './prices.ts';
import * as shelf from './shelf.ts';

// Each handler gives what a file at the top of the app got from the files below it.
export const helper = async (size: number) => [labelOf(size), large(size), LIMIT, smallest];

export const computed = async () => [total, applePrice, others, first, second, text];

export async function star(size: number) {
  return [shelf.isLarge(size), shelf.total, shelf.first];
}

export const renamed = async (size: number) => [shelf.big(size), shelf.label(size), shelf.limit, shelf.last];

export const namespace = async () => {
  // The name `prices` of the shelf itself wins over the one that its star brings.
  const { apple }: typeof prices = shelf.prices.prices;
  return [apple, shelf.prices.total, shelf.prices.default];
};

export function plain(size: number) {
  return labelOf(size);
}

export const failing = async (item: Item) => noteOf(item);

export default async (size: number) => (await star(size)).length + (await renamed(size)).length;
