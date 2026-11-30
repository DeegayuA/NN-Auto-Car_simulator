/**
 * drivingTask.js — What the cars are asked to do, and when a run ends.
 *
 * Task 'explore' (Milestone 1): progress = road-network distance from the
 * start node (Dijkstra, interpolated on the nearest segment); drive as far
 * as possible. Task 'destination' (extension): progress = route distance
 * gained toward a goal, along the fastest route at the speed limits (or the
 * shortest: world.routeBy); arriving ends the run with success.
 *
 * The route runs from the start through optional stops to the destination,
 * one leg per stop and one for the destination. Each car's tracker knows
 * its leg: reaching a stop moves the car on to the next one, and destination
 * progress is the finished legs plus the distance gained on the current one.
 */

class EpisodeTracker {
   /**
    * @param task {DrivingTask}
    * @param vehicle {AutonomousVehicle}
    * @param leg {number} leg of the route the car starts on
    */
   constructor(task, vehicle, leg = 0) {
      this.task = task;
      this.vehicle = vehicle;
      this.frames = 0;
      this.progress = 0;
      this.peakProgress = 0;
      this.success = false;
      this.segHint = -1; // road segment the car was on (sticky projection)
      this.leg = vehicle.leg = Math.min(leg, task.legs.length - 1); // the vehicle's copy is for route guidance
      this.distToGoal = Infinity; // to the car's next stop, or the destination (set by progressAt on the destination task)
      const ref = task.progressAt(vehicle, this);
      this.refProgress = Number.isFinite(ref) ? ref : 0;

      this.windowFrame = 0;
      this.windowTravel = 0;
      this.travel = 0; // px driven (odometer)
      this.lastX = vehicle.x;
      this.lastY = vehicle.y;
      this.peakFrame = 0; // frame the car last got 0.5 m beyond its earlier best
      this.peakMark = 0; // progress at that frame
      this.speedSum = 0; // for the average-speed reward
      this.laneFrames = 0; // frames judged against the driving side
      this.wrongSideFrames = 0;
      this.reported = false;
      this.human = false; // a person drives: only a collision, the goal or the time limit ends the run
      this.slowFrames = 0;
      this.reverseFrames = 0;
      this.signs = []; // frames at which the direction of travel flipped
      this.lastSign = 0;
   }

