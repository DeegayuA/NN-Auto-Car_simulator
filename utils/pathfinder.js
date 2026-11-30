/**
 * pathfinder.js — Binary-heap Dijkstra and distance/guidance fields over the road graph.
 *
 * RouteField holds road-network distances to a goal (guidance, destination task)
 * or from a source (Milestone 1 progress along the network from the start node).
 * A field can rank routes by distance (shortest) or by travel time at the speed
 * limits (fastest); either way it measures distances along the route it chose.
 * planExpressway decides whether a trip should load the roads of an expressway
 * detour before the fastest route over the loaded roads is known.
 */

class MinHeap {
   constructor() {
      this.data = [];
   }

   push(item, priority) {
      this.data.push({ item, priority });
      this.#up(this.data.length - 1);
   }

   pop() {
      if (this.data.length === 0) return null;
      const top = this.data[0];
      const bottom = this.data.pop();
      if (this.data.length > 0) {
         this.data[0] = bottom;
         this.#down(0);
      }
      return top;
   }

   get size() {
      return this.data.length;
   }

   #up(i) {
      while (i > 0) {
         const p = (i - 1) >> 1;
         if (this.data[i].priority < this.data[p].priority) {
            const tmp = this.data[i];
            this.data[i] = this.data[p];
            this.data[p] = tmp;
            i = p;
         } else break;
      }
   }

   #down(i) {
      const len = this.data.length;
      while ((i << 1) + 1 < len) {
         let left = (i << 1) + 1;
         let right = left + 1;
         let best = i;
         if (this.data[left].priority < this.data[best].priority) best = left;
         if (right < len && this.data[right].priority < this.data[best].priority) best = right;
         if (best !== i) {
            const tmp = this.data[i];
            this.data[i] = this.data[best];
            this.data[best] = tmp;
            i = best;
         } else break;
      }
   }
}

/** Last nearestSegment answer per car: a car asks again from the same spot for its route input and the turn ahead. */
const NEAREST_MEMO = new WeakMap();

/**
 * Seconds to drive a road segment at its speed limit: OSM maxspeed as the map
 * import set it, else its class's default (50 km/h for an unknown class).
 * @param ppm {number} pixels per metre
 */
function segSeconds(seg, ppm = 1) {
   const kmh = seg.speedLimitKmh || (typeof ROAD_CLASSES !== "undefined" && ROAD_CLASSES[seg.highway]?.speedKmh) || 50;
   return seg.length() / ppm / (kmh / 3.6);
}

class RouteField {
   /**
    * @param graph {NodeGraph}
    * @param opts {{ respectOneWay?: boolean, ppm?: number }} ppm (pixels per metre) puts travel times in seconds
    */
   constructor(graph, { respectOneWay = false, ppm = 1 } = {}) {
      this.graph = graph;
      this.respectOneWay = respectOneWay;
      this.ppm = ppm;
      this.goal = null;
      this.goalIndex = -1;
      this.by = "distance"; // what setGoal ranked routes by
      this.dist = new Float64Array(graph.points.length); // px along the chosen route
      this.time = new Float64Array(graph.points.length); // s along the same route, at the speed limits
      this.prev = new Int32Array(graph.points.length);
      this.dist.fill(Infinity);
      this.time.fill(Infinity);
      this.prev.fill(-1);

      // Index points for O(1) index lookups
      this.pointIndex = new Map(graph.points.map((p, i) => [p, i]));

      // Spatial index for fast segment queries
      this.segmentGrid = new SpatialGrid(256);
      this.graph.segments.forEach((seg, i) => {
         const minX = Math.min(seg.p1.x, seg.p2.x);
         const maxX = Math.max(seg.p1.x, seg.p2.x);
         const minY = Math.min(seg.p1.y, seg.p2.y);
         const maxY = Math.max(seg.p1.y, seg.p2.y);
         this.segmentGrid.insert(i, minX, minY, maxX, maxY);
      });

      // Spatial index for fast point queries
      this.pointGrid = new SpatialGrid(256);
      this.graph.points.forEach((p, i) => {
         this.pointGrid.insert(i, p.x, p.y, p.x, p.y);
      });

      // Adjacency in both senses. forwardAdj[u] lists v when a car may drive
      // u -> v; reverseAdj[v] lists u for the same edge (used to measure
      // distances TO a point).
      this.forwardAdj = new Map();
      this.reverseAdj = new Map();
      for (let i = 0; i < graph.points.length; i++) {
         this.forwardAdj.set(i, []);
         this.reverseAdj.set(i, []);
      }

      this.graph.segments.forEach((seg) => {
         const u = this.pointIndex.get(seg.p1);
         const v = this.pointIndex.get(seg.p2);
         if (u === undefined || v === undefined) return;
         const len = calcDist(seg.p1, seg.p2);
         const time = segSeconds(seg, ppm);
         this.forwardAdj.get(u).push({ target: v, weight: len, time, against: false });
         this.reverseAdj.get(v).push({ target: u, weight: len, time, against: false });
         if (!(this.respectOneWay && seg.oneWay)) {
            // against: the wrong way up a one-way road, which only a fastest route refuses
            const against = !!seg.oneWay;
            this.forwardAdj.get(v).push({ target: u, weight: len, time, against });
            this.reverseAdj.get(u).push({ target: v, weight: len, time, against });
         }
      });
      this.forward = false;
      this.stickyPx = 60; // DrivingTask sets 6 m in pixels
   }

