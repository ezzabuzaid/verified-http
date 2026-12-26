/** The content of one table in a form that every database writes the same way. */
export interface TableImage {
  readonly nextId: number;
  /** Each row as its id and its stored values, in the order of the columns of the schema. */
  readonly rows: readonly (readonly [number, readonly (number | string)[]])[];
}

export type DatabaseImage = Readonly<Record<string, TableImage>>;

export function writeImage(image: DatabaseImage): string {
  return JSON.stringify(image);
}

export function readImage(snapshot: string): DatabaseImage {
  const image: DatabaseImage = JSON.parse(snapshot);
  return image;
}