   /**
    * Advance one frame. Returns the termination cause, or null while running:
    * collision | goal | timeout | reverse | oscillation | stall | lost.
    * @param frame {number}
    */
   update(frame) {
      const v = this.vehicle;
      if (!v.alive) {
         if (!this.reported) {
            this.reported = true;
            this.task.recordEnd(v);
         }
         return v.cause;
      }
      this.frames++;
      this.speedSum += Math.min(1, Math.abs(v.speed) / v.topSpeed); // share of the allowed speed

      const cfg = this.task.cfg;
      const ep = cfg.episode;
      const ppm = this.task.world.ppm;
      const legs = this.task.legs;
      if (this.leg >= legs.length) this.leg = v.leg = legs.length - 1; // the route changed under the car

      const moved = Math.hypot(v.x - this.lastX, v.y - this.lastY);
      this.travel += moved;
      this.lastX = v.x;
      this.lastY = v.y;
      const p = this.task.progressAt(v, this) - this.refProgress;
      // Progress along the roads can't grow faster than the car moves: a jump
      // means the projection slipped to another road (never real progress).
      if (Number.isFinite(p)) this.progress = Math.min(p, this.progress + 1.5 * moved + 0.5 * ppm);
      if (this.progress > this.peakMark + 0.5 * ppm) {
         this.peakFrame = this.frames;
         this.peakMark = this.progress;
      }
      if (this.progress > this.peakProgress) this.peakProgress = this.progress;

      // Speed limit of the road the car is on (the cap applies from the next frame).
      if (cfg.world.speedLimits && this.segHint >= 0) {
         const seg = this.task.world.graph.segments[this.segHint];
         v.speedCap = (seg.speedLimitKmh || 50) / 3.6 * ppm / 60;
      } else {
         v.speedCap = Infinity;
      }

      const side = this.task.side;
      if (side !== "none" && this.segHint >= 0) {
         const seg = this.task.world.graph.segments[this.segHint];
         if (!seg.oneWay) {
            // Which side of the centre line is the car on, relative to its own heading?
            const dx = seg.p2.x - seg.p1.x, dy = seg.p2.y - seg.p1.y;
            const cross = dx * (v.y - seg.p1.y) - dy * (v.x - seg.p1.x); // > 0: right of p1→p2 (y down)
            const along = dx * Math.cos(v.heading) + dy * Math.sin(v.heading); // > 0: travelling p1→p2
            const onLeft = along >= 0 ? cross < 0 : cross > 0;
            this.laneFrames++;
            if (onLeft !== (side === "left")) this.wrongSideFrames++;
         }
      }

      // A car at a stop drives on to the next; one at the destination ends a destination run.
      const dest = ep.task === "destination";
      if (dest || this.leg < legs.length - 1) {
         const reach = cfg.world.goalRadiusM * ppm;
         if (!dest) this.distToGoal = legs[this.leg].field.distanceAt(v, this.segHint).dist;
         while (this.distToGoal <= reach && this.leg < legs.length - 1) {
            v.leg = ++this.leg;
            this.distToGoal = legs[this.leg].field.distanceAt(v, this.segHint).dist;
         }
         if (dest && this.distToGoal <= reach) {
            this.success = true;
            return this.#end("goal");
         }
      }

      if (ep.maxSeconds > 0 && this.frames >= ep.maxSeconds * 60) return this.#end("timeout");
      if (this.human) return null; // stopping, reversing and dithering are the driver's choice

      // Sustained reversing (recovery mode allows a three-point turn).
      if (v.speed < -0.3) {
         if (++this.reverseFrames > (ep.recovery ? 3 : ep.maxReverseSeconds) * 60) return this.#end("reverse");
      } else {
         this.reverseFrames = 0;
      }

      if (ep.recovery) {
         // Only a car that stops, or finds no new ground for 20 s, is finished.
         if (this.frames > 30 && Math.abs(v.speed) < 0.03 * v.params.maxSpeed) {
            if (++this.slowFrames > 180) return this.#end("stall");
         } else {
            this.slowFrames = 0;
         }
         if (this.frames - this.peakFrame > 20 * 60) return this.#end("lost");
         return null;
      }

      // Speed oscillation: 4+ forward/backward direction changes within 3 s.
      // (v2.1 counted them over 20 frames, which only fits its arcade
      // acceleration; with realistic pedals one change takes ~0.5 s.)
      if (ep.oscillation && Math.abs(v.speed) > 0.02) {
         const sign = v.speed > 0 ? 1 : -1;
         if (this.lastSign !== 0 && sign !== this.lastSign) this.signs.push(this.frames);
         this.lastSign = sign;
         while (this.signs.length && this.frames - this.signs[0] > 180) this.signs.shift();
         if (this.signs.length >= 4) return this.#end("oscillation");
      }

      // Stalling (Milestone 1: the car stops moving): crawling for half a
      // second after a short grace ...
      if (this.frames > 30 && Math.abs(v.speed) < 0.08 * v.params.maxSpeed) {
         if (++this.slowFrames > 30) return this.#end("stall");
      } else {
         this.slowFrames = 0;
      }
      // ... or driving too little over a whole window, after a 1 s start-up
      // grace (from standstill a car covers only ~2 m in its first second).
      // Distance driven, not progress: a road that curves back towards the
      // start is still driving.
      if (this.frames <= 60) {
         this.windowFrame = this.frames;
         this.windowTravel = this.travel;
      } else if (this.frames - this.windowFrame >= ep.stallSeconds * 60) {
         if (this.travel - this.windowTravel < ep.minProgressM * ppm) return this.#end("stall");
         this.windowFrame = this.frames;
         this.windowTravel = this.travel;
      }
      // Going nowhere new: driving, but no progress beyond the best so far for 20 s (circling, or away from the goal).
      if (this.frames - this.peakFrame > 20 * 60) return this.#end("lost");
      return null;
   }