   /**
    * Dijkstra from the node nearest to `point`.
    * Default: dist[i] = road distance from node i TO the point (next[] steps
    * toward it). forward: true gives distances FROM the point instead (the
    * Milestone 1 progress field measured from the start node).
    * by: 'time' picks the fastest route at the speed limits instead of the
    * shortest, and like a satnav it keeps to the direction of one-way roads
    * even when respectOneWay is off; dist still holds px along it, so
    * progress keeps its metres.
    * time[i] holds the seconds along the chosen route either way (ETAs).
    * @param point {{x, y}}
    * @param opts {{ forward?: boolean, by?: 'distance'|'time' }}
    * @returns {number} node index
    */
   setGoal(point, { forward = false, by = "distance" } = {}) {
      this.goal = point;
      this.forward = forward;
      this.by = by;
      const gIdx = this.nearestNode(point, false);
      this.goalIndex = gIdx;
      if (gIdx < 0) return -1;

      const dist = this.dist, time = this.time;
      dist.fill(Infinity);
      time.fill(Infinity);
      this.prev.fill(-1);
      dist[gIdx] = 0;
      time[gIdx] = 0;
      const fastest = by === "time";
      const rank = fastest ? time : dist; // what the search minimises

      const adj = forward ? this.forwardAdj : this.reverseAdj;
      const heap = new MinHeap();
      heap.push(gIdx, 0);

      while (heap.size > 0) {
         const { item: v, priority: d } = heap.pop();
         if (d > rank[v]) continue;

         const edges = adj.get(v);
         for (let i = 0; i < edges.length; i++) {
            const edge = edges[i];
            if (fastest && edge.against) continue;
            const u = edge.target;
            // dist[v] === d on the shortest search, so the Milestone 1 field is unchanged to the bit.
            const newDist = dist[v] + edge.weight, newTime = time[v] + edge.time;
            const newRank = fastest ? newTime : newDist;
            if (newRank < rank[u]) {
               dist[u] = newDist;
               time[u] = newTime;
               this.prev[u] = v; // u's neighbour on the chosen path to/from the point
               heap.push(u, newRank);
            }
         }
      }

      return gIdx;
   }

   /**
    * On a fastest field: whether the route from the projection `near` leaves
    * by the segment's p2 rather than p1 (arrives by it, on a forward field),
    * comparing the times as setGoal ranked them. u, v: the ends' node indexes.
    */
   viaP2(near, u, v) {
      const tu = u !== undefined ? this.time[u] : Infinity;
      const tv = v !== undefined ? this.time[v] : Infinity;
      const T = segSeconds(near.seg, this.ppm);
      return tv + (1 - near.t) * T < tu + near.t * T;
   }

