// GST is charged in whole paise; half a paisa rounds up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gst } from '../src/gst.js';

test('nothing to round', () => {
  assert.equal(gst(100, 18), 18);
});

test('less than half a paisa rounds down', () => {
  assert.equal(gst(10.25, 5), 0.51);
});

test('half a paisa rounds up at 5%', () => {
  assert.equal(gst(2.9, 5), 0.15);
  assert.equal(gst(20.7, 5), 1.04);
});

test('half a paisa rounds up at 18%', () => {
  assert.equal(gst(5.75, 18), 1.04);
});
