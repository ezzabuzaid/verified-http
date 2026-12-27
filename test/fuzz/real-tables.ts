import { SqliteDatabase } from '../../src/store/sqlite-database.ts';
import { MODULE, schema } from '../interpreter/stores.ts';
import type { Random } from './random.ts';

/** What the tables hold before the request. */
interface World {
  readonly tasks: readonly { readonly total: number; readonly done: number }[];
  /** The size of each note. */
  readonly notes: readonly number[];
}

const AsyncFunction = (async () => undefined).constructor as new (...text: string[]) => (...values: unknown[]) => Promise<unknown>;

const TASKS = [
  [],
  [[0, 0]],
  [[5, 5]],
  [[1_000, 1_000]],
  [[1_000, 0]],
  [[5, 1], [0, 0]],
  [[1, 1], [7, 6], [3, 0]],
  [[1_000, 1_000], [2, 1]],
  [[10, 4], [10, 10]],
  [[0, 0], [0, 0], [0, 0]],
] as const;

const NOTES = [[], [1], [5, 700], [0, 0, 3]] as const;

const fixedWorlds: readonly World[] = TASKS.flatMap((tasks) => NOTES.map((notes) => ({ tasks: tasks.map(([total, done]) => ({ total, done })), notes })));

function randomWorld(random: Random): World {
  const tasks = Array.from({ length: random.whole(0, 3) }, () => {
    const total = random.pick([0, 1, 2, 3, 5, 1_000]);
    return { total, done: random.whole(0, Math.min(total, 5)) };
  });
  return { tasks, notes: [] };
}

/** Runs a handler as real JavaScript, once on each of many small SQLite databases. The tables of each keep the invariant before the request. */
export class RealTables {
  readonly #worlds: readonly World[];

  constructor(random: Random) {
    this.#worlds = [...fixedWorlds, ...Array.from({ length: 40 }, () => randomWorld(random))];
  }

  /** The first tables on which the handler breaks the invariant that no task has more done than its total. */
  async brokenOn(body: string): Promise<World | undefined> {
    const handler = new AsyncFunction('tasks', 'notes', 'c', `'use strict'; ${MODULE}\n${body}`);
    for (const world of this.#worlds) if (await this.#breaks(handler, world)) return world;
    return undefined;
  }

  async #breaks(handler: (...values: unknown[]) => Promise<unknown>, { tasks, notes }: World): Promise<boolean> {
    const database = new SqliteDatabase(schema);
    const before = database.begin();
    for (const task of tasks) await before.tables['tasks']?.insert(task);
    for (const size of notes) await before.tables['notes']?.insert({ size });
    before.commit();

    const request = database.begin();
    // The host undoes a request that fails or is answered with 5xx.
    const isUndone = await handler(request.tables['tasks'], request.tables['notes'], { env: request.tables }).then(
      (result) => typeof result === 'number' && result >= 500 && result < 600,
      () => true,
    );
    if (isUndone) return false;
    request.commit();
    return database.view()['tasks']?.every((task) => Number(task['done']) <= Number(task['total'])) === false;
  }
}