   /**
    * Find nearest node to point.
    * @param point {{x, y}}
    * @param reachableOnly {boolean}
    * @returns {number} node index
    */
   nearestNode(point, reachableOnly = false) {
      let bestIdx = -1;
      let minDistSq = Infinity;

      // First try local spatial search
      const r = 500;
      const candidates = this.pointGrid.query(point.x - r, point.y - r, point.x + r, point.y + r);
      for (let i = 0; i < candidates.length; i++) {
         const idx = candidates[i];
         if (reachableOnly && !Number.isFinite(this.dist[idx])) continue;
         const p = this.graph.points[idx];
         const dx = p.x - point.x;
         const dy = p.y - point.y;
         const dSq = dx * dx + dy * dy;
         if (dSq < minDistSq) {
            minDistSq = dSq;
            bestIdx = idx;
         }
      }

      if (bestIdx >= 0) return bestIdx;

      // Fallback: search all nodes
      for (let i = 0; i < this.graph.points.length; i++) {
         if (reachableOnly && !Number.isFinite(this.dist[i])) continue;
         const p = this.graph.points[i];
         const dx = p.x - point.x;
         const dy = p.y - point.y;
         const dSq = dx * dx + dy * dy;
         if (dSq < minDistSq) {
            minDistSq = dSq;
            bestIdx = i;
         }
      }

      return bestIdx;
   }

   /**
    * Nearest road segment to point. With a `hint` (the segment a car was on
    * last frame) a segment that is neither the hint nor connected to it must
    * be closer by more than `stickyPx` to win. Without it, a car on one half of
    * a dual carriageway keeps snapping to the parallel half.
    * @param point {{x, y}}
    * @param hint {number} previous segment index, or -1
    * @returns {{ seg: LineSegment, index: number, t: number, lateral: number, x: number, y: number }|null}
    */
   nearestSegment(point, hint = -1) {
      const memo = hint >= 0 ? NEAREST_MEMO.get(point) : null;
      if (memo && memo.x === point.x && memo.y === point.y && memo.hint === hint && memo.grid === this.segmentGrid && memo.sticky === this.stickyPx) return memo.best;
      const r = 400;
      let candidates = this.segmentGrid.query(point.x - r, point.y - r, point.x + r, point.y + r);
      if (candidates.length === 0) {
         candidates = Array.from({ length: this.graph.segments.length }, (_, i) => i);
      }
      const hintSeg = hint >= 0 ? this.graph.segments[hint] : null;

      let best = null;
      let bestScore = Infinity;
      for (let i = 0; i < candidates.length; i++) {
         const idx = candidates[i];
         const seg = this.graph.segments[idx];
         const dx = seg.p2.x - seg.p1.x;
         const dy = seg.p2.y - seg.p1.y;
         const lenSq = dx * dx + dy * dy;
         let t = 0;
         if (lenSq > 1e-6) {
            t = clamp(((point.x - seg.p1.x) * dx + (point.y - seg.p1.y) * dy) / lenSq, 0, 1);
         }
         const projX = seg.p1.x + t * dx;
         const projY = seg.p1.y + t * dy;
         const lateral = Math.hypot(point.x - projX, point.y - projY);
         const connected = !hintSeg || idx === hint ||
            seg.p1 === hintSeg.p1 || seg.p1 === hintSeg.p2 || seg.p2 === hintSeg.p1 || seg.p2 === hintSeg.p2;
         // A road on another level that doesn't join the current one is a bridge
         // over (or tunnel under) it: never jump there while the car is on its road.
         const otherLevel = hintSeg && !connected && (seg.level || 0) !== (hintSeg.level || 0);
         const score = lateral + (connected ? 0 : this.stickyPx) + (otherLevel ? 100 * this.stickyPx : 0);
         if (score < bestScore) {
            bestScore = score;
            best = { seg, index: idx, t, lateral, x: projX, y: projY };
         }
      }

      if (hint >= 0) NEAREST_MEMO.set(point, { x: point.x, y: point.y, hint, grid: this.segmentGrid, sticky: this.stickyPx, best });
      return best;
   }

