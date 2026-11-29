/**
 * stats.js — Small, dependency-free statistics layer.
 *
 * The comparisons in this project involve heavy-tailed, bounded and often
 * bimodal distributions (an agent either threads an intersection or dies at
 * it), so the reporting leans on rank-based and resampling methods rather than
 * on Gaussian assumptions:
 *
 *   - descriptive statistics with quartiles,
 *   - percentile bootstrap confidence intervals for the mean,
 *   - Mann-Whitney U (normal approximation with tie correction) for location,
 *   - Wilcoxon signed-rank and a paired bootstrap for arms driven on the same poses,
 *   - Cliff's delta for a non-parametric effect size,
 *   - Holm's step-down adjustment for families of tests.
 *
 * `node experiments/harness/stats.js` runs a small self-check.
 */

function quantile(sorted, q) {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function describe(values) {
  const s = [...values].filter(Number.isFinite).sort((a, b) => a - b);
  const n = s.length;
  if (!n) return { n: 0 };
  const mean = s.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1));
  return {
    n,
    mean,
    sd,
    se: sd / Math.sqrt(n),
    min: s[0],
    q1: quantile(s, 0.25),
    median: quantile(s, 0.5),
    q3: quantile(s, 0.75),
    max: s[n - 1],
  };
}

/** Percentile bootstrap CI for the mean. Deterministic given `rand`. */
function bootstrapCI(values, rand, iterations = 2000, alpha = 0.05) {
  const v = values.filter(Number.isFinite);
  if (v.length < 2) return { lo: NaN, hi: NaN };
  const means = new Array(iterations);
  for (let b = 0; b < iterations; b++) {
    let acc = 0;
    for (let i = 0; i < v.length; i++) acc += v[Math.floor(rand() * v.length)];
    means[b] = acc / v.length;
  }
  means.sort((a, b) => a - b);
  return { lo: quantile(means, alpha / 2), hi: quantile(means, 1 - alpha / 2) };
}

/** Standard normal CDF (Abramowitz & Stegun 26.2.17 rational approximation). */
function normalCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp((-z * z) / 2);
  const p =
    d *
    t *
    (0.31938153 +
      t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - p : p;
}

/**
 * Mann-Whitney U with tie-corrected normal approximation.
 * Returns U, z and the two-sided p-value.
 */
function mannWhitneyU(a, b) {
  const x = a.filter(Number.isFinite);
  const y = b.filter(Number.isFinite);
  const n1 = x.length;
  const n2 = y.length;
  if (!n1 || !n2) return { U: NaN, z: NaN, p: NaN, n1, n2 };

  const all = [...x.map((v) => ({ v, g: 0 })), ...y.map((v) => ({ v, g: 1 }))].sort(
    (p, q) => p.v - q.v
  );

  // Mid-ranks, with tie-group sizes recorded for the variance correction.
  const tieGroups = [];
  let i = 0;
  while (i < all.length) {
    let j = i;
    while (j + 1 < all.length && all[j + 1].v === all[i].v) j++;
    const rank = (i + j + 2) / 2;
    for (let k = i; k <= j; k++) all[k].rank = rank;
    if (j > i) tieGroups.push(j - i + 1);
    i = j + 1;
  }

  const r1 = all.filter((e) => e.g === 0).reduce((s, e) => s + e.rank, 0);
  const U1 = r1 - (n1 * (n1 + 1)) / 2;
  const U = Math.min(U1, n1 * n2 - U1);

  const N = n1 + n2;
  const meanU = (n1 * n2) / 2;
  const tieTerm = tieGroups.reduce((s, t) => s + (t ** 3 - t), 0);
  const varU = ((n1 * n2) / 12) * (N + 1 - tieTerm / (N * (N - 1)));
  if (varU <= 0) return { U, U1, z: 0, p: 1, n1, n2 };

  const z = (U1 - meanU) / Math.sqrt(varU);
  const p = 2 * (1 - normalCdf(Math.abs(z)));
  return { U, U1, z, p: Math.min(1, p), n1, n2 };
}

/** Cliff's delta: P(x>y) - P(x<y). |d| thresholds 0.147 / 0.33 / 0.474. */
function cliffsDelta(a, b) {
  const x = a.filter(Number.isFinite);
  const y = b.filter(Number.isFinite);
  if (!x.length || !y.length) return { delta: NaN, magnitude: "n/a" };
  let gt = 0;
  let lt = 0;
  for (const xi of x) {
    for (const yi of y) {
      if (xi > yi) gt++;
      else if (xi < yi) lt++;
    }
  }
  const delta = (gt - lt) / (x.length * y.length);
  const ad = Math.abs(delta);
  let magnitude = "negligible";
  if (ad >= 0.474) magnitude = "large";
  else if (ad >= 0.33) magnitude = "medium";
  else if (ad >= 0.147) magnitude = "small";
  return { delta, magnitude };
}

