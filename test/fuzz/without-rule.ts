import { registerHooks } from 'node:module';
import { rules } from './rules.ts';

// Loads the checker without one of its rules: `WITHOUT_RULE=<name> node --import ./test/fuzz/without-rule.ts test/fuzz/tables.ts`.
// Only the text that Node.js loads changes, and no file does.
const name = process.env['WITHOUT_RULE'] ?? '';
const rule = rules.get(name);
if (!rule) throw new TypeError(`WITHOUT_RULE names one of these rules: ${[...rules.keys()].join(', ')}`);
const { file, code, without } = rule;
const url = import.meta.resolve(`../../src/${file}`);

registerHooks({
  load: (loadedUrl, context, nextLoad) => {
    const loaded = nextLoad(loadedUrl, context);
    if (loadedUrl !== url) return loaded;
    const source = String(loaded.source);
    if (!source.includes(code)) throw new TypeError(`the code of the rule "${name}" does not stand in src/${file} any more`);
    return { ...loaded, source: source.replace(code, () => without) };
  },
});
