import assert from 'node:assert/strict';
import test from 'node:test';
import { runStart } from '../src/analyze.js';
import { mad, median, robustSigma, sum, theilSen } from '../src/stats.js';

test('median ignores missing values and handles even and odd counts', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([null, 5, NaN, 7]), 6);
  assert.ok(Number.isNaN(median([])));
});

test('sum skips missing values', () => {
  assert.equal(sum([1, null, 2, NaN]), 3);
});

test('mad is not pulled by one huge outlier, the standard deviation would be', () => {
  const clean = [10, 11, 9, 10, 12, 10, 11];
  const dirty = [...clean, 10000];
  assert.ok(Math.abs(mad(dirty) - mad(clean)) <= 0.5);
  assert.ok(robustSigma(dirty) < 3);
});

test('theilSen recovers an exact slope and shrugs off a spike', () => {
  const line = Array.from({ length: 10 }, (_, i) => [i, 2 * i + 1]);
  assert.equal(theilSen(line), 2);
  const spiked = line.map(([x, y]) => [x, x === 4 ? 500 : y]);
  assert.equal(theilSen(spiked), 2);
});

test('theilSen skips missing y values', () => {
  assert.equal(theilSen([[0, 0], [1, null], [2, 4], [3, 6]]), 2);
});

test('runStart finds where the unbroken run above the line began', () => {
  assert.equal(runStart([1, 1, 1, 9, 9, 9], 5), 3);
  assert.equal(runStart([1, 1, 1, 1], 5), -1);
});

test('runStart forgives one dip but not two, and a missing day does not break the run', () => {
  assert.equal(runStart([1, 9, 9, 2, 9, 9], 5), 1);
  assert.equal(runStart([1, 9, 2, 2, 9, 9], 5), 4);
  assert.equal(runStart([1, 9, 9, NaN, 9, 9], 5), 1);
});
