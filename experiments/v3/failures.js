/**
 * failures.js — V10: how and where held-out runs end.
 *
 * Milestone 1 promised "failure modes by termination cause, with examples at
 * junctions". This reads the V4 episode records (with the termination fields
 * runEpisode adds: end position, distance to the nearest junction, road
 * class) and compares where collisions happen with where road is:
 *
 *   - termination causes per controller;
 *   - the distance from each collision to the nearest junction (a node of
 *     degree >= 3) against the same distance for points every 5 m along every
 *     road of the network (the base rate if crashes were spread evenly);
 *     the ratio of the two shares within R metres is a relative risk, with a
 *     bootstrap interval that resamples test poses;
 *   - collisions per road class against the share of road length per class.
 *
 * Writes experiments/results_v3/v10_failures.json.
 * Usage:  node experiments/v3/failures.js
 */
const fs = require("fs");
const path = require("path");
const H = require("./harness");
const { mulberry32 } = require("../harness/rng");

const RESULTS = process.env.RESULTS_V3 || path.join(__dirname, "..", "results_v3"); // RESULTS_V3: another result folder
const STEP_M = 5; // spacing of the base-rate points along each road
const RADII_M = [15, 30]; // "at a junction": within 1.5 and 3 road widths of its centre
const ITER = 2000;
const SEED = 2026;

const t0 = Date.now();
const v4 = JSON.parse(fs.readFileSync(path.join(RESULTS, "v4_heldout.json"), "utf8"));
const withEnd = v4.records.filter((r) => r.end && Number.isFinite(r.end.junctionDistM));
if (!withEnd.length) {
  console.error("v4_heldout.json has no termination fields yet: re-run V4 (node experiments/v3/run.js --only=V4) first.");
  process.exit(1);
}

/* ---------------- Base rate: distance to a junction along every road ---------------- */
const env = H.makeEnv(SEED);
const g = env.world.graph;
const ppm = env.cfg.world.pixelsPerMeter;
const { degree } = H.nodeInfo(g);
const junctions = g.points.filter((p) => (degree.get(p) || 0) >= 3);

// A bucket grid over the junctions, so each lookup only scans nearby cells.
const CELL = 50 * ppm;
const grid = new Map();
const key = (cx, cy) => `${cx},${cy}`;
for (const j of junctions) {
  const k = key(Math.floor(j.x / CELL), Math.floor(j.y / CELL));
  if (!grid.has(k)) grid.set(k, []);
  grid.get(k).push(j);
}
function nearestJunctionM(x, y) {
  const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
  let best = Infinity;
  for (let r = 0; r < 60; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue; // ring r only
        for (const j of grid.get(key(cx + dx, cy + dy)) || []) best = Math.min(best, Math.hypot(j.x - x, j.y - y));
      }
    }
    if (best <= r * CELL) break; // nothing in a farther ring can be closer
  }
  return best / ppm;
}

const baseDist = [];
const kmByClass = {};
for (const seg of g.segments) {
  const len = Math.hypot(seg.p2.x - seg.p1.x, seg.p2.y - seg.p1.y);
  const cls = seg.highway || "unknown";
  kmByClass[cls] = (kmByClass[cls] || 0) + len / ppm / 1000;
  const n = Math.max(1, Math.round(len / (STEP_M * ppm)));
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    baseDist.push(nearestJunctionM(seg.p1.x + t * (seg.p2.x - seg.p1.x), seg.p1.y + t * (seg.p2.y - seg.p1.y)));
  }
}
const totalKm = Object.values(kmByClass).reduce((a, b) => a + b, 0);
const share = (arr, r) => arr.filter((d) => d <= r).length / arr.length;
const baseWithin = Object.fromEntries(RADII_M.map((r) => [r, +share(baseDist, r).toFixed(4)]));
const quantiles = (arr, qs) => {
  const s = [...arr].sort((a, b) => a - b);
  return qs.map((q) => +s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(1));
};
const QS = [0.1, 0.25, 0.5, 0.75, 0.9];

