export const prices = { apple: 3, pear: 4, plum: 5 };

export let total = 0;
for (const price of Object.values(prices)) total += price;

function doubled(price: number): number {
  return price * 2;
}

export const { apple: applePrice, ...others } = prices;
export const [first = 0, second = doubled(first)] = [doubled(applePrice)];

export default 'a star does not pass this on';
