import * as z from 'zod';

export const STATUSES = ['open', 'closed'] as const;

export const Item = z.object({ size: z.int().min(0), status: z.enum(STATUSES), at: z.date().min(new Date('2026-01-01')) });
export const List = z.array(Item).max(3);
export const alias = { schemas: [List] };
