/**
 * Foundations: math helpers, polygon containment, bbox-pruned union, SpatialGrid.
 */
module.exports = {
  name: "geometry & foundations",
  async run(t) {
    const sim = t.loadSim({ seed: 7 });
    const { GeoPoint, GeoPolygon, GeoEnvelope, LineSegment, SpatialGrid, NodeGraph } = sim;

    // --- math helpers ------------------------------------------------------
    t.approx(sim.wrapAngle(3 * Math.PI), Math.PI, 1e-9, "wrapAngle(3π) = π");
    t.approx(sim.wrapAngle(-3 * Math.PI / 2), Math.PI / 2, 1e-9, "wrapAngle(-3π/2) = π/2");
    t.assert(sim.clamp(5, 0, 3) === 3 && sim.clamp(-1, 0, 3) === 0, "clamp bounds");
    const r1 = sim.mulberry32(42), r2 = sim.mulberry32(42);
    t.assert(r1() === r2() && r1() === r2(), "mulberry32 deterministic");
    let s = 0, s2 = 0;
    const N = 20000;
    for (let i = 0; i < N; i++) {
      const g = sim.randomGaussian();
      s += g;
      s2 += g * g;
    }
    t.approx(s / N, 0, 0.05, "randomGaussian mean ≈ 0");
    t.approx(Math.sqrt(s2 / N), 1, 0.05, "randomGaussian std ≈ 1");

    // --- containsPoint with negative coordinates (legacy cast from -1000,-1000)
    const sq = new GeoPolygon([
      new GeoPoint(-2000, -2000),
      new GeoPoint(0, -2000),
      new GeoPoint(0, 0),
      new GeoPoint(-2000, 0),
    ]);
    t.assert(sq.containsPoint(new GeoPoint(-500, -500)), "containsPoint inside polygon that covers (-1000,-1000)");
    t.assert(!sq.containsPoint(new GeoPoint(500, 500)), "containsPoint outside");
    const bb = sq.bbox;
    t.assert(bb.minX === -2000 && bb.maxY === 0, "bbox cached values");

    // --- union: bbox-pruned result must equal the brute-force algorithm -----
    function randomGraphSegments(seed) {
      sim.setSeed(seed);
      const pts = [];
      for (let i = 0; i < 16; i++) pts.push(new GeoPoint(Math.round(Math.random() * 3000) - 1500, Math.round(Math.random() * 3000) - 1500));
      const segs = [];
      for (let i = 0; i < pts.length; i++) {
        const j = (i + 1 + Math.floor(Math.random() * 3)) % pts.length;
        segs.push(new LineSegment(pts[i], pts[j]));
        if (i % 3 === 0) segs.push(new LineSegment(pts[i], pts[(i + 5) % pts.length]));
      }
      return segs;
    }
    function bruteUnion(polys) {
      for (let i = 0; i < polys.length - 1; i++)
        for (let j = i + 1; j < polys.length; j++) GeoPolygon.break(polys[i], polys[j]);
      const kept = [];
      for (let i = 0; i < polys.length; i++)
        for (const seg of polys[i].segments) {
          let keep = true;
          for (let j = 0; j < polys.length; j++)
            if (i !== j && polys[j].containsSegment(seg)) {
              keep = false;
              break;
            }
          if (keep) kept.push(seg);
        }
      return kept;
    }
    const segs = randomGraphSegments(3);
    const fast = GeoPolygon.union(segs.map((sg) => new GeoEnvelope(sg, 120, 6).poly));
    const slow = bruteUnion(segs.map((sg) => new GeoEnvelope(sg, 120, 6).poly));
    const key = (sg) => `${sg.p1.x.toFixed(6)},${sg.p1.y.toFixed(6)}|${sg.p2.x.toFixed(6)},${sg.p2.y.toFixed(6)}`;
    t.assert(fast.length === slow.length && fast.length > 0, "union border count matches brute force", `${fast.length} vs ${slow.length}`);
    t.assert(fast.map(key).join(";") === slow.map(key).join(";"), "union borders identical to brute force");

    // --- union performance on a larger graph --------------------------------
    sim.setSeed(11);
    const big = [];
    let prev = new GeoPoint(0, 0);
    for (let i = 0; i < 600; i++) {
      const next = new GeoPoint(prev.x + (Math.random() - 0.5) * 400, prev.y + (Math.random() - 0.5) * 400);
      big.push(new LineSegment(prev, next));
      prev = next;
    }
    const t0 = Date.now();
    const bigBorders = GeoPolygon.union(big.map((sg) => new GeoEnvelope(sg, 90, 10).poly));
    const ms = Date.now() - t0;
    t.assert(bigBorders.length > 0 && ms < 4000, `union of 600 envelopes in ${ms} ms (< 4000)`);

    // --- SpatialGrid vs brute force ----------------------------------------
    const grid = new SpatialGrid(128);
    const lines = [];
    sim.setSeed(5);
    for (let i = 0; i < 400; i++) {
      const a = new GeoPoint(Math.random() * 4000 - 2000, Math.random() * 4000 - 2000);
      const b = new GeoPoint(a.x + (Math.random() - 0.5) * 300, a.y + (Math.random() - 0.5) * 300);
      const sg = new LineSegment(a, b);
      lines.push(sg);
      grid.insertSegment(sg);
    }
    let ok = true;
    for (let k = 0; k < 50; k++) {
      const q = { x: Math.random() * 4000 - 2000, y: Math.random() * 4000 - 2000 };
      const r = 50 + Math.random() * 300;
      const got = new Set(grid.queryRadius(q, r));
      for (const sg of lines) {
        const overlaps =
          Math.max(sg.p1.x, sg.p2.x) >= q.x - r &&
          Math.min(sg.p1.x, sg.p2.x) <= q.x + r &&
          Math.max(sg.p1.y, sg.p2.y) >= q.y - r &&
          Math.min(sg.p1.y, sg.p2.y) <= q.y + r;
        if (overlaps !== got.has(sg)) ok = false;
      }
      if (got.size !== new Set(grid.queryRadius(q, r)).size) ok = false;
    }
    t.assert(ok, "SpatialGrid.queryRadius returns exactly the bbox-overlapping segments");
    t.assert(grid.size === 400, "SpatialGrid.size counts items");

    // --- NodeGraph.load keeps shared point identity -----------------------
    const g = NodeGraph.load({
      points: [{ x: 0, y: 0, id: 1 }, { x: 10, y: 0, id: 2 }, { x: 10, y: 10, id: 3 }],
      segments: [
        { p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, oneWay: false, highway: "primary" },
        { p1: { x: 10, y: 0 }, p2: { x: 10, y: 10 }, oneWay: true },
      ],
    });
    t.assert(g.segments[0].p2 === g.segments[1].p1 && g.points[1] === g.segments[0].p2, "NodeGraph.load shares point objects");
    t.assert(g.points[0].id === 1 && g.segments[0].highway === "primary" && g.segments[1].oneWay === true, "NodeGraph.load keeps ids and segment attributes");
  },
};