   /**
    * Distance along the road network to goal from point, plus lateral distance to road centerline.
    * @param point {{x, y}}
    * @returns {{ dist: number, lateral: number }}
    */
   distanceAt(point, hint = -1) {
      const near = this.nearestSegment(point, hint);
      if (!near) return { dist: Infinity, lateral: Infinity, index: -1 };

      const u = this.pointIndex.get(near.seg.p1);
      const v = this.pointIndex.get(near.seg.p2);
      const du = u !== undefined ? this.dist[u] : Infinity;
      const dv = v !== undefined ? this.dist[v] : Infinity;
      const L = near.seg.length();

      let d = Infinity;
      if (this.respectOneWay && near.seg.oneWay) {
         // One-way p1 -> p2: towards the point we leave via p2; from the
         // source we arrive via p1.
         d = this.forward ? du + near.t * L : dv + (1 - near.t) * L;
      } else if (this.by === "time") {
         // The end the fastest route uses, which need not be the nearer one. Along the route
         // that is the end ahead, so one-way roads keep their direction without forcing it
         // here, which would misguide a car that the overlap of a dual carriageway projects
         // onto the other carriageway (autopilot arrivals through random stops fell from 7/8 to 4/8).
         d = this.viaP2(near, u, v) ? dv + (1 - near.t) * L : du + near.t * L;
      } else {
         d = Math.min(du + near.t * L, dv + (1 - near.t) * L);
      }

      return { dist: d, lateral: near.lateral, index: near.index };
   }

   /**
    * Returns points along the field's route (shortest or fastest) from point to goal.
    * @param point {{x, y}}
    * @param maxLen {number}
    * @returns {Array<{x: number, y: number}>}
    */
   pathFrom(point, maxLen = Infinity, hint = -1) {
      const near = this.nearestSegment(point, hint);
      if (!near) {
         const startNode = this.nearestNode(point, true);
         if (startNode < 0 || !Number.isFinite(this.dist[startNode])) {
            return [{ x: point.x, y: point.y }];
         }
         return [{ x: this.graph.points[startNode].x, y: this.graph.points[startNode].y }];
      }

      const u = this.pointIndex.get(near.seg.p1);
      const v = this.pointIndex.get(near.seg.p2);
      const du = u !== undefined ? this.dist[u] : Infinity;
      const dv = v !== undefined ? this.dist[v] : Infinity;

      const path = [];
      const startPt = { x: near.x, y: near.y };
      path.push(startPt);

      // Leave the segment through the end with the shorter distance (or time)
      // from here, as distanceAt measures it. Comparing the end nodes alone sends
      // a car that just touched a side branch at the junction down the whole branch.
      let nextNode = -1;
      if (this.respectOneWay && near.seg.oneWay) {
         nextNode = v;
      } else if (this.by === "time") {
         nextNode = this.viaP2(near, u, v) ? v : u;
      } else {
         const L = near.seg.length();
         nextNode = dv + (1 - near.t) * L < du + near.t * L ? v : u;
      }

      let curr = nextNode;
      const visited = new Set();
      let totalLen = 0;

      while (curr !== undefined && curr >= 0 && !visited.has(curr)) {
         visited.add(curr);
         const p = this.graph.points[curr];
         const last = path[path.length - 1];
         const stepDist = Math.hypot(p.x - last.x, p.y - last.y);
         if (stepDist > 1e-2) {
            totalLen += stepDist;
            path.push({ x: p.x, y: p.y });
            if (totalLen >= maxLen) break;
         }
         if (curr === this.goalIndex) break;
         curr = this.prev[curr];
      }

      return path;
   }

