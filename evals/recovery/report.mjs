// The tables of RESULTS.md, from recorded runs (results.json files):
//   pnpm run eval:report evals/recovery/results/*.json
import { readFileSync } from 'node:fs';
import { byTask, needed, table, trust } from './measure.mjs';

const rows = process.argv.slice(2).flatMap(file => JSON.parse(readFileSync(file, 'utf8')));
if (!rows.length) throw new Error('Pass one or more results files, for example evals/recovery/results/2026-12-24.json');
for (const model of new Set(rows.map(row => row.model))) {
  const own = rows.filter(row => row.model === model);
  console.log([`### ${model}, ${own.length} runs`, table(own), byTask(own), needed(own), trust(own)].filter(Boolean).join('\n\n') + '\n');
}
