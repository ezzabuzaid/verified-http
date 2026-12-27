import { squares } from './squares.ts';

let sum = 0;
for (let index = 0; index < squares.length; index += 1) sum += squares[index] ?? 0;

const factorial = (n: number): number => (n < 2 ? 1 : n * factorial(n - 1));

export const result = async () => [sum, squares.length, factorialOfFive];

const factorialOfFive = factorial(5);