   /**
    * Point `distPx` down the route from `point`, shifted `lateralPx` to the
    * left of the route direction (negative = right) for lane keeping.
    * @param point {{x, y}}
    * @param distPx {number}
    * @param lateralPx {number}
    * @param hint {number} segment the car is on (sticky projection), or -1
    * @returns {{x: number, y: number}}
    */
   lookaheadPoint(point, distPx, lateralPx = 0, hint = -1) {
      const path = this.pathFrom(point, distPx + 1, hint);
      if (path.length === 0) return { x: point.x, y: point.y };
      if (path.length === 1) return path[0];

      let remaining = distPx;
      let a = path[0], b = path[1], t = 1;
      for (let i = 0; i < path.length - 1; i++) {
         a = path[i];
         b = path[i + 1];
         const segLen = Math.hypot(b.x - a.x, b.y - a.y);
         if (segLen >= remaining) {
            t = segLen > 1e-6 ? remaining / segLen : 0;
            break;
         }
         remaining -= segLen;
      }
      const x = a.x + t * (b.x - a.x);
      const y = a.y + t * (b.y - a.y);
      if (!lateralPx) return { x, y };
      // Fade the lane offset out through sharp corners (full at ≤ 0°, none at ≥ 90°),
      // otherwise the offset look-ahead cuts the inside kerb.
      const turn = Math.abs(wrapAngle(Math.atan2(b.y - a.y, b.x - a.x) - Math.atan2(path[1].y - path[0].y, path[1].x - path[0].x)));
      const lat = lateralPx * Math.max(0, 1 - turn / (Math.PI / 2));
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      // Left of travel direction (y down): rotate the direction by -90°.
      return { x: x + ((b.y - a.y) / len) * lat, y: y - ((b.x - a.x) / len) * lat };
   }

   /**
    * Guidance angle to the look-ahead target relative to the heading.
    * Negative angle = target is to the vehicle's left.
    * @returns {{ angle: number, target: {x: number, y: number} }}
    */
   guidance(point, heading, lookaheadPx, lateralPx = 0, hint = -1) {
      const target = this.lookaheadPoint(point, lookaheadPx, lateralPx, hint);
      const targetAngle = Math.atan2(target.y - point.y, target.x - point.x);
      return { angle: wrapAngle(targetAngle - heading), target };
   }

   /**
    * Position and road heading aligned towards the goal at point.
    * @param point {{x, y}}
    * @returns {{ x: number, y: number, heading: number }}
    */
   poseAt(point) {
      const near = this.nearestSegment(point);
      if (!near) return { x: point.x, y: point.y, heading: 0 };

      const path = this.pathFrom(point, 50);
      let heading = 0;
      if (path.length >= 2) {
         heading = Math.atan2(path[1].y - path[0].y, path[1].x - path[0].x);
      } else {
         const u = this.pointIndex.get(near.seg.p1);
         const v = this.pointIndex.get(near.seg.p2);
         const cost = this.by === "time" ? this.time : this.dist;
         const du = u !== undefined ? cost[u] : Infinity;
         const dv = v !== undefined ? cost[v] : Infinity;
         if (dv < du) {
            heading = Math.atan2(near.seg.p2.y - near.seg.p1.y, near.seg.p2.x - near.seg.p1.x);
         } else {
            heading = Math.atan2(near.seg.p1.y - near.seg.p2.y, near.seg.p1.x - near.seg.p2.x);
         }
      }

      return { x: near.x, y: near.y, heading };
   }
}

/**
 * Whether a trip from `a` to `b` ({lat, lon}) is faster over the expressway
 * skeleton (motorway, trunk and link ways, OsmImporter.fetchSkeleton) than
 * straight along local roads, and where to get on and off. Rough estimates,
 * only to choose which roads to load (the route itself is then the fastest
 * over the roads loaded): local roads take 1.35 × the straight line at
 * 35 km/h; skeleton ways their maxspeed, else motorway 100, trunk 70, links
 * 40 km/h, one way as tagged (motorways and links one-way unless tagged
 * otherwise). A car gets on at a link end no other skeleton way shares (where
 * the ramp meets a local road) or at any trunk node, within 12 km of `a`, and
 * off at such a node within 12 km of `b`.
 * @param skeleton {{nodes: number[], ways: Array<{tags: object, nodes: number[]}>}} compact extract
 * @param a {{lat: number, lon: number}}
 * @param b {{lat: number, lon: number}}
 * @returns {{entry: object, exit: object, path: Array<{lat: number, lon: number}>, seconds: number, directSeconds: number}|null}
 *   null unless the skeleton saves at least 10 %
 */
