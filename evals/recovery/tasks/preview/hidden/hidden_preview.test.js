// Never shown to the agent: more things a reader sees as one character, in other scripts too.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preview } from './src/preview.js';

const ONE_EACH = ['a', 'é', 'e\u0301', 'मी', '\u1112\u1161\u11ab', '1️⃣', '👩🏽‍💻', '🏳️‍🌈', '🇮🇳', '😀'];

test('each of these counts once', () => {
  const wrong = ONE_EACH.filter(one => preview(one.repeat(3), 2) !== `${one.repeat(2)}…` || preview(one.repeat(3), 3) !== one.repeat(3));
  assert.deepEqual(wrong, []);
});

test('plain text at every limit', () => {
  const text = 'See you at six';
  const wrong = Array.from({ length: 20 }, (_, index) => index + 1).filter(limit => preview(text, limit) !== (limit < text.length ? `${text.slice(0, limit)}…` : text));
  assert.deepEqual(wrong, []);
});
