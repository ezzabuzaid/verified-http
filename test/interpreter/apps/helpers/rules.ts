export const LIMIT = 10;

export interface Item {
  readonly size: number;
  readonly note?: string;
}

type Label = 'large' | 'small';

export default function labelOf(size: number): Label {
  return size > LIMIT ? 'large' : 'small';
}

export const isLarge = (size: number): boolean => size > LIMIT;

const least = 3;
export { least as smallest };

export function noteOf(item: Item): string {
  return item.note!.trim();
}

export type { Label };
