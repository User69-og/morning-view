// Small statistics helpers. Everything here ignores values that are not finite numbers,
// so a missing p95 (null) never turns into a zero by accident.

const finite = (xs) => xs.filter((x) => Number.isFinite(x));

export function sum(xs) {
  let total = 0;
  for (const x of xs) if (Number.isFinite(x)) total += x;
  return total;
}

export function median(xs) {
  const a = finite(xs).sort((x, y) => x - y);
  if (!a.length) return NaN;
  const mid = a.length >> 1;
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

// Median absolute deviation. One bad day barely moves it, which is the point:
// a standard deviation would be stretched by the very outliers we are looking for.
export function mad(xs) {
  const m = median(xs);
  return median(finite(xs).map((x) => Math.abs(x - m)));
}

// MAD scaled so that it matches a standard deviation on normally distributed data.
export function robustSigma(xs) {
  return 1.4826 * mad(xs);
}

// Theil-Sen slope: the median of the slopes between every pair of points.
// Takes [x, y] pairs. It ignores pairs with a missing y and is not pulled around by a single spike.
// With at most about 14 points the n^2 pairs are trivial.
export function theilSen(pairs) {
  const slopes = [];
  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 1; j < pairs.length; j++) {
      const [x1, y1] = pairs[i];
      const [x2, y2] = pairs[j];
      if (Number.isFinite(y1) && Number.isFinite(y2) && x2 !== x1) slopes.push((y2 - y1) / (x2 - x1));
    }
  }
  return median(slopes);
}
