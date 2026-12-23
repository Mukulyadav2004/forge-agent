// Never shown to the agent: every amount up to 5,000 rupees at every rate, against whole paise.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gst, RATES } from './src/gst.js';

test('every amount up to 5,000 rupees', () => {
  const wrong = [];
  for (const percent of Object.values(RATES)) {
    for (let paise = 0; paise <= 500_000; paise++) {
      if (gst(paise / 100, percent) !== Math.floor((paise * percent + 50) / 100) / 100) wrong.push(`${paise / 100} at ${percent}%`);
    }
  }
  assert.deepEqual([wrong.length, wrong.slice(0, 5)], [0, []]);
});
