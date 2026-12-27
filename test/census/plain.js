// Code that the checker does not rewrite, because it is not a .ts file. Some snippets import it.
export const same = (a, b) => a === b;
export const above = (a, b) => a > b;
export const truthy = (a) => (a ? 'yes' : 'no');
export const kind = (a) => typeof a;
export const pick = (a, table) => table[a];
export const pass = (a) => a;
export const add = (a) => a + 1;