   /** Average speed as a share of the maximum (0..1). */
   get speedRatio() {
      return this.frames ? this.speedSum / this.frames : 0;
   }

   /** Share of lane-checked frames spent on the wrong side of the road. */
   get wrongSideShare() {
      return this.laneFrames ? this.wrongSideFrames / this.laneFrames : 0;
   }

   #end(cause) {
      this.vehicle.alive = false;
      this.vehicle.cause = cause;
      this.reported = true;
      this.task.recordEnd(this.vehicle);
      return cause;
   }
}

class DrivingTask {
   /**
    * @param world {SimulationWorld}
    * @param cfg {object}
    */
   constructor(world, cfg) {
      this.world = world;
      this.cfg = cfg;
      this.params = vehicleParams(cfg);
      this.#newFromStart();
      this.legs = []; // [{target, name, field, px, seconds, before}] to each stop, then the destination; see #placeGoal
      this.goalLocked = false; // the user placed the destination: it stays when the start moves, and trainers don't move it
      this.startLocked = false; // the user placed the start: trainers don't move it
      this.countrySide = "left"; // Sri Lanka; the engine updates it for other countries
      this.crashes = []; // recent collision points {x, y}
      this.ends = []; // recent termination causes, for insights
      this.start = this.#defaultStart();
      this.startName = null;
      this.#placeStart(this.start);
   }

   /** Road distances TO the first stop (or the destination): the start's leg. */
   get route() {
      return this.legs[0].field;
   }

   /** The leg a car is on (its tracker keeps vehicle.leg), for route guidance. */
   legOf(vehicle) {
      return this.legs[Math.min(vehicle.leg | 0, this.legs.length - 1)];
   }

   /**
    * The route still ahead of a car (or a pose: leg 0), through the stops
    * after its own: points up to maxLen px along it.
    * @param from {{x: number, y: number, leg?: number, segHint?: number}}
    */
   routeAhead(from, maxLen = Infinity) {
      const first = this.legs.indexOf(this.legOf(from));
      const path = this.legs[first].field.pathFrom(from, maxLen, from.segHint);
      let len = 0;
      for (let i = 1; i < path.length; i++) len += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
      for (let k = first + 1; k < this.legs.length && len < maxLen; k++) {
         const next = this.legs[k].field.pathFrom(this.legs[k - 1].target, maxLen - len);
         for (let i = 1; i < next.length; i++) { // next[0] is the stop, already the last point
            len += Math.hypot(next[i].x - next[i - 1].x, next[i].y - next[i - 1].y);
            path.push(next[i]);
         }
      }
      return path;
   }

