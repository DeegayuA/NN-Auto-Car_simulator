/**
 * Incremental world geometry: updating a world with more (or less) map gives
 * the same road levels and borders as a fresh build, an unchanged map redoes
 * nothing, and adding a map square to a large world is fast.
 */
module.exports = {
   name: "incremental world geometry",
   async run(t) {
      const sim = t.loadSim({ seed: 5, bundles: ["kadawatha"] });
      // The vm's global object reaches builtins slowly; shadow the hot ones so timings match a browser.
      sim.eval("const Math = globalThis.Math, Map = globalThis.Map, Set = globalThis.Set, Array = globalThis.Array;");
      const cfg = sim.Config.defaults();
      const ppm = cfg.world.pixelsPerMeter;
      const K = sim.window.OSM_BUNDLES.kadawatha;
      const mapOf = (compact) => sim.OsmImporter.buildMapData(compact, { pixelsPerMeter: ppm });
      const keyOf = (s) => `${s.p1.x},${s.p1.y},${s.p2.x},${s.p2.y}`;

      // Kadawatha without the ways touching the 0.025° map square at its centre,
      // and without the bridge taking the Ragama-Kadawatha Road over the bypass (its approach drops to the ground).
      const T = sim.OsmImporter.TILE_DEG;
      const tile = sim.OsmImporter.tileOf(K.center.lat, K.center.lon);
      const inSquare = new Set();
      for (let i = 0; i < K.nodes.length; i += 3) {
         const lat = K.nodes[i + 1], lon = K.nodes[i + 2];
         if (lat >= tile.iy * T && lat <= (tile.iy + 1) * T && lon >= tile.ix * T && lon <= (tile.ix + 1) * T) inSquare.add(K.nodes[i]);
      }
      const cuts = [
         ["the centre square", { ...K, ways: K.ways.filter((w) => !w.nodes.some((id) => inSquare.has(id))) }],
         ["a bridge", { ...K, ways: K.ways.filter((w) => w.id !== 327700098) }],
      ];

      /**
       * Same levels and border pieces, border length within 0.5 % and identical LiDAR readings at 200 poses (half on the changed roads).
       * A union splits its outline where its input order says, so ways listed in another order compare surfaces, not pieces.
       */
      const same = (label, world, fresh, changed, comparePieces = true) => {
         const a = world.roadSegments, b = fresh.roadSegments;
         const levels = a.length === b.length && a.every((s, i) => s.level === b[i].level && keyOf(s) === keyOf(b[i]));
         t.assert(levels, `${label}: same segments and levels as a fresh build`, `${a.length} vs ${b.length}`);
         const pieces = (w) => w.roadBorders.map((s) => `${s.level}:${[s.p1.x, s.p1.y, s.p2.x, s.p2.y].map((v) => v.toFixed(3))}`).sort();
         const pa = pieces(world), pb = pieces(fresh);
         if (comparePieces) t.assert(pa.length === pb.length && pa.every((k, i) => k === pb[i]), `${label}: same border pieces as a fresh build`, `${pa.length} vs ${pb.length}`);
         const len = (w) => w.roadBorders.reduce((sum, s) => sum + Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y), 0);
         const la = len(world), lb = len(fresh);
         t.assert(Math.abs(la - lb) <= 0.005 * lb, `${label}: total border length within 0.5 %`, `${(la / ppm).toFixed(1)} vs ${(lb / ppm).toFixed(1)} m`);
         const lid = new sim.LidarArray({ rays: 5, spreadRad: Math.PI / 2, rangePx: 220 });
         let diff = 0;
         for (let i = 0; i < 200; i++) {
            const pool = i % 2 ? changed : b;
            const s = pool[(i * 7919) % pool.length], u = (i * 0.618034) % 1, heading = i * 2.399963;
            const x = s.p1.x + (s.p2.x - s.p1.x) * u, y = s.p1.y + (s.p2.y - s.p1.y) * u;
            lid.scan(x, y, heading, world.borderGrid, s.level);
            const r = Array.from(lid.readings);
            lid.scan(x, y, heading, fresh.borderGrid, s.level);
            for (let k = 0; k < r.length; k++) if (r[k] !== lid.readings[k]) diff++;
         }
         t.assert(diff === 0, `${label}: identical LiDAR readings at 200 poses`, `${diff} readings differ`);
      };

      // --- per-cell borders equal the union over the whole map -----------------
      {
         // A tilted 2.4 km street grid with a diagonal in every other block, on one level.
         const n = 25, step = 100 * ppm, cos = Math.cos(0.3), sin = Math.sin(0.3);
         const points = [];
         for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) points.push(new sim.GeoPoint(1234.5 + i * step * cos - j * step * sin, -987.6 + i * step * sin + j * step * cos));
         }
         const at = (i, j) => points[i * n + j];
         const segments = [];
         for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) {
               if (i + 1 < n) segments.push(new sim.LineSegment(at(i, j), at(i + 1, j)));
               if (j + 1 < n) segments.push(new sim.LineSegment(at(i, j), at(i, j + 1)));
               if (i + 1 < n && j + 1 < n && (i + j) % 2) segments.push(new sim.LineSegment(at(i, j), at(i + 1, j + 1)));
            }
         }
         for (const s of segments) Object.assign(s, { highway: "residential", level: 0 });
         const grid = sim.SimulationWorld.build({ graph: { points, segments }, buildings: [], areas: [], rails: [], labels: [], meta: {} }, cfg);
         t.assert(grid.levels.length === 1, "street grid stays on one level", grid.levels.length);
         const union = sim.GeoPolygon.union(segments.map((s) => new sim.GeoEnvelope(s, s.widthPx, 8).poly));
         for (const b of union) b.level = 0;
         const unionGrid = sim.SpatialGrid.fromSegments(union, 256);
         const len = (bs) => bs.reduce((sum, s) => sum + Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y), 0);
         t.log(`street grid: ${segments.length} segments, ${grid.roadBorders.length} border pieces in cells vs ${union.length} in one union`);
         t.approx(len(grid.roadBorders), len(union), 0.005 * len(union), "per-cell borders: total length within 0.5 % of one union over the whole map");
         const lid = new sim.LidarArray({ rays: 5, spreadRad: Math.PI / 2, rangePx: 220 });
         let diff = 0;
         for (let i = 0; i < 200; i++) {
            const s = segments[(i * 7919) % segments.length], u = (i * 0.618034) % 1, heading = i * 2.399963;
            const x = s.p1.x + (s.p2.x - s.p1.x) * u, y = s.p1.y + (s.p2.y - s.p1.y) * u;
            lid.scan(x, y, heading, grid.borderGrid, 0);
            const r = Array.from(lid.readings);
            lid.scan(x, y, heading, unionGrid, 0);
            for (let k = 0; k < r.length; k++) if (r[k] !== lid.readings[k]) diff++;
         }
         t.assert(diff === 0, "per-cell borders: identical LiDAR readings at 200 poses", `${diff} readings differ`);
      }

      // --- add a piece of map, remove it again, then change nothing ------------
      const full = sim.SimulationWorld.build(mapOf(K), cfg);
      let world = null;
      for (const [label, cut] of cuts) {
         world = sim.SimulationWorld.build(mapOf(cut), cfg);
         const before = new Set(world.roadSegments.map(keyOf));
         const changed = full.roadSegments.filter((s) => !before.has(keyOf(s)));
         let md = mapOf(K);
         let t0 = Date.now();
         world.update(md);
         t.log(`Kadawatha + ${label}: ${changed.length} more segments, update ${Date.now() - t0} ms`);
         same(`${label} added`, world, full, changed);
         md = mapOf(cut);
         t0 = Date.now();
         world.update(md);
         t.log(`${label} removed again: update ${Date.now() - t0} ms`);
         same(`${label} removed`, world, sim.SimulationWorld.build(mapOf(cut), cfg), changed);
      }
      const kept = new Set(world.roadBorders);
      const md = mapOf(cuts[1][1]);
      const t0 = Date.now();
      world.update(md);
      t.log(`same map again: update ${Date.now() - t0} ms`);
      t.assert(world.roadBorders.length === kept.size && world.roadBorders.every((s) => kept.has(s)), "an unchanged map recomputes no border");

      // --- the same map with its ways listed in another order -------------------
      {
         const reversed = { ...K, ways: K.ways.slice().reverse() };
         const w = sim.SimulationWorld.build(mapOf(K), cfg);
         w.update(mapOf(reversed));
         const fresh = sim.SimulationWorld.build(mapOf(reversed), cfg);
         same("ways reversed", w, fresh, fresh.roadSegments.filter((s) => s.level !== s.osmLevel), false);

         // A tertiary road crossing a residential and a primary road without junctions: the order
         // the crossings are met decides which roads are lifted.
         const crossings = (order) => {
            const P = [[0, 0], [100, 0], [30, -20], [30, 20], [40, -20], [40, 20]].map(([x, y]) => new sim.GeoPoint(x * ppm, y * ppm));
            const roads = { a: [0, 1, "tertiary"], b: [2, 3, "residential"], c: [4, 5, "primary"] };
            const segments = [...order].map((k) => Object.assign(new sim.LineSegment(P[roads[k][0]], P[roads[k][1]]), { highway: roads[k][2], level: 0 }));
            return { graph: { points: P, segments }, buildings: [], areas: [], rails: [], labels: [], meta: {} };
         };
         const moved = sim.SimulationWorld.build(crossings("abc"), cfg);
         moved.update(crossings("acb"));
         const crossed = sim.SimulationWorld.build(crossings("acb"), cfg);
         same("crossing roads listed in another order", moved, crossed, crossed.roadSegments, false);
      }

      // --- a bridge whose approach runs into the next geometry cell --------------
      {
         // A primary road bridges x 400-490 m; its approach from 510 m runs 8 m from a side road it never meets, across the 500 m cell edge.
         const road = (bridge) => {
            const P = [300, 400, 490, 510, 600].map((x) => new sim.GeoPoint(x * ppm, 100 * ppm));
            const Q = [520, 580].map((x) => new sim.GeoPoint(x * ppm, 108 * ppm));
            const seg = (p, q, highway, level) => Object.assign(new sim.LineSegment(p, q), { highway, level });
            const segments = [seg(P[0], P[1], "primary", 0), seg(P[2], P[3], "primary", 0), seg(P[3], P[4], "primary", 0), seg(Q[0], Q[1], "residential", 0)];
            if (bridge) segments.splice(1, 0, seg(P[1], P[2], "primary", 1));
            return { graph: { points: P.concat(Q), segments }, buildings: [], areas: [], rails: [], labels: [], meta: {} };
         };
         const w = sim.SimulationWorld.build(road(false), cfg);
         for (const bridge of [true, false]) {
            w.update(road(bridge));
            const approach = w.roadSegments.find((s) => s.p1.x === 510 * ppm);
            t.assert(approach.level === (bridge ? 1 : 0), `bridge ${bridge ? "added: its approach takes its level" : "removed: its approach shares the side road's surface"}`, approach.level);
            const fresh = sim.SimulationWorld.build(road(bridge), cfg);
            same(`bridge ${bridge ? "added" : "removed"} beyond the cell edge`, w, fresh, fresh.roadSegments.slice(-2));
         }
      }

      // --- speed: a 2.8 km square added to a 20k-segment world -----------------
      {
         const base = mapOf(K);
         const half = 1400 * ppm;
         // Four Kadawathas 5 km apart; the last one optionally without the 2.8 km square at its centre.
         const quad = (withSquare) => {
            const points = [], segments = [];
            for (let k = 0; k < 4; k++) {
               const dx = (k % 2) * 5000 * ppm, dy = Math.floor(k / 2) * 5000 * ppm;
               const copies = new Map();
               const pt = (p) => {
                  if (!copies.has(p)) {
                     copies.set(p, new sim.GeoPoint(p.x + dx, p.y + dy));
                     points.push(copies.get(p));
                  }
                  return copies.get(p);
               };
               for (const s of base.graph.segments) {
                  const mx = (s.p1.x + s.p2.x) / 2, my = (s.p1.y + s.p2.y) / 2;
                  if (!withSquare && k === 3 && Math.abs(mx) < half && Math.abs(my) < half) continue;
                  segments.push(Object.assign(new sim.LineSegment(pt(s.p1), pt(s.p2)), s, { p1: pt(s.p1), p2: pt(s.p2) }));
               }
            }
            return { graph: { points, segments }, buildings: [], areas: [], rails: [], labels: [], meta: {} };
         };
         const world = sim.SimulationWorld.build(quad(false), cfg);
         let best = Infinity, added = 0;
         for (let run = 0; run < 2; run++) {
            const md = quad(true);
            added = md.graph.segments.length - world.roadSegments.length;
            const t0 = Date.now();
            world.update(md);
            best = Math.min(best, Date.now() - t0);
            if (run === 0) world.update(quad(false));
         }
         t.log(`${world.roadSegments.length}-segment world: adding a 2.8 km square (${added} segments) took ${best} ms (best of 2)`);
         t.assert(world.roadSegments.length >= 20000 && best < 300, "adding a 2.8 km square of Kadawatha density to a 20k-segment world < 300 ms", `${best} ms`);
      }
   },
};
