// What a reader sees as one character counts as one, also when it is an emoji with a skin tone, a family or a flag.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preview } from '../src/preview.js';

test('a short message stays as it is', () => {
  assert.equal(preview('See you at six', 24), 'See you at six');
});

test('a long message is cut', () => {
  assert.equal(preview('See you at six', 7), 'See you…');
});

test('an emoji with a skin tone is one character', () => {
  assert.equal(preview('Hi 👋🏽 there', 4), 'Hi 👋🏽…');
});

test('a family is one character', () => {
  assert.equal(preview('👨‍👩‍👧 dinner?', 1), '👨‍👩‍👧…');
});

test('no dots when nothing was left out', () => {
  assert.equal(preview('🇮🇳🇮🇳', 2), '🇮🇳🇮🇳');
});