/**
 * Wilcoxon signed-rank test on paired differences: two-sided, normal
 * approximation without continuity correction (R's wilcox.test with
 * exact = FALSE, correct = FALSE). Zero differences are dropped (Wilcoxon's
 * rule) and tied |d| share mid-ranks, with the matching variance correction.
 * W is the rank sum of the positive differences (R's V); z > 0 leans positive.
 */
function wilcoxonSignedRank(diffs) {
  const d = diffs.filter((x) => Number.isFinite(x) && x !== 0);
  const n = d.length;
  if (!n) return { W: 0, z: 0, p: 1, n };
  const order = d.map((_, i) => i).sort((i, j) => Math.abs(d[i]) - Math.abs(d[j]));
  let W = 0;
  let tieTerm = 0;
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && Math.abs(d[order[j + 1]]) === Math.abs(d[order[i]])) j++;
    const rank = (i + j + 2) / 2;
    for (let k = i; k <= j; k++) if (d[order[k]] > 0) W += rank;
    tieTerm += (j - i + 1) ** 3 - (j - i + 1);
    i = j + 1;
  }
  // Positive for any n >= 1, even when every |d| ties.
  const variance = (n * (n + 1) * (2 * n + 1)) / 24 - tieTerm / 48;
  const z = (W - (n * (n + 1)) / 4) / Math.sqrt(variance);
  return { W, z, p: Math.min(1, 2 * (1 - normalCdf(Math.abs(z)))), n };
}

/**
 * Mean of the paired differences a[i] - b[i], with a percentile bootstrap CI
 * that resamples pairs. A pair with a missing side is dropped, not zeroed.
 */
function pairedBootstrapMeanDiff(a, b, iters, rng) {
  if (a.length !== b.length) throw new Error(`paired samples differ in length (${a.length} vs ${b.length})`);
  const d = a.map((x, i) => (Number.isFinite(x) && Number.isFinite(b[i]) ? x - b[i] : NaN)).filter(Number.isFinite);
  return { mean: d.length ? d.reduce((s, x) => s + x, 0) / d.length : NaN, ...bootstrapCI(d, rng, iters) };
}

/** Holm step-down adjustment of a list of p-values (same order). */
function holm(ps) {
  const order = ps.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]);
  const out = new Array(ps.length);
  let run = 0;
  order.forEach(([p, i], k) => {
    run = Math.max(run, Math.min(1, (ps.length - k) * p));
    out[i] = run;
  });
  return out;
}

module.exports = {
  describe, quantile, bootstrapCI, mannWhitneyU, cliffsDelta, normalCdf,
  wilcoxonSignedRank, pairedBootstrapMeanDiff, holm,
};

if (require.main === module) {
  const assert = require("assert");
  const { mulberry32 } = require("./rng");
  const near = (x, y) => Math.abs(x - y) < 1e-6;

  // Wikipedia's signed-rank example: one zero difference (dropped) and one tie
  // (the two 5s). R: wilcox.test(d, exact = FALSE, correct = FALSE) gives V = 27, p = 0.5936.
  const w = wilcoxonSignedRank([15, -7, 5, 20, 0, -9, 17, -12, 5, -10]);
  assert.strictEqual(w.n, 9);
  assert.strictEqual(w.W, 27);
  assert(near(w.z, 0.533582) && near(w.p, 0.593631), JSON.stringify(w));
  // All ten differences positive: W = 55, p = 0.00506; flipping every sign flips z only.
  const up = Array.from({ length: 10 }, (_, k) => k + 1);
  const w2 = wilcoxonSignedRank(up);
  const w3 = wilcoxonSignedRank(up.map((x) => -x));
  assert(w2.W === 55 && near(w2.z, 2.80306) && near(w2.p, 0.005062), JSON.stringify(w2));
  assert(w3.W === 0 && near(w3.z, -w2.z) && w3.p === w2.p, JSON.stringify(w3));
  assert.deepStrictEqual(wilcoxonSignedRank([0, 0, NaN]), { W: 0, z: 0, p: 1, n: 0 });

  // Constant differences give a point CI; the pair with a null side is dropped.
  assert.deepStrictEqual(pairedBootstrapMeanDiff([3, 4, 5, null], [1, 2, 3, 7], 200, mulberry32(1)), { mean: 2, lo: 2, hi: 2 });
  const pb = pairedBootstrapMeanDiff([5, 1, 4, 9, 2], [1, 1, 1, 1, 1], 2000, mulberry32(7));
  assert(pb.mean === 3.2 && pb.lo < pb.mean && pb.mean < pb.hi, JSON.stringify(pb));
  assert.throws(() => pairedBootstrapMeanDiff([1, 2], [1], 10, mulberry32(1)));

  assert.deepStrictEqual(holm([0.0625, 0.25, 0.125]), [0.1875, 0.25, 0.25]);
  console.log("stats self-check OK");
}