/* ---------------- Per controller ---------------- */
const arms = [...new Set(v4.records.map((r) => r.arm))];
const out = {};
for (const arm of arms) {
  const recs = v4.records.filter((r) => r.arm === arm);
  const causes = {};
  for (const r of recs) causes[r.cause] = (causes[r.cause] || 0) + 1;
  const crashes = recs.filter((r) => r.cause === "collision" && r.end && Number.isFinite(r.end.junctionDistM));
  const entry = { episodes: recs.length, causes, collisions: crashes.length };

  if (crashes.length) {
    // Resample test poses (all of a pose's runs move together).
    const poses = [...new Set(recs.map((r) => r.pose))];
    const byPose = new Map(poses.map((p) => [p, crashes.filter((r) => r.pose === p).map((r) => r.end.junctionDistM)]));
    const rng = mulberry32(SEED ^ (arm.length * 7919));
    const within = {};
    for (const R of RADII_M) {
      const point = share(crashes.map((r) => r.end.junctionDistM), R);
      const boots = [];
      for (let b = 0; b < ITER; b++) {
        let hit = 0, all = 0;
        for (let i = 0; i < poses.length; i++) {
          const ds = byPose.get(poses[Math.floor(rng() * poses.length)]);
          all += ds.length;
          hit += ds.filter((d) => d <= R).length;
        }
        if (all) boots.push(hit / all);
      }
      boots.sort((a, b) => a - b);
      const lo = boots[Math.floor(0.025 * boots.length)], hi = boots[Math.min(boots.length - 1, Math.floor(0.975 * boots.length))];
      within[R] = {
        share: +point.toFixed(4), lo: +lo.toFixed(4), hi: +hi.toFixed(4),
        relativeRisk: +(point / baseWithin[R]).toFixed(2), rrLo: +(lo / baseWithin[R]).toFixed(2), rrHi: +(hi / baseWithin[R]).toFixed(2),
      };
    }
    const q = quantiles(crashes.map((r) => r.end.junctionDistM), QS);
    entry.junction = { quantilesM: Object.fromEntries(QS.map((x, i) => [x, q[i]])), within };

    const byClass = {};
    for (const r of crashes) byClass[r.end.highway || "unknown"] = (byClass[r.end.highway || "unknown"] || 0) + 1;
    entry.byClass = Object.fromEntries(
      Object.entries(byClass).map(([cls, n]) => {
        const kmShare = (kmByClass[cls] || 0) / totalKm;
        return [cls, { collisions: n, share: +(n / crashes.length).toFixed(4), kmShare: +kmShare.toFixed(4), ratio: kmShare ? +(n / crashes.length / kmShare).toFixed(2) : null }];
      })
    );
  }
  out[arm] = entry;
}

const bq = quantiles(baseDist, QS);
const result = {
  meta: { wallSeconds: +((Date.now() - t0) / 1000).toFixed(2), source: "v4_heldout.json (episode records with termination fields)", seed: SEED, bootstrapIterations: ITER },
  baseRate: {
    rule: `points every ${STEP_M} m along every road segment of the network; distance to the nearest node of degree >= 3`,
    points: baseDist.length,
    junctions: junctions.length,
    withinM: baseWithin,
    quantilesM: Object.fromEntries(QS.map((x, i) => [x, bq[i]])),
    kmByClass: Object.fromEntries(Object.entries(kmByClass).map(([k, v]) => [k, +v.toFixed(3)])),
  },
  radiiM: RADII_M,
  arms: out,
};
fs.writeFileSync(path.join(RESULTS, "v10_failures.json"), JSON.stringify(result, null, 1) + "\n");

console.log(`Base rate: ${(100 * baseWithin[15]).toFixed(1)}% of road length within 15 m of a junction, ${(100 * baseWithin[30]).toFixed(1)}% within 30 m (${baseDist.length} points, ${junctions.length} junctions).`);
for (const [arm, e] of Object.entries(out)) {
  if (!e.junction) continue;
  const w = e.junction.within[15];
  console.log(`  ${arm.padEnd(30)} ${String(e.collisions).padStart(4)} crashes; within 15 m ${(100 * w.share).toFixed(0)}% [${(100 * w.lo).toFixed(0)}, ${(100 * w.hi).toFixed(0)}], RR ${w.relativeRisk} [${w.rrLo}, ${w.rrHi}]`);
}
console.log(`wrote ${path.relative(process.cwd(), path.join(RESULTS, "v10_failures.json"))} in ${result.meta.wallSeconds} s`);
