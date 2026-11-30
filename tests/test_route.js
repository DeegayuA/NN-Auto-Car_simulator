/**
 * World, route fields, vehicle, episode rules, baselines and the autopilot on
 * the bundled Kadawatha extract, with the Milestone 1 defaults.
 */
module.exports = {
   name: "world, route, vehicle, task",
   async run(t) {
      const sim = t.loadSim({ seed: 3, bundles: ["kadawatha"] });
      const cfg = sim.Config.defaults();
      const mapData = sim.OsmImporter.buildMapData(sim.window.OSM_BUNDLES.kadawatha, { pixelsPerMeter: cfg.world.pixelsPerMeter });

      let t0 = Date.now();
      const world = sim.SimulationWorld.build(mapData, cfg);
      const buildMs = Date.now() - t0;
      t.log(`Kadawatha world: ${world.roadSegments.length} segments, ${world.roadBorders.length} border pieces, built in ${buildMs} ms`);
      t.assert(buildMs < 4000 && world.roadBorders.length > 0, "world builds < 4 s with road borders");
      t.assert(world.roadSegments.every((s) => s.widthPx === 100), "uniform 100 px road width by default (Milestone 1)");

      // --- unjoined roads never share a surface ----------------------------------------
      {
        const segs = world.roadSegments, ppm = world.ppm;
        const at = new Map();
        for (const s of segs) for (const p of [s.p1, s.p2]) (at.get(p) || at.set(p, []).get(p)).push(s);
        const around = (s, reach, keep = () => true) => {
          const seen = new Set([s]);
          const q = [[s.p1, 0], [s.p2, 0]];
          for (let i = 0; i < q.length; i++) {
            const [p, d] = q[i];
            for (const t of at.get(p)) {
              if (seen.has(t) || !keep(t)) continue;
              seen.add(t);
              if (d + t.length() < reach) q.push([t.p1 === p ? t.p2 : t.p1, d + t.length()]);
            }
          }
          return seen;
        };
        const dsq = (p, a, b) => {
          const dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy;
          const u = l ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l)) : 0;
          return (p.x - a.x - u * dx) ** 2 + (p.y - a.y - u * dy) ** 2;
        };
        const gap = (a, b) => (sim.calculateIntersection(a.p1, a.p2, b.p1, b.p2) ? 0 : Math.sqrt(Math.min(dsq(a.p1, b.p1, b.p2), dsq(a.p2, b.p1, b.p2), dsq(b.p1, a.p1, a.p2), dsq(b.p2, a.p1, a.p2))));
        // Roads of the same class within 150 m of s: its own road, where a bridge or tunnel would have s as its approach.
        const ownRoad = (s) => [...around(s, 150 * ppm, (u) => u.highway === s.highway)];
        const approach = (s) => ownRoad(s).some((u) => u.osmLevel !== 0 && u.osmLevel !== s.level);
        const grid = sim.SpatialGrid.fromSegments(segs, 64 * ppm);
        let overlaps = 0, sideBySide = 0;
        for (const a of segs) {
          const r = a.widthPx;
          for (const b of grid.query(Math.min(a.p1.x, a.p2.x) - r, Math.min(a.p1.y, a.p2.y) - r, Math.max(a.p1.x, a.p2.x) + r, Math.max(a.p1.y, a.p2.y) + r)) {
            if (b === a || b.level !== a.level || gap(a, b) >= (a.widthPx + b.widthPx) / 2 - 0.5 * ppm || around(a, 60 * ppm).has(b)) continue;
            if (gap(a, b) === 0 || approach(a) !== approach(b)) overlaps++;
            else sideBySide++;
          }
        }
        t.log(`surfaces: ${world.separated} segments off their mapped level; unjoined pairs sharing a surface: ${(overlaps + sideBySide) / 2}`);
        // Crossing, overlapping or side by side (a dual carriageway's median): a car can't drive from one onto the other.
        t.assert(overlaps + sideBySide === 0, "unjoined roads never share a road surface (crossings, bridge approaches, dual carriageways)", (overlaps + sideBySide) / 2);
        // A bridge approach takes its bridge's level.
        const approaches = segs.filter((s) => s.osmLevel === 0 && s.level !== 0 && ownRoad(s).some((u) => u.osmLevel === s.level));
        t.assert(approaches.length > 0, "bridge approaches take their bridge's level", approaches.length);
      }

      // --- bridges: roads on different levels cross without meeting --------------
      {
        const segs = world.roadSegments;
        const upper = segs.filter((s) => (s.level || 0) > 0);
        let crossing = null;
        for (const b of upper) {
          for (const g of segs) {
            if ((g.level || 0) !== 0 || [g.p1, g.p2].some((p) => p === b.p1 || p === b.p2)) continue;
            const hit = sim.calculateIntersection(b.p1, b.p2, g.p1, g.p2);
            // A long bridge crossed near its middle: on short ones the ramps reach the road below.
            const len = Math.hypot(b.p2.x - b.p1.x, b.p2.y - b.p1.y) / world.ppm;
            if (hit && len > 60 && hit.offset > 0.3 && hit.offset < 0.7) { crossing = { b, g, x: hit.x, y: hit.y }; break; }
          }
          if (crossing) break;
        }
        t.log(`bridges: ${upper.length} bridge segments, crossing found: ${!!crossing}`);
        t.assert(!!crossing, "Kadawatha has a bridge crossing a road");
        if (crossing) {
          const { b, g, x, y } = crossing;
          const along = Math.atan2(b.p2.y - b.p1.y, b.p2.x - b.p1.x);
          const lid = new sim.LidarArray({ rays: 1, spreadRad: 0, rangePx: 400 });
          lid.scan(x, y, along, world.borderGrid, 0);
          const ground = lid.hits[0] ? lid.hits[0].offset * 400 / world.ppm : Infinity;
          lid.scan(x, y, along, world.borderGrid, 1);
          const onBridge = lid.hits[0] ? lid.hits[0].offset * 400 / world.ppm : Infinity;
          t.log(`looking along the bridge from the crossing: ground car sees a kerb at ${ground.toFixed(1)} m, bridge car at ${onBridge.toFixed(1)} m`);
          t.assert(ground < 12 && onBridge > 12, "a car under a bridge meets its own road's kerb; a car on the bridge drives on", `${ground.toFixed(1)} / ${onBridge.toFixed(1)}`);
        }
      }

      // --- MinHeap -------------------------------------------------------
      const heap = new sim.MinHeap();
      for (let i = 0; i < 1000; i++) heap.push(i, Math.random());
      let prev = -Infinity, ordered = true;
      while (heap.size) {
         const { priority } = heap.pop();
         if (priority < prev) ordered = false;
         prev = priority;
      }
      t.assert(ordered, "MinHeap pops in priority order");

      // --- route fields --------------------------------------------------
      const task = new sim.DrivingTask(world, cfg);
      const path = task.route.pathFrom(task.startPose);
      let dec = true;
      for (let i = 1; i < path.length; i++) {
         if (task.route.distanceAt(path[i]).dist > task.route.distanceAt(path[i - 1]).dist + 1e-6) dec = false;
      }
      t.assert(path.length > 2 && dec, "distance to goal decreases along pathFrom(start)", path.length);
      const g = task.route.guidance(task.startPose, task.startPose.heading, 150);
      t.assert(Math.abs(g.angle) < 0.2, "guidance ≈ 0 at the start pose", g.angle);
      t.approx(task.fromStart.distanceAt(task.start).dist, 0, 1e-6, "explore field is 0 at the start node");
      const goalFromStart = task.fromStart.distanceAt(task.goal).dist;
      t.assert(goalFromStart <= cfg.world.maxRouteKm * 1000 * world.ppm + 1, "auto goal within the max route length", goalFromStart);

      const off = { x: world.bounds.maxX + 5000, y: world.bounds.maxY + 5000 };
      const ni = task.route.nearestNode(off, true);
      t.assert(ni >= 0 && Number.isFinite(task.route.dist[ni]), "nearestNode(far off-road, reachable) is reachable");

      // Forward vs reverse Dijkstra: equal when undirected, differ on a one-way edge.
      const { GeoPoint, LineSegment, NodeGraph, RouteField } = sim;
      const a = new GeoPoint(0, 0), b = new GeoPoint(100, 0), d = new GeoPoint(200, 0);
      const graph = new NodeGraph([a, b, d], [new LineSegment(a, b, true), new LineSegment(b, d, false)]);
      const fwd = new RouteField(graph, { respectOneWay: true });
      const rev = new RouteField(graph, { respectOneWay: true });
      fwd.setGoal(a, { forward: true });
      rev.setGoal(a);
      t.assert(fwd.dist[2] === 200 && rev.dist[2] === Infinity, "forward/reverse fields honour a one-way edge", `${fwd.dist[2]} / ${rev.dist[2]}`);
      const fwd2 = new RouteField(graph), rev2 = new RouteField(graph);
      fwd2.setGoal(a, { forward: true });
      rev2.setGoal(a);
      t.assert(fwd2.dist[2] === rev2.dist[2], "forward == reverse on an undirected graph");

      // --- fastest routes --------------------------------------------------
      // S to G: a short slow road (1 km at 20 km/h) or a long fast one (1.4 km at 100 km/h).
      {
         const S = new GeoPoint(0, 0), G = new GeoPoint(1000, 0), F1 = new GeoPoint(300, -400), F2 = new GeoPoint(700, -400);
         const road = (p, q, highway, speedLimitKmh) => Object.assign(new LineSegment(p, q), { highway, speedLimitKmh, level: 0 });
         const roads = () => [road(S, G, "residential", 20), road(S, F1, "trunk", 100), road(F1, F2, "trunk", 100), road(F2, G, "trunk", 100)];
         const two = new NodeGraph([S, G, F1, F2], roads());
         const fast = new RouteField(two), short = new RouteField(two), plain = new RouteField(two);
         fast.setGoal(G, { by: "time" });
         short.setGoal(G, { by: "distance" });
         plain.setGoal(G);
         const via = (f) => f.pathFrom(S).map((p) => `${p.x},${p.y}`).join(" ");
         t.assert(via(fast) === "0,0 300,-400 700,-400 1000,0" && via(short) === "0,0 1000,0", "by time the route takes the long fast road, by distance the short slow one", `${via(fast)} | ${via(short)}`);
         t.assert(fast.dist[0] === 1400 && short.dist[0] === 1000, "dist is px along the chosen route", `${fast.dist[0]} / ${short.dist[0]}`);
         t.approx(fast.time[0], 1400 / (100 / 3.6), 1e-9, "time is seconds along the fastest route (1 px = 1 m here)…");
         t.approx(short.time[0], 1000 / (20 / 3.6), 1e-9, "…and along the shortest");
         t.assert(plain.dist.every((v, i) => Object.is(v, short.dist[i])) && plain.prev.every((v, i) => v === short.prev[i]), "by distance is the default");
         // 100 m along the slow road from S, going back to S and the fast road is quicker.
         const p = { x: 100, y: 0 };
         t.assert(fast.distanceAt(p).dist === 1500 && short.distanceAt(p).dist === 900, "distanceAt follows the end the chosen route leaves by", `${fast.distanceAt(p).dist} / ${short.distanceAt(p).dist}`);
         // The fast road one-way towards S: a fastest route keeps to its direction, the shortest ignores one-way tags (Milestone 1).
         const backRoads = () => [road(S, G, "residential", 20), ...[[F1, S], [F2, F1], [G, F2]].map(([a, b]) => Object.assign(road(a, b, "trunk", 100), { oneWay: true }))];
         const back = new NodeGraph([S, G, F1, F2], backRoads());
         const fastBack = new RouteField(back);
         fastBack.setGoal(G, { by: "time" });
         t.assert(via(fastBack) === "0,0 1000,0", "a fastest route does not drive a one-way road against its direction", via(fastBack));
         t.assert(fastBack.distanceAt({ x: 500, y: -400 }).dist === 1700, "on a one-way road a fastest field counts the way ahead (1700), not back up the road", fastBack.distanceAt({ x: 500, y: -400 }).dist);

         // Destination legs: fastest with speed limits unless the shortest is asked for; the explore field always by distance.
         const legs = (worldCfg) => {
            const c = sim.Config.defaults();
            Object.assign(c.world, worldCfg);
            const w = sim.SimulationWorld.build({ graph: { points: [S, G, F1, F2], segments: roads() }, buildings: [], areas: [], rails: [], labels: [], meta: {} }, c);
            const tk = new sim.DrivingTask(w, c);
            tk.setStart(S);
            tk.setGoal(G);
            return `${Math.round(tk.legs[0].px)},${Math.round(tk.fromStart.dist[tk.fromStart.pointIndex.get(G)])}`;
         };
         const [byTime, byDistance, noLimits] = [{}, { routeBy: "distance" }, { speedLimits: false }].map(legs);
         t.assert(byTime === "1400,1000" && byDistance === "1000,1000" && noLimits === "1000,1000", "legs are fastest by default, shortest when asked or without speed limits; the explore field stays shortest", `${byTime} | ${byDistance} | ${noLimits}`);
         // An automatic destination (no setGoal) keeps Milestone 1's shortest route, so start
         // headings and route spawns, and with them the published experiments, do not change.
         const autoLeg = (worldCfg) => {
            const c = sim.Config.defaults();
            Object.assign(c.world, worldCfg);
            const w = sim.SimulationWorld.build({ graph: { points: [S, G, F1, F2], segments: roads() }, buildings: [], areas: [], rails: [], labels: [], meta: {} }, c);
            const tk = new sim.DrivingTask(w, c);
            tk.setStart(S);
            return `${Math.round(tk.legs[0].px)},${tk.startPose.heading.toFixed(6)}`;
         };
         t.assert(autoLeg({}) === autoLeg({ routeBy: "distance" }), "an automatic destination is routed as in Milestone 1, whatever routeBy says", `${autoLeg({})} | ${autoLeg({ routeBy: "distance" })}`);
      }

      // --- the Milestone 1 progress field is unchanged ---------------------------
      // fromStart against a plain distance-only Dijkstra over the same segments (both ways, as Milestone 1 ignores one-way tags).
      {
         const pts = world.graph.points, idx = new Map(pts.map((p, i) => [p, i]));
         const adj = pts.map(() => []);
         for (const s of world.graph.segments) {
            const u = idx.get(s.p1), v = idx.get(s.p2), len = Math.hypot(s.p1.x - s.p2.x, s.p1.y - s.p2.y);
            adj[u].push([v, len]);
            adj[v].push([u, len]);
         }
         const dist = new Float64Array(pts.length).fill(Infinity), s0 = idx.get(task.start);
         dist[s0] = 0;
         const heap = new sim.MinHeap();
         heap.push(s0, 0);
         while (heap.size) {
            const { item: v, priority: dv } = heap.pop();
            if (dv > dist[v]) continue;
            for (const [u, len] of adj[v]) {
               if (dv + len < dist[u]) {
                  dist[u] = dv + len;
                  heap.push(u, dist[u]);
               }
            }
         }
         const differ = [...dist.keys()].filter((i) => !Object.is(dist[i], task.fromStart.dist[i]));
         const sample = [1, 500, 2000, 4000].map((i) => `${(task.fromStart.dist[i] / world.ppm).toFixed(1)}`);
         t.log(`explore field at nodes 1, 500, 2000, 4000: ${sample.join(", ")} m from the start`);
         t.assert(differ.length === 0, `explore field (fromStart) bit-identical to a plain distance-only Dijkstra at all ${pts.length} nodes`, differ.length);
         const cd = JSON.parse(JSON.stringify(cfg));
         cd.world.routeBy = "distance";
         const shortest = new sim.DrivingTask(world, cd);
         t.assert(shortest.start === task.start && shortest.fromStart.dist.every((v, i) => Object.is(v, task.fromStart.dist[i])), "…and the same whichever way the legs are routed");

         // Fastest is never slower, shortest never longer, over the same roads: fastest legs keep to
         // one-way roads, so they are compared with a shortest that does too.
         const cl = JSON.parse(JSON.stringify(cd));
         cl.world.respectOneWay = true;
         const legalShortest = new sim.DrivingTask(world, cl);
         const allowed = new Set(); // "a>b": a car may drive from node a to node b
         for (const s of world.graph.segments) {
            allowed.add(`${idx.get(s.p1)}>${idx.get(s.p2)}`);
            if (!s.oneWay) allowed.add(`${idx.get(s.p2)}>${idx.get(s.p1)}`);
         }
         const wrongWayM = (tk) => {
            const { field } = tk.legs[0];
            let m = 0;
            for (let a = field.pointIndex.get(tk.start), b; a !== field.goalIndex && (b = field.prev[a]) >= 0; a = b) {
               if (!allowed.has(`${a}>${b}`)) m += Math.hypot(pts[a].x - pts[b].x, pts[a].y - pts[b].y) / world.ppm;
            }
            return m;
         };
         sim.setSeed(21);
         const rnd = sim.eval("Math.random"), fastest = new sim.DrivingTask(world, cfg);
         let sound = 0, longer = 0, wrong = 0;
         for (let k = 0; k < 40; k++) {
            const p = pts[Math.floor(rnd() * pts.length)], q = pts[Math.floor(rnd() * pts.length)];
            for (const tk of [fastest, legalShortest]) {
               tk.setStart(p);
               tk.setGoal(q);
            }
            const f = fastest.legs[0], s = legalShortest.legs[0];
            if (f.seconds <= s.seconds + 1e-9 && s.px <= f.px + 1e-9) sound++;
            if (f.px > s.px + world.ppm) longer++;
            wrong += wrongWayM(fastest);
         }
         t.assert(sound === 40 && longer > 0, "on 40 random Kadawatha trips the fastest leg is never slower and the shortest never longer", `${sound}/40, ${longer} fastest longer`);
         t.assert(wrong === 0, "…and no fastest leg drives the wrong way up a one-way road", `${wrong.toFixed(0)} m`);
         // A trip the A1 (trunk) makes faster: west of the junction to the east.
         const on = (tk) => {
            const path = tk.routeAhead(tk.startPose), m = {};
            for (let i = 1; i < path.length; i++) {
               const seg = tk.route.nearestSegment({ x: (path[i].x + path[i - 1].x) / 2, y: (path[i].y + path[i - 1].y) / 2 }).seg;
               m[seg.highway] = (m[seg.highway] || 0) + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y) / world.ppm;
            }
            return m;
         };
         for (const tk of [fastest, shortest]) {
            tk.setStart(mapData.project(6.98915, 79.94154));
            tk.setGoal(mapData.project(6.99547, 79.95701));
         }
         const [f, s] = [fastest, shortest].map((tk) => ({ km: tk.legs[0].px / world.ppm / 1000, min: tk.legs[0].seconds / 60, trunkM: on(tk).trunk || 0, wrongM: wrongWayM(tk) }));
         t.log(`A1 trip: fastest ${f.km.toFixed(2)} km, ${f.min.toFixed(1)} min (${f.trunkM.toFixed(0)} m on the A1, ${f.wrongM.toFixed(0)} m the wrong way); shortest ${s.km.toFixed(2)} km, ${s.min.toFixed(1)} min (${s.trunkM.toFixed(0)} m on it)`);
         t.assert(f.trunkM > 1000 && f.wrongM === 0 && s.trunkM < 100 && f.min < 0.8 * s.min && f.km > s.km, "on Kadawatha the fastest route takes the A1 on its own carriageway and saves over 20 % of the time; the shortest keeps to side roads");
      }

      t.assert(sim.fmtMinutes(0) === "0 min" && sim.fmtMinutes(0.2) === "1 min" && sim.fmtMinutes(75) === "1 h 15 min", "trip times read 0 min for a 0 m leg, at least 1 min otherwise");
      // The expressway planner reads one-way tags as the imported roads do (an untagged trunk_link is two-way).
      const ow = (tags, base) => JSON.stringify(sim.OsmImporter.oneWayOf(tags, base));
      t.assert(ow({ highway: "trunk_link" }, "trunk") === '{"oneWay":false,"reverse":false}' && ow({ highway: "motorway_link" }, "motorway") === '{"oneWay":true,"reverse":false}' && ow({ oneway: "-1" }, "residential") === '{"oneWay":true,"reverse":true}' && ow({ oneway: "no", junction: "roundabout" }, "primary") === '{"oneWay":false,"reverse":false}', "one-way tags: implied on motorways and roundabouts, -1 reversed, no overrides");

      // --- expressway detours (planExpressway) -------------------------------------
      // An expressway along 7°N, both carriageways one-way, with interchange A at 79.95°E (on eastbound,
      // off westbound) and B at 80.15°E (off eastbound, on westbound); the ramps' far ends meet local roads.
      {
         const nodes = [];
         const node = (id, lat, lon) => nodes.push(id, lat, lon);
         [79.9, 79.95, 80.05, 80.15, 80.2].forEach((lon, i) => node(1 + i, 7, lon)); // eastbound 1 → 5
         [80.2, 80.15, 80.05, 79.95, 79.9].forEach((lon, i) => node(11 + i, 6.9995, lon)); // westbound 11 → 15
         node(21, 7.01, 79.95); node(22, 7.01, 79.951); node(31, 6.99, 80.15); node(32, 6.99, 80.151);
         const way = (id, highway, ids, tags = {}) => ({ id, tags: { highway, ...tags }, nodes: ids });
         const skeleton = { nodes, ways: [way(1, "motorway", [1, 2, 3, 4, 5]), way(2, "motorway", [11, 12, 13, 14, 15]), way(3, "motorway_link", [21, 2]), way(4, "motorway_link", [14, 22]), way(5, "motorway_link", [4, 31]), way(6, "motorway_link", [32, 12])] };
         const at = (p) => `${p.lat},${p.lon}`;
         const east = sim.planExpressway(skeleton, { lat: 7.02, lon: 79.95 }, { lat: 6.98, lon: 80.15 });
         t.assert(east && at(east.entry) === "7.01,79.95" && at(east.exit) === "6.99,80.15" && east.path.length === 5, "a 22 km trip between the interchanges gets on at A's on-ramp and off at B's off-ramp", east && `${at(east.entry)} → ${at(east.exit)}, ${east.path.length} nodes`);
         t.log(east ? `expressway trip: ${(east.seconds / 60).toFixed(1)} min against ${(east.directSeconds / 60).toFixed(1)} min straight on local roads` : "no plan");
         const west = sim.planExpressway(skeleton, { lat: 6.98, lon: 80.15 }, { lat: 7.02, lon: 79.95 });
         t.assert(west && at(west.entry) === "6.99,80.151" && at(west.exit) === "7.01,79.951", "the way back uses the other carriageway's ramps (one-way respected)", west && `${at(west.entry)} → ${at(west.exit)}`);
         t.assert(sim.planExpressway(skeleton, { lat: 7.03, lon: 80.0 }, { lat: 7.03, lon: 80.03 }) === null, "a 3 km trip 5 km from the interchanges goes direct");
         // A trunk road can be joined anywhere: one at 7.05°N, short of reaching the expressway.
         [79.95, 80.0, 80.05, 80.1].forEach((lon, i) => node(41 + i, 7.05, lon));
         skeleton.ways.push(way(7, "trunk", [41, 42, 43, 44]));
         const trunk = sim.planExpressway(skeleton, { lat: 7.055, lon: 79.95 }, { lat: 7.055, lon: 80.1 });
         t.assert(trunk && at(trunk.entry) === "7.05,79.95" && at(trunk.exit) === "7.05,80.1", "along a trunk road a trip gets on and off at the trunk nodes nearest its ends", trunk && `${at(trunk.entry)} → ${at(trunk.exit)}`);
      }

      // The skeleton download: one request over the trip and a margin, snapped to map squares, cached.
      {
         const O = sim.OsmImporter, queries = [];
         sim.set("fetch", async (url, opts) => {
            queries.push(decodeURIComponent(String(opts.body).slice("data=".length)));
            const elements = [{ type: "node", id: 1, lat: 7.0, lon: 80.0 }, { type: "node", id: 2, lat: 7.0, lon: 80.01 }, { type: "way", id: 9, nodes: [1, 2], tags: { highway: "motorway", ref: "E02" } }];
            return { ok: true, json: async () => ({ elements }) };
         });
         const trip = [{ lat: 7.0021, lon: 79.9517 }, { lat: 6.841, lon: 79.965 }];
         const sk = await O.fetchSkeleton(trip, { marginM: 5000 });
         const box = /\(([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)\)/.exec(queries[0] || "");
         const [s, w, n, e] = box ? box.slice(1).map(Number) : [];
         const covers = box && s <= 6.841 - 5000 / 110574 && n >= 7.0021 + 5000 / 110574 && w <= 79.9517 - 0.045 && e >= 79.965 + 0.045;
         const snapped = box && [s, w, n, e].every((v) => Math.abs(v / O.TILE_DEG - Math.round(v / O.TILE_DEG)) < 1e-6);
         t.assert(/motorway\|motorway_link\|trunk\|trunk_link/.test(queries[0]) && !/primary|residential|building/.test(queries[0]) && covers && snapped, "one request for motorway, trunk and link ways over the trip and 5 km around it, snapped to map squares", box && box[0]);
         t.assert(sk.ways.length === 1 && sk.ways[0].tags.highway === "motorway", "…parsed into a compact extract");
         await O.fetchSkeleton([{ lat: 7.0025, lon: 79.952 }, { lat: 6.8415, lon: 79.9655 }], { marginM: 5000 });
         t.assert(queries.length === 1, "a trip over the same squares comes from the cache", queries.length);
      }

      // --- inputs & actuators -------------------------------------------
      t.assert(task.inputSize() === 5, "default input = 5 LiDAR beams (Milestone 1)");
      const { vehicle } = task.makeAgent();
      t.assert(vehicle.lidar.rays === 5 && Math.abs(vehicle.lidar.rangePx - 220) < 1e-9, "5 beams, 220 px range");
      t.assert(vehicle.params.width === 30 && vehicle.params.length === 50, "original 30 × 50 px car");
      vehicle.setControls(true, true, true, true);
      const c = vehicle.controls;
      t.assert(c.forward && !c.left && !c.right && !c.reverse, "left+right cancel, forward overrides reverse");
      vehicle.setAction(1);
      t.assert(c.forward && c.left && !c.right, "setAction maps DRIVE_ACTIONS flags");

      // Route input with speed: 5 beams, speed, then route sin, cos and the turn ahead.
      // A T-junction 100 m east of W: the road ends there, branching north and south.
      {
         const rc = sim.Config.defaults();
         Object.assign(rc.episode, { task: "destination" });
         Object.assign(rc.sensors, { guidance: "route", speed: true });
         const P = (x, y) => new sim.GeoPoint(x, y);
         const W = P(0, 0), J = P(1000, 0), N = P(1000, -1000), S = P(1000, 1000);
         const segments = [new sim.LineSegment(W, J), new sim.LineSegment(J, N), new sim.LineSegment(J, S)];
         for (const s of segments) Object.assign(s, { highway: "residential", level: 0 });
         const tee = sim.SimulationWorld.build({ graph: { points: [W, J, N, S], segments }, buildings: [], areas: [], rails: [], labels: [], meta: {} }, rc);
         const tk = new sim.DrivingTask(tee, rc);
         tk.setStart(W);
         const turnAt = (goal) => {
            tk.setGoal(goal);
            const { vehicle: v } = tk.makeAgent({ x: 700, y: 0, heading: 0 }); // 30 m before the junction, heading east
            return tk.buildInputs(v);
         };
         const right = turnAt(S), left = turnAt(N);
         t.assert(tk.inputSize() === 9 && right.length === 9 && tk.inputSpec().size === 9, "route input with speed: 5 + 1 + 3 = 9 inputs");
         t.assert(right[5] === 0 && Math.abs(right[6]) < 1e-6 && Math.abs(right[7] - 1) < 1e-6, "at rest on a straight: speed 0, route sin 0, cos 1", Array.from(right.slice(5)).join(" "));
         t.approx(right[8], 0.5, 1e-6, "turn ahead + 0.5 (90° right) where the route turns south (right when heading east)");
         t.approx(left[8], -0.5, 1e-6, "turn ahead − 0.5 (90° left) where the route turns north");

         // A route network saved before the turn input (5 beams, speed, sin, cos) keeps
         // what it learned, and the new input starts silent.
         const old = new sim.NeuralNetwork([8, 12, 10, 4], { hidden: "step" });
         for (const b of old.b) for (let j = 0; j < b.length; j++) b[j] = Math.random() - 0.5;
         old.meta = { head: "actuators4", inputSpec: { rays: 5, spreadDeg: 90, rangeM: 22, speed: true, guidance: "route", size: 8 } };
         const map = sim.inputMapping(old.meta.inputSpec, tk.inputSpec());
         const fit = sim.adaptNet(old, tk, "12,10", "step");
         const x = Array.from(right);
         const same = [0, 0.3, -0.7].every((turn) => {
            x[8] = turn;
            return Array.from(fit.forward(x)).every((v, i) => Math.abs(v - old.forward(x.slice(0, 8))[i]) < 1e-6);
         });
         t.assert(map.join() === "0,1,2,3,4,5,6,7,-1" && fit.sizes.join() === "9,12,10,4" && same, "a 2-input route network maps onto the 3-input layout: sin, cos kept, turn ahead silent", map.join());

         // Clearing a route switches the inputs off before the restart saves the network.
         const evo = new sim.EvolutionTrainer(tk, rc);
         evo.start();
         Object.assign(rc.sensors, { guidance: "none", speed: false });
         const spec = evo.brain().meta.inputSpec;
         t.assert(spec.size === 9 && spec.guidance === "route", "a saved network keeps the inputs it was built for when the settings change before the restart", JSON.stringify(spec));
      }

      // --- episode rules --------------------------------------------------
      const runUntil = (agent, policy, maxFrames = 20000) => {
         let f = 0, cause = null;
         while (!cause && f < maxFrames) {
            policy(agent.vehicle, f);
            agent.vehicle.step(world.borderGrid);
            cause = agent.tracker.update(f);
            f++;
         }
         return { cause, frames: f };
      };
      const crash = task.makeAgent({ ...task.startPose, heading: task.startPose.heading + Math.PI / 2 });
      t.assert(runUntil(crash, (v) => v.setControls(true, false, false, false)).cause === "collision", "driving across the road ends in 'collision'");
      const parked = task.makeAgent();
      t.assert(runUntil(parked, (v) => v.setControls(false, false, false, false)).cause === "stall", "a parked car ends in 'stall'");
      const idle = task.makeAgent();
      idle.tracker.human = true;
      t.assert(runUntil(idle, (v) => v.setControls(false, false, false, false), 600).cause === null, "a human driver idling is not ended");
      const humanCrash = task.makeAgent({ ...task.startPose, heading: task.startPose.heading + Math.PI / 2 });
      humanCrash.tracker.human = true;
      t.assert(runUntil(humanCrash, (v) => v.setControls(true, false, false, false)).cause === "collision", "a human driver still crashes");

      // Random starts ("New route" each generation): mid-road on a through road with room to drive.
      {
        const saved = { start: task.start, locked: task.startLocked };
        let good = 0;
        for (let k = 0; k < 20; k++) {
          task.randomizeStart();
          const segs = world.roadSegments.filter((s) => s.p1 === task.start || s.p2 === task.start);
          let reach = 0;
          for (const d of task.fromStart.dist) if (Number.isFinite(d) && d > reach) reach = d;
          if (segs.length === 2 && segs.every((s) => !s.oneWay && s.highway !== "living_street" && s.highway !== "service") && reach >= 2000 * world.ppm) good++;
        }
        task.setStart(saved.start);
        task.startLocked = saved.locked;
        t.assert(good === 20, "random starts avoid dead ends, lanes and one-way roads and leave ≥ 2 km of road", `${good}/20`);

        // The map grows (world.update keeps the world, brings new points) with a square east of the
        // centre, which shortens the roads from the start: cars drive on with their progress, and
        // random starts come from the new roads.
        const K = sim.window.OSM_BUNDLES.kadawatha, ppm = world.ppm;
        const sq = sim.OsmImporter.tileBox(sim.OsmImporter.tileOf(K.center.lat, K.center.lon + 0.02));
        const inSq = new Set();
        for (let i = 0; i < K.nodes.length; i += 3) if (K.nodes[i + 1] >= sq.s && K.nodes[i + 1] <= sq.n && K.nodes[i + 2] >= sq.w && K.nodes[i + 2] <= sq.e) inSq.add(K.nodes[i]);
        const build = (c) => sim.OsmImporter.buildMapData(c, { pixelsPerMeter: ppm });
        const grown = sim.SimulationWorld.build(build({ ...K, ways: K.ways.filter((w) => !w.nodes.some((id) => inSq.has(id))) }), cfg);
        const runs = ["explore", "destination"].map((kind) => {
          const gt = new sim.DrivingTask(grown, { ...cfg, episode: { ...cfg.episode, task: kind } });
          const ags = Array.from({ length: 10 }, () => gt.makeAgent(gt.spawn("anywhere")));
          const pilotG = new sim.Autopilot(gt);
          for (let f = 0; f < 300; f++) for (const a of ags) if (a.vehicle.alive) { a.vehicle.setAction(pilotG.act(a.vehicle)); a.vehicle.step(grown.borderGrid); a.tracker.update(f); }
          return { kind, gt, ags, before: ags.map((a) => a.tracker.progress), raw: ags.map((a) => gt.progressAt(a.vehicle, a.tracker)) };
        });
        const pool = new sim.DrivingTask(grown, cfg);
        pool.randomizeStart();
        grown.update(build(K));
        for (const { kind, gt, ags, before, raw } of runs) {
          gt.replaceWorld(grown, ags.map((a) => a.tracker));
          const now = ags.map((a) => gt.progressAt(a.vehicle, a.tracker));
          const moved = now.filter((p, i) => Math.abs(p - raw[i]) > 5 * ppm).length;
          const jump = Math.max(...ags.map((a, i) => Math.abs(now[i] - a.tracker.refProgress - before[i])));
          t.assert(moved > 0 && jump < 1e-6, `${kind}: the map grows under the cars and their progress carries on`, `${moved} cars measured anew, largest jump ${(jump / ppm).toFixed(1)} m`);
        }
        pool.replaceWorld(grown);
        pool.randomizeStart();
        t.assert(grown.graph.points.includes(pool.start) && Number.isFinite(pool.legs[0].px), "random starts after the map grew lie on the new roads", pool.legs[0].px);
      }
      // Sharp pedals so the flip-flop is not simply slow enough to count as a stall.
      cfg.vehicle.accelMps2 = 10;
      cfg.vehicle.brakeMps2 = 12;
      task.refreshParams();
      const osc = task.makeAgent();
      const oscCause = runUntil(osc, (v, f) => v.setControls(f % 40 < 20, false, false, f % 40 >= 20)).cause;
      t.assert(oscCause === "oscillation", "forward/back flip-flopping ends in 'oscillation'", oscCause);
      Object.assign(cfg.vehicle, sim.Config.defaults().vehicle);
      task.refreshParams();

      // Explore progress grows while the autopilot drives away from the start.
      const pilot = new sim.Autopilot(task);
      const explorer = task.makeAgent();
      for (let f = 0; f < 600 && explorer.vehicle.alive; f++) {
         explorer.vehicle.setAction(pilot.act(explorer.vehicle));
         explorer.vehicle.step(world.borderGrid);
         explorer.tracker.update(f);
      }
      t.assert(explorer.tracker.peakProgress > 50 * world.ppm, "explore progress grows along the road", (explorer.tracker.peakProgress / world.ppm).toFixed(1) + " m");

      // --- baselines ------------------------------------------------------
      for (const [name, Ctl] of [["FSM", sim.FsmController], ["PID", sim.PidController]]) {
         const ctl = new Ctl(cfg);
         const ag = task.makeAgent();
         const r = runUntil(ag, (v) => {
            const o = ctl.act(task.buildInputs(v));
            v.setControls(o.forward, o.left, o.right, o.reverse);
         }, 20 * 60);
         t.log(`${name} baseline: ${(ag.tracker.peakProgress / world.ppm).toFixed(0)} m, ended by ${r.cause}`);
         t.assert(ag.tracker.peakProgress > 20 * world.ppm, `${name} baseline drives on its own`, (ag.tracker.peakProgress / world.ppm).toFixed(0) + " m");
      }

      // --- autopilot on the destination task -----------------------------
      cfg.episode.task = "destination";
      cfg.episode.maxSeconds = 600; // routes up to 3 km at 40–50 km/h limits
      let ok = 0, frames = 0, lateral = 0, samples = 0;
      const causes = {};
      for (let e = 0; e < 30; e++) {
         const ag = task.makeAgent(task.spawn("route"));
         const r = runUntil(ag, (v) => {
            v.setAction(pilot.act(v));
            lateral += task.route.distanceAt(v).lateral;
            samples++;
         }, 600 * 60);
         causes[r.cause] = (causes[r.cause] || 0) + 1;
         if (r.cause === "goal") {
            ok++;
            frames += r.frames;
         }
      }
      t.log(`Autopilot: ${ok}/30 arrivals, mean ${(frames / Math.max(1, ok) / 60).toFixed(1)} s, mean offset ${(lateral / samples / world.ppm).toFixed(2)} m, causes ${JSON.stringify(causes)}`);
      t.assert(ok >= 24, "autopilot reaches the goal in ≥ 80 % of 30 route spawns", ok);

      // Left-lane driving (Sri Lanka): the lane offset must not push the car off at forks.
      {
        const side = cfg.world.drivingSide;
        cfg.world.drivingSide = "left";
        let arrived = 0;
        for (let e = 0; e < 20; e++) {
          const ag = task.makeAgent(task.spawn("route"));
          if (runUntil(ag, (v) => v.setAction(pilot.act(v)), 600 * 60).cause === "goal") arrived++;
        }
        cfg.world.drivingSide = side;
        t.log(`Autopilot in the left lane: ${arrived}/20 arrivals`);
        t.assert(arrived >= 16, "left-lane autopilot reaches the goal in ≥ 80 % of 20 route spawns", arrived);
      }

      // --- directions with stops ---------------------------------------------
      {
        const trip = new sim.DrivingTask(world, cfg);
        const ppm = world.ppm;
        // Two stops on the default route (the nodes a third and two thirds of the way), so no leg needs a U-turn.
        const path = trip.route.pathFrom(trip.startPose);
        const cum = [0];
        for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
        const at = (share) => path[cum.findIndex((c) => c >= share * cum[cum.length - 1])];
        const goal = { x: trip.goal.x, y: trip.goal.y, name: "Destination" };
        const stops = [at(1 / 3), at(2 / 3)].map((p, i) => ({ x: p.x, y: p.y, name: `Stop ${i + 1}` }));
        const direct = trip.legs[0].px;

        // Zero stops: one leg, progress as the single destination measured it (distance at the start − distance now).
        trip.setGoal(goal);
        const one = trip.legs[0];
        const probe = path.filter((_, i) => i % 7 === 0);
        t.assert(trip.legs.length === 1 && trip.stops.length === 0 && trip.route === one.field && one.before === 0 && one.name === "Destination",
          "a route without stops is one leg to the destination");
        t.assert(probe.every((p) => trip.progressAt(p) === one.px - trip.route.distanceAt(p).dist), "without stops, progress = route length − distance to the destination", probe.length);

        trip.setGoal(goal, stops);
        const legs = trip.legs;
        const total = legs.reduce((s, l) => s + l.px, 0);
        t.assert(legs.length === 3 && trip.stops.length === 2 && legs.map((l) => l.name).join() === "Stop 1,Stop 2,Destination", "two stops make three legs, named in order");
        t.assert(legs.every((l, k) => l.px > 0 && l.before === (k ? legs[k - 1].before + legs[k - 1].px : 0)), "each leg starts where the ones before end");
        // Leg fields share the explore field's indexes, never its results or each other's.
        const arrays = [trip.fromStart, ...legs.map((l) => l.field)].flatMap((f) => [f.dist, f.time, f.prev]);
        const stop1 = trip.fromStart.pointIndex.get(legs[0].target);
        t.assert(new Set(arrays.map((x) => x.buffer)).size === arrays.length && legs[0].field.dist[stop1] === 0 && legs[1].field.dist[stop1] > 0 && legs[0].field.by === "time",
          "each leg's field has its own dist, time and prev arrays, none shared with another leg or the explore field");
        t.approx(total / direct, 1, 1e-9, "stops on the route: the legs add up to the direct route");
        t.log(`route with 2 stops: legs ${legs.map((l) => (l.px / ppm).toFixed(0)).join(" + ")} m`);

        trip.replaceWorld(world);
        t.assert(trip.legs.length === 3 && trip.legs.every((l, k) => l.target === legs[k].target && l.name === legs[k].name && l.px === legs[k].px), "replaceWorld keeps the stops, the destination and their names");

        // The autopilot drives the whole route; progress never drops where a leg ends.
        const pilot2 = new sim.Autopilot(trip);
        const ag = trip.makeAgent(trip.spawn("start"));
        const legSeq = [0];
        let cause = null, f = 0, prev = ag.tracker.progress, worstAtStop = Infinity, worst = Infinity, lastSwitch = -9;
        while (!cause && f < 600 * 60) {
          ag.vehicle.setAction(pilot2.act(ag.vehicle));
          ag.vehicle.step(world.borderGrid);
          cause = ag.tracker.update(f);
          const d = ag.tracker.progress - prev;
          worst = Math.min(worst, d);
          if (f - lastSwitch <= 2) worstAtStop = Math.min(worstAtStop, d); // the frame of the switch and the two after
          if (ag.tracker.leg !== legSeq[legSeq.length - 1]) {
            legSeq.push(ag.tracker.leg);
            lastSwitch = f;
            worstAtStop = Math.min(worstAtStop, d);
          }
          prev = ag.tracker.progress;
          f++;
        }
        t.log(`autopilot through 2 stops: ${cause} after ${(f / 60).toFixed(1)} s, legs ${legSeq.join("→")}, ${(ag.tracker.peakProgress / ppm).toFixed(0)} of ${(total / ppm).toFixed(0)} m, smallest progress step ${(worst / ppm).toFixed(3)} m (at a stop ${(worstAtStop / ppm).toFixed(3)} m)`);
        t.assert(cause === "goal" && ag.tracker.success && legSeq.join() === "0,1,2", "the autopilot completes a two-stop route, stop by stop", `${cause} ${legSeq}`);
        t.assert(worstAtStop >= 0, "progress never jumps back at a stop", (worstAtStop / ppm).toFixed(3) + " m");
        t.approx(ag.tracker.peakProgress / ppm, total / ppm, cfg.world.goalRadiusM + 1, "progress at arrival = the route's length (less the goal radius)");

        // Stops anywhere on the network (0.3–1.5 km from the start): often the next leg leads back the way the car came.
        {
          const rnd = sim.eval("Math.random");
          sim.setSeed(5);
          const near = world.graph.points.filter((_, i) => trip.fromStart.dist[i] > 300 * ppm && trip.fromStart.dist[i] < 1500 * ppm);
          const pick = () => near[Math.floor(rnd() * near.length)];
          cfg.episode.maxSeconds = 900; // up to ~5 km
          let arrived = 0, turnedBack = 0, stopGain = Infinity;
          const ends = [];
          const progressOn = (l, v) => l.before + l.px - l.field.distanceAt(v, v.segHint).dist;
          for (let e = 0; e < 8; e++) {
            trip.setGoal(pick(), [pick(), pick()]);
            const a = trip.makeAgent(trip.spawn("start"));
            let c = null, fr = 0, back = false, stopAt = -Infinity;
            while (!c) {
              const leg = a.tracker.leg;
              a.vehicle.setAction(pilot2.act(a.vehicle));
              back ||= leg > 0 && !!a.vehicle.turnBack;
              a.vehicle.step(world.borderGrid);
              c = a.tracker.update(fr++);
              if (a.tracker.leg !== leg) {
                stopAt = fr;
                stopGain = Math.min(stopGain, progressOn(trip.legs[a.tracker.leg], a.vehicle) - progressOn(trip.legs[leg], a.vehicle));
              }
            }
            ends.push(c === "goal" ? "goal" : `${c} on leg ${a.tracker.leg}${fr - stopAt < 300 ? " at a stop" : ""}`);
            if (c === "goal") arrived++;
            if (back) turnedBack++;
          }
          cfg.episode.maxSeconds = 600;
          t.log(`autopilot on 8 routes through 2 random stops: ${arrived} arrivals, ${turnedBack} turned back after a stop; ${ends.join(", ")}; least progress gained on moving to the next leg ${(stopGain / ppm).toFixed(2)} m`);
          t.assert(arrived >= 6 && turnedBack > 0, "the autopilot completes ≥ 75 % of routes through random stops, turning back where a leg leads the way it came", `${arrived}/8, ${turnedBack} turned back`);
          t.assert(stopGain >= -1e-6, "at every stop, progress on the next leg ≥ progress on the last one, measured at the same spot", (stopGain / ppm).toFixed(3) + " m");
          trip.setGoal(goal, stops);
        }

        // Several cars on different legs: each follows its own leg, and drives exactly as it would alone.
        cfg.sensors.guidance = "route";
        const onLeg1 = { ...trip.legs[1].field.poseAt(trip.stops[0]), leg: 1 };
        const drive = (poses, frames) => {
          const ags = poses.map((p) => trip.makeAgent(p));
          const trace = ags.map(() => []);
          let framesApart = 0, inputsOwnLeg = true;
          for (let fr = 0; fr < frames; fr++) {
            ags.forEach((a, i) => {
              if (!a.vehicle.alive) return;
              const sin = trip.buildInputs(a.vehicle)[cfg.sensors.rays];
              const g = trip.legs[a.tracker.leg].field.guidance(a.vehicle, a.vehicle.heading, cfg.sensors.lookaheadM * ppm, trip.laneOffsetPx(), a.vehicle.segHint);
              if (Math.abs(sin - Math.sin(g.angle)) > 1e-6) inputsOwnLeg = false;
              a.vehicle.setAction(pilot2.act(a.vehicle));
              a.vehicle.step(world.borderGrid);
              a.tracker.update(fr);
              trace[i].push(`${a.vehicle.x},${a.vehicle.y},${a.tracker.leg},${a.tracker.progress}`);
            });
            if (new Set(ags.map((a) => a.tracker.leg)).size > 1) framesApart++;
          }
          return { trace, framesApart, inputsOwnLeg, legs: ags.map((a) => a.tracker.leg) };
        };
        const pair = drive([trip.spawn("start"), onLeg1], 3600);
        const soloA = drive([trip.spawn("start")], 3600).trace[0], soloB = drive([onLeg1], 3600).trace[0];
        cfg.sensors.guidance = sim.Config.defaults().sensors.guidance;
        t.log(`two cars for 60 s: on different legs for ${pair.framesApart} frames, ending on legs ${pair.legs.join(" and ")}`);
        t.assert(pair.framesApart > 0 && pair.inputsOwnLeg, "cars on different legs at once each get the route input of their own leg");
        t.assert(pair.trace[0].join() === soloA.join() && pair.trace[1].join() === soloB.join(), "cars on different legs drive exactly as they do alone");

        // A new route each generation never moves a start or route the user placed.
        {
          const mode = cfg.episode.goalMode;
          cfg.episode.goalMode = "both";
          const placed = () => [trip.start, ...trip.stops, trip.goal].map((p) => `${p.x},${p.y}`).join(" ");
          const free = new sim.DrivingTask(world, cfg);
          const before = placed(), freeBefore = `${free.start.x},${free.goal.x}`;
          trip.setStart(trip.start);
          const evo = new sim.EvolutionTrainer(trip, cfg), evoFree = new sim.EvolutionTrainer(free, cfg);
          evo.start();
          evoFree.start();
          for (let i = 0; i < 3; i++) {
            evo.command("nextGeneration");
            evoFree.command("nextGeneration");
          }
          cfg.episode.goalMode = mode;
          t.assert(placed() === before && trip.stops.length === 2, "a new start and destination each generation leave the user's route alone");
          t.assert(`${free.start.x},${free.goal.x}` !== freeBefore, "…and still move the automatic ones");
        }

        // Route spawns spread over every leg.
        const spawnLegs = new Set();
        for (let i = 0; i < 60; i++) spawnLegs.add(trip.spawn("route").leg);
        t.assert(spawnLegs.size === 3, "route spawns spread over all three legs", [...spawnLegs].join());

        // The pins and the route line through the stops, at street zoom and zoomed out to the world.
        const ctx = sim.document.createElement("canvas").getContext("2d");
        let drew = true;
        try {
          trip.draw(ctx, sim.getTheme("light"), { zoom: 0.5, showGoal: true, lead: ag.vehicle });
          trip.draw(ctx, sim.getTheme("dark"), { zoom: 2e-6, showGoal: true });
        } catch (err) {
          drew = err.message;
        }
        t.assert(drew === true, "draw() with stops runs", drew);
      }
      cfg.episode.task = "explore";
      cfg.episode.maxSeconds = sim.Config.defaults().episode.maxSeconds;

      // --- step cost --------------------------------------------------------
      // 100 cars for 10 s: inputs, move, episode rules (the driver itself not counted).
      const stepCost = (tk, drive) => {
         const agents = [];
         for (let i = 0; i < 100; i++) agents.push(tk.makeAgent(tk.spawn("route")));
         let ns = 0n, steps = 0;
         for (let f = 0; f < 600; f++) {
            for (const ag of agents) {
               if (!ag.vehicle.alive) continue;
               drive(ag.vehicle);
               const s0 = process.hrtime.bigint();
               tk.buildInputs(ag.vehicle);
               ag.vehicle.step(world.borderGrid);
               ag.tracker.update(f);
               ns += process.hrtime.bigint() - s0;
               steps++;
            }
         }
         return { us: Number(ns) / 1000 / Math.max(1, steps), steps, legs: new Set(agents.map((a) => a.tracker.leg)).size };
      };
      const plain = stepCost(task, (v) => v.setControls(true, false, false, false));
      t.log(`step cost: ${plain.us.toFixed(1)} µs per agent-step over ${plain.steps} steps`);
      t.assert(plain.us < 60, "agent step < 60 µs", plain.us);
      {
        // Destination with two stops and the route input, the autopilot keeping the cars on the road.
        cfg.episode.task = "destination";
        cfg.sensors.guidance = "route";
        const trip = new sim.DrivingTask(world, cfg);
        const path = trip.route.pathFrom(trip.startPose);
        trip.setGoal(trip.goal, [path[Math.floor(path.length / 3)], path[Math.floor((2 * path.length) / 3)]]);
        const pilot3 = new sim.Autopilot(trip);
        const legs = stepCost(trip, (v) => v.setAction(pilot3.act(v)));
        cfg.episode.task = "explore";
        cfg.sensors.guidance = sim.Config.defaults().sensors.guidance;
        t.log(`step cost, destination with 2 stops: ${legs.us.toFixed(1)} µs per agent-step over ${legs.steps} steps, cars on ${legs.legs} legs`);
        t.assert(legs.us < 60 && legs.legs > 1, "agent step on a route with stops < 60 µs", legs.us);
      }
   },
};