   /** Distances FROM the start node, on the current world's roads. */
   #newFromStart() {
      this.fromStart = new RouteField(this.world.graph, { respectOneWay: !!this.cfg.world.respectOneWay, ppm: this.world.ppm });
      this.fromStart.stickyPx = 6 * this.world.ppm;
   }

   /** Another field over the same roads, sharing fromStart's indexes (building those takes 15× a Dijkstra) but never its results. */
   #field() {
      const f = Object.assign(Object.create(RouteField.prototype), this.fromStart);
      const n = f.dist.length;
      f.dist = new Float64Array(n).fill(Infinity);
      f.time = new Float64Array(n).fill(Infinity);
      f.prev = new Int32Array(n).fill(-1);
      return f;
   }

   /**
    * What a leg's route is chosen by: the fastest at the speed limits, unless
    * the shortest is asked for or there are no limits (then they're the same).
    */
   #legBy() {
      return this.cfg.world.speedLimits && this.cfg.world.routeBy !== "distance" ? "time" : "distance";
   }

   /** Resolved driving side: 'none' | 'left' | 'right'. */
   get side() {
      const s = this.cfg.world.drivingSide;
      return s === "auto" ? this.countrySide : s;
   }

   /** Lateral offset of the driving lane from the centre line (px, + = left). */
   laneOffsetPx() {
      const side = this.side;
      if (side === "none") return 0;
      const widthM = this.cfg.world.roadWidthMode === "uniform" ? this.cfg.world.roadWidthM : 9;
      return (side === "left" ? 1 : -1) * 0.22 * widthM * this.ppm;
   }

   /** Called once per finished run; keeps a short history for the crash map and insights. */
   recordEnd(vehicle) {
      if (vehicle.cause === "collision") {
         this.crashes.push({ x: vehicle.x, y: vehicle.y });
         if (this.crashes.length > 1500) this.crashes.splice(0, 300);
      }
      this.ends.push(vehicle.cause);
      if (this.ends.length > 400) this.ends.splice(0, 100);
   }

   get ppm() {
      return this.world.ppm;
   }

   /**
    * A mid-road node on the most important two-way road near the map centre.
    * One-way segments are avoided: they are usually one half of a dual
    * carriageway, where two parallel roads make the start direction ambiguous.
    */
   #defaultStart() {
      const g = this.world.graph;
      const degree = new Map();
      const rank = new Map();
      const oneWay = new Set();
      for (const s of g.segments) {
         const r = (typeof ROAD_CLASSES !== "undefined" && ROAD_CLASSES[s.highway]?.rank) ?? 5;
         for (const p of [s.p1, s.p2]) {
            degree.set(p, (degree.get(p) || 0) + 1);
            rank.set(p, Math.min(rank.get(p) ?? 99, r));
            if (s.oneWay) oneWay.add(p);
         }
      }
      // Nodes within 80 m of a one-way segment sit near a dual carriageway.
      const oneWayGrid = SpatialGrid.fromSegments(g.segments.filter((s) => s.oneWay), 256);
      const clearance = 80 * this.world.ppm;
      const nearOneWay = (p) => oneWayGrid.queryRadius(p, clearance).some((s) => s.distanceToGeoPoint(p) < clearance);
      let best = null;
      let bestScore = Infinity;
      for (const twoWayOnly of [true, false]) {
         for (const p of g.points) {
            if (!degree.has(p) || (twoWayOnly && (oneWay.has(p) || nearOneWay(p)))) continue;
            const score = Math.hypot(p.x, p.y) * (1 + 0.35 * rank.get(p)) * (degree.get(p) === 2 ? 1 : 1.6);
            if (score < bestScore) {
               bestScore = score;
               best = p;
            }
         }
         if (best) break;
      }
      return best || g.points[0];
   }

   #maxRoutePx() {
      return this.cfg.world.maxRouteKm * 1000 * this.ppm;
   }

   /** Recompute the start field, the route (unless the user placed it: then it is kept) and the start pose. */
   #placeStart(node) {
      this.start = node;
      this.fromStart.setGoal(node, { forward: true });
      const kept = this.goalLocked && this.goal && Number.isFinite(this.#fromStartAt(this.goal));
      // Only a destination the user placed is routed by travel time; the automatic
      // goal keeps the shortest route of Milestone 1, so start headings and route
      // spawns (and the published experiments) stay as they were.
      if (kept) this.#placeGoal(this.#targets(), this.#legBy());
      else this.#placeGoal([this.#farthestNode()], "distance");
   }

   /** The stops and the destination as points (with their names), to place again. */
   #targets() {
      return this.legs.map((l) => ({ x: l.target.x, y: l.target.y, name: l.name }));
   }

   /**
    * Route the start through `targets` (the stops, then the destination):
    * one leg per target, with the road distances TO it along the fastest (or
    * shortest, #legBy) route. Each target goes to the node nearest it that
    * the one before can reach (on a leg that ignores one-way roads: that the
    * start can reach), so every leg has a finite length `px`, driven in `seconds` at the
    * speed limits; `before` is the length of the legs before it.
    * @param targets {Array<{x: number, y: number, name?: string}>}
    */
   #placeGoal(targets, by = "distance") {
      const pts = this.world.graph.points;
      // Fastest legs keep to one-way roads even when fromStart ignores them, so they reach from the start on their own field.
      const legal = by === "time" && !this.fromStart.respectOneWay;
      const oneWay = this.fromStart.respectOneWay || legal;
      let from = this.start, reach = this.fromStart, before = 0;
      this.legs = targets.map((p, k) => {
         if (oneWay && k === (legal ? 0 : 1)) reach = this.#field();
         if (oneWay && (k > 0 || legal)) reach.setGoal(from, { forward: true, by });
         const i = reach.nearestNode(p, true);
         const target = i >= 0 ? pts[i] : from;
         const field = this.#field();
         field.setGoal(target, { by });
         const at = field.pointIndex.get(from);
         const px = field.dist[at];
         const leg = { target, name: p.name || null, field, px, seconds: field.time[at], before };
         before += px;
         from = target;
         return leg;
      });
      this.stops = this.legs.slice(0, -1).map((l) => l.target);
      this.goal = this.legs[this.legs.length - 1].target;
      this.startPose = this.route.poseAt(this.start);
      this.startPose.x = this.start.x;
      this.startPose.y = this.start.y;
   }

   #fromStartAt(node) {
      const i = this.fromStart.pointIndex.get(node);
      return i === undefined ? Infinity : this.fromStart.dist[i];
   }

   #farthestNode() {
      const pts = this.world.graph.points;
      const max = this.#maxRoutePx();
      let best = null, bestD = -1, far = null, farD = -1;
      for (let i = 0; i < pts.length; i++) {
         const d = this.fromStart.dist[i];
         if (!Number.isFinite(d)) continue;
         if (d > farD) { farD = d; far = pts[i]; }
         if (d <= max && d > bestD) { bestD = d; best = pts[i]; }
      }
      return best || far || this.start;
   }

   /**
    * Swap in a larger world (the map grew in the background) without
    * restarting: the start, stops and destination stay where they were, and
    * each running car's progress carries on from where it was (new roads can
    * shorten the way behind it, which would otherwise read as lost ground).
    * @param world {SimulationWorld}
    * @param trackers {EpisodeTracker[]} of the cars driving on
    */
   replaceWorld(world, trackers = []) {
      const start = { x: this.start.x, y: this.start.y }, targets = this.#targets();
      this.world = world;
      this.#newFromStart();
      this.start = world.graph.points[this.fromStart.nearestNode(start, false)];
      this.fromStart.setGoal(this.start, { forward: true });
      this.#placeGoal(targets, this.goalLocked ? this.#legBy() : "distance");
      for (const t of trackers) {
         t.segHint = t.vehicle.segHint = -1; // segment indexes of the old roads
         const p = this.progressAt(t.vehicle, t);
         if (Number.isFinite(p)) t.refProgress = p - t.progress;
      }
   }

   /** A random mid-road start anywhere on the reachable network. */
   randomizeStart() {
      // Like the default start: mid-road on a two-way through road (no lane,
      // service road or dead end, clear of dual carriageways), with at least
      // 2 km of road to drive. A start in a cul-de-sac can only end in a
      // stall or reversing, which teaches nothing.
      // By graph, not world: a grown map (world.update) keeps the world but brings new points.
      if (this.startPoolGraph !== this.world.graph) {
         this.startPool = this.#startCandidates();
         this.startPoolGraph = this.world.graph;
      }
      const pool = this.startPool;
      if (!pool.length) return;
      const minReach = 2000 * this.ppm;
      let fallback = null, fallbackReach = -1;
      for (let tries = 0; tries < 30; tries++) {
         const p = pool[Math.floor(Math.random() * pool.length)];
         this.#placeStart(p);
         let reach = 0;
         for (const d of this.fromStart.dist) if (d > reach && Number.isFinite(d)) reach = d;
         if (reach >= minReach) {
            fallback = null;
            break;
         }
         if (reach > fallbackReach) [fallback, fallbackReach] = [p, reach];
      }
      if (fallback) this.#placeStart(fallback);
      this.startName = null;
   }

   /** Start candidates for randomizeStart: degree-2 nodes on two-way through roads, 80 m clear of one-way roads. */
   #startCandidates() {
      const g = this.world.graph;
      const degree = new Map();
      const bad = new Set();
      for (const s of g.segments) {
         for (const p of [s.p1, s.p2]) {
            degree.set(p, (degree.get(p) || 0) + 1);
            if (s.oneWay || s.highway === "living_street" || s.highway === "service") bad.add(p);
         }
      }
      const oneWayGrid = SpatialGrid.fromSegments(g.segments.filter((s) => s.oneWay), 256);
      const clearance = 80 * this.world.ppm;
      return g.points.filter((p) => degree.get(p) === 2 && !bad.has(p) &&
         !oneWayGrid.queryRadius(p, clearance).some((s) => s.distanceToGeoPoint(p) < clearance));
   }

   /**
    * Move the start to the node nearest `point`; a destination the user
    * placed, and its stops, stay.
    * @param point {{x: number, y: number, name?: string}}
    */
   setStart(point) {
      const i = this.fromStart.nearestNode(point, false);
      if (i < 0) return;
      this.#placeStart(this.world.graph.points[i]);
      this.startName = point.name || null;
      this.startLocked = true;
   }

   /**
    * Fix the destination at the reachable node nearest `point`, with `stops`
    * visited on the way, in order.
    * @param point {{x: number, y: number, name?: string}}
    * @param stops {Array<{x: number, y: number, name?: string}>}
    */
   setGoal(point, stops = []) {
      if (this.fromStart.nearestNode(point, true) < 0) return;
      this.goalLocked = true;
      this.#placeGoal([...stops, point], this.#legBy());
   }

   /** A random reachable destination 40–100 % of the maximum route length away, without stops. */
   randomizeGoal() {
      const pts = this.world.graph.points;
      const max = this.#maxRoutePx();
      const pool = [];
      for (let i = 0; i < pts.length; i++) {
         const d = this.fromStart.dist[i];
         if (Number.isFinite(d) && d >= 0.4 * max && d <= max) pool.push(pts[i]);
      }
      if (pool.length) this.#placeGoal([pool[Math.floor(Math.random() * pool.length)]], "distance");
   }

   /**
    * Progress measure used by every tracker (px). Pass the tracker so the
    * projection sticks to the road the car is on, and so a destination run
    * counts the legs the car has finished.
    */
   progressAt(point, tracker = null) {
      const hint = tracker ? tracker.segHint : -1;
      const dest = this.cfg.episode.task === "destination";
      const leg = tracker ? this.legOf(tracker.vehicle) : this.legs[0];
      const r = (dest ? leg.field : this.fromStart).distanceAt(point, hint);
      if (tracker && r.index >= 0) {
         tracker.segHint = r.index;
         tracker.vehicle.segHint = r.index; // for route guidance
         tracker.vehicle.level = this.world.graph.segments[r.index].level || 0;
      }
      if (tracker && dest) tracker.distToGoal = r.dist;
      return dest ? leg.before + leg.px - r.dist : r.dist;
   }

   /**
    * A spawn pose; `leg` is the leg of the route it lies on.
    * @param mode {'start'|'route'|'anywhere'}
    * @returns {{x: number, y: number, heading: number, leg?: number}}
    */
   spawn(mode = "start") {
      if (mode === "route") {
         // Somewhere on the first 90 % of the route, through the stops.
         const pieces = []; // {a, b, len, leg}
         let total = 0;
         this.legs.forEach((leg, k) => {
            const path = leg.field.pathFrom(k ? this.legs[k - 1].target : this.startPose);
            for (let i = 1; i < path.length; i++) {
               const len = Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
               pieces.push({ a: path[i - 1], b: path[i], len, leg: k });
               total += len;
            }
         });
         if (total > 1) {
            let s = Math.random() * 0.9 * total;
            for (let i = 0; i < pieces.length; i++) {
               const { a, b, len, leg } = pieces[i];
               if (s <= len || i === pieces.length - 1) {
                  const t = len > 0 ? Math.min(1, s / len) : 0;
                  const noise = (Math.random() * 2 - 1) * (8 * Math.PI / 180);
                  return {
                     x: a.x + (b.x - a.x) * t,
                     y: a.y + (b.y - a.y) * t,
                     heading: Math.atan2(b.y - a.y, b.x - a.x) + noise,
                     leg,
                  };
               }
               s -= len;
            }
         }
      } else if (mode === "anywhere") {
         const segs = this.world.roadSegments;
         let total = 0;
         for (const sg of segs) total += sg.length();
         let s = Math.random() * total;
         for (const sg of segs) {
            const l = sg.length();
            if (s <= l) {
               const t = 0.15 + Math.random() * 0.7;
               return this.route.poseAt({ x: sg.p1.x + (sg.p2.x - sg.p1.x) * t, y: sg.p1.y + (sg.p2.y - sg.p1.y) * t });
            }
            s -= l;
         }
      }
      return { x: this.startPose.x, y: this.startPose.y, heading: this.startPose.heading };
   }

   /** A car at `pose` with a fresh tracker; sensors are scanned once so the first decision sees the road. */
   makeAgent(pose = this.spawn("start")) {
      const s = this.cfg.sensors;
      const vehicle = new AutonomousVehicle(pose, this.params, {
         rays: s.rays,
         spreadRad: s.spreadDeg * Math.PI / 180,
         rangePx: s.rangeM * this.ppm,
      });
      const tracker = new EpisodeTracker(this, vehicle, pose.leg | 0); // also sets the car's road level
      vehicle.lidar.scan(vehicle.x, vehicle.y, vehicle.heading, this.world.borderGrid, vehicle.level);
      return { vehicle, tracker };
   }

   /** Describes the network input vector; stored in every saved brain. */
   inputSpec() {
      const s = this.cfg.sensors;
      return { rays: s.rays, spreadDeg: s.spreadDeg, rangeM: s.rangeM, speed: !!s.speed, guidance: s.guidance, size: this.inputSize() };
   }

   inputSize() {
      const s = this.cfg.sensors;
      return s.rays + (s.speed ? 1 : 0) + (s.guidance === "route" || s.guidance === "compass" ? 3 : 0);
   }

   /**
    * Signed sharpest heading change (rad, + = right) between the pieces of the
    * car's route over the next max(40 m, 3 s at its speed), past its next stop
    * too: the turn it has to slow down for.
    * @param vehicle {AutonomousVehicle}
    */
   turnAhead(vehicle) {
      const path = this.routeAhead(vehicle, Math.max(40 * this.ppm, Math.abs(vehicle.speed) * 180));
      let sharpest = 0;
      for (let i = 1; i < path.length - 1; i++) {
         const a1 = Math.atan2(path[i].y - path[i - 1].y, path[i].x - path[i - 1].x);
         const a2 = Math.atan2(path[i + 1].y - path[i].y, path[i + 1].x - path[i].x);
         const turn = wrapAngle(a2 - a1);
         if (Math.abs(turn) > Math.abs(sharpest)) sharpest = turn;
      }
      return sharpest;
   }

   /**
    * Network inputs for a car: beams (left → right), then speed, then the
    * navigation input, each only when enabled:
    *   route    sin/cos of the angle to the best route a look-ahead ahead
    *            (in the driving lane when a side is set), and the sharpest
    *            turn coming up (turnAhead / π, + = right)
    *   compass  sin/cos of the bearing to the destination and the straight-
    *            line distance to it — the car has to find its own route
    * Both lead to the car's next stop while it has one.
    * @param vehicle {AutonomousVehicle}
    * @returns {Float32Array} reused per vehicle
    */
   buildInputs(vehicle) {
      const n = this.inputSize();
      if (!vehicle.inputs || vehicle.inputs.length !== n) vehicle.inputs = new Float32Array(n);
      const out = vehicle.inputs;
      const r = vehicle.lidar.readings;
      let k = 0;
      for (let i = 0; i < r.length && k < n; i++) out[k++] = r[i];
      const s = this.cfg.sensors;
      if (s.speed) out[k++] = clamp(vehicle.speed / vehicle.params.maxSpeed, -1, 1);
      if (s.guidance === "route") {
         const g = this.legOf(vehicle).field.guidance(vehicle, vehicle.heading, s.lookaheadM * this.ppm, this.laneOffsetPx(), vehicle.segHint);
         out[k++] = Math.sin(g.angle);
         out[k++] = Math.cos(g.angle);
         out[k++] = clamp(this.turnAhead(vehicle) / Math.PI, -1, 1);
      } else if (s.guidance === "compass") {
         const goal = this.legOf(vehicle).target;
         const dx = goal.x - vehicle.x, dy = goal.y - vehicle.y;
         const a = wrapAngle(Math.atan2(dy, dx) - vehicle.heading);
         out[k++] = Math.sin(a);
         out[k++] = Math.cos(a);
         out[k++] = clamp(Math.hypot(dx, dy) / this.#maxRoutePx(), 0, 1);
      }
      return out;
   }

   decisionDue(frame) {
      return frame % this.cfg.episode.controlInterval === 0;
   }

   /** Apply live vehicle-setting changes to every car sharing these params. */
   refreshParams() {
      Object.assign(this.params, vehicleParams(this.cfg));
   }

   /**
    * Start marker, and when showGoal the route line and the pins A (start),
    * 1, 2, … (stops) and B (destination).
    * @param ctx {CanvasRenderingContext2D}
    * @param theme {object}
    * @param opts {{ zoom: number, showRoute?: boolean, lead?: AutonomousVehicle, showGoal?: boolean }}
    */
   draw(ctx, theme, { zoom = 1, showRoute = true, lead = null, showGoal = false } = {}) {
      const px = 1 / zoom;
      ctx.save();
      if (showGoal && showRoute) {
         const path = this.routeAhead(lead && lead.alive ? lead : this.startPose);
         if (path.length > 1) {
            ctx.strokeStyle = theme.route;
            ctx.globalAlpha = 0.8;
            ctx.lineWidth = 4 * px;
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            ctx.beginPath();
            ctx.moveTo(path[0].x, path[0].y);
            for (let i = 1; i < path.length; i++) ctx.lineTo(path[i].x, path[i].y);
            ctx.stroke();
            ctx.globalAlpha = 1;
         }
      }
      const pin = (p, color, r, label) => {
         ctx.beginPath();
         ctx.arc(p.x, p.y, r * px, 0, Math.PI * 2);
         ctx.fillStyle = color;
         ctx.fill();
         ctx.lineWidth = 2 * px;
         ctx.strokeStyle = "#ffffff";
         ctx.stroke();
         if (!label) return;
         // Scaled rather than sized in world units, so the letter stays sharp at any zoom.
         ctx.save();
         ctx.translate(p.x, p.y);
         ctx.scale(px, px);
         ctx.fillStyle = "#ffffff";
         ctx.font = "700 10px Inter, system-ui, sans-serif";
         ctx.textAlign = "center";
         ctx.textBaseline = "middle";
         ctx.fillText(label, 0, 0.5);
         ctx.restore();
      };
      if (showGoal) {
         this.stops.forEach((s, i) => pin(s, theme.route, 8, String(i + 1)));
         pin(this.start, theme.start, 9, "A");
         pin(this.goal, theme.goal, 9, "B");
      } else {
         pin(this.start, theme.start, 7);
      }
      ctx.restore();
   }
}