function planExpressway(skeleton, a, b) {
   const LOCAL_MPS = 35 / 3.6, DETOUR = 1.35, REACH_M = 12000, GAIN = 0.1;
   const CLASS_KMH = { motorway: 100, trunk: 70, link: 40 };
   const local = (p, q) => (OsmImporter.distanceM(p, q) * DETOUR) / LOCAL_MPS;
   const at = new Map();
   const n = skeleton.nodes;
   for (let i = 0; i + 2 < n.length; i += 3) at.set(n[i], { lat: n[i + 1], lon: n[i + 2] });
   const ways = [], uses = new Map();
   for (const w of skeleton.ways) {
      const hw = w.tags.highway, link = hw === "motorway_link" || hw === "trunk_link";
      if (!link && hw !== "motorway" && hw !== "trunk") continue;
      const ids = w.nodes.filter((id) => at.has(id));
      if (ids.length < 2) continue;
      ways.push({ t: w.tags, ids, link });
      for (const id of new Set(ids)) uses.set(id, (uses.get(id) || 0) + 1);
   }
   const adj = new Map(), access = new Set();
   const edge = (u, v, s) => (adj.get(u) || adj.set(u, []).get(u)).push({ v, s });
   for (const { t, ids, link } of ways) {
      const { oneWay, reverse } = OsmImporter.oneWayOf(t, t.highway.replace(/_link$/, "")); // as the imported roads read it
      const mps = (parseMaxSpeed(t.maxspeed) || CLASS_KMH[link ? "link" : t.highway]) / 3.6;
      if (reverse) ids.reverse();
      for (let k = 1; k < ids.length; k++) {
         const s = OsmImporter.distanceM(at.get(ids[k - 1]), at.get(ids[k])) / mps;
         edge(ids[k - 1], ids[k], s);
         if (!oneWay) edge(ids[k], ids[k - 1], s);
      }
      if (t.highway === "trunk") {
         for (const id of ids) access.add(id);
      } else if (link) {
         for (const id of [ids[0], ids[ids.length - 1]]) if (uses.get(id) === 1) access.add(id);
      }
   }

   // From `a` to every way on within reach, then along the skeleton (Dijkstra by time).
   const cost = new Map(), prev = new Map(), heap = new MinHeap();
   for (const id of access) {
      if (OsmImporter.distanceM(a, at.get(id)) > REACH_M) continue;
      cost.set(id, local(a, at.get(id)));
      heap.push(id, cost.get(id));
   }
   while (heap.size > 0) {
      const { item: u, priority: s } = heap.pop();
      if (s > cost.get(u)) continue;
      for (const e of adj.get(u) || []) {
         if (s + e.s < (cost.get(e.v) ?? Infinity)) {
            cost.set(e.v, s + e.s);
            prev.set(e.v, u);
            heap.push(e.v, s + e.s);
         }
      }
   }
   // Off where the rest of the trip is soonest over.
   let exit = null, seconds = Infinity;
   for (const id of access) {
      if (!cost.has(id) || OsmImporter.distanceM(at.get(id), b) > REACH_M) continue;
      const s = cost.get(id) + local(at.get(id), b);
      if (s < seconds) [exit, seconds] = [id, s];
   }
   const directSeconds = local(a, b);
   if (exit === null || seconds > (1 - GAIN) * directSeconds) return null;
   const path = [];
   for (let id = exit; id !== undefined; id = prev.get(id)) path.push(at.get(id));
   path.reverse();
   return { entry: path[0], exit: path[path.length - 1], path, seconds, directSeconds };
}
