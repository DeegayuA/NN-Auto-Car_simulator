/**
 * harness.js — v3 evaluation harness on the app's own sources.
 *
 * Loads the simulator headlessly (tests/headless.js), builds the bundled
 * Kadawatha world (or another bundled map) as tests/test_learning.js does,
 * samples held-out start poses and routes, and runs any controller or network
 * from a pose with a capped episode. Every number is seeded: Math.random inside
 * a context comes from loadSim's seed (or sim.setSeed), so a run depends on its
 * seed alone.
 */
const { loadSim, SIM_SOURCES } = require("../../tests/headless");
const { mulberry32 } = require("../harness/rng");
const { describe, quantile, bootstrapCI, mannWhitneyU, cliffsDelta, holm } = require("../harness/stats");

// The shipped networks (simulation/pretrained.js) are not loaded: everything here trains from scratch.
const SOURCES = SIM_SOURCES.filter((s) => s !== "simulation/pretrained.js");

const TRAIN_SECONDS = 120; // run cap while training (as tools/pretrain.js; the app default is unlimited)
const EVAL_SECONDS = 180; // run cap on held-out poses (drive as far as possible)
const ROUTE_SECONDS = 600; // run cap on routes (as tests/test_learning.js)

/**
 * Simulator context + Milestone 1 defaults (Config.defaults()) + world + task.
 * @param seed {number} seeds Math.random in the context
 * @param tweak {(cfg, sim) => void} changes to the defaults
 * @param map {string} id of the bundle in maps/bundled/ ("kadawatha", "colombo")
 */
function makeEnv(seed, tweak = () => {}, map = "kadawatha") {
  const sim = loadSim({ seed, bundles: [map], quiet: true, sources: SOURCES });
  const cfg = sim.Config.defaults();
  cfg.episode.maxSeconds = TRAIN_SECONDS;
  tweak(cfg, sim);
  const md = sim.OsmImporter.buildMapData(sim.window.OSM_BUNDLES[map], { pixelsPerMeter: cfg.world.pixelsPerMeter });
  const world = sim.SimulationWorld.build(md, cfg);
  const task = new sim.DrivingTask(world, cfg);
  return { sim, cfg, world, task, trainStart: { x: task.start.x, y: task.start.y } };
}

/** Apply { "a.b": value } overrides through Config.set (coerced like the Settings tab). */
function applyOverrides(sim, cfg, overrides = {}) {
  for (const [k, v] of Object.entries(overrides)) sim.Config.set(cfg, k, v);
}

/** Node degree and the nodes on roads that are not two-way through roads. */
function nodeInfo(graph) {
  const degree = new Map();
  const bad = new Set();
  for (const s of graph.segments) {
    for (const p of [s.p1, s.p2]) {
      degree.set(p, (degree.get(p) || 0) + 1);
      if (s.oneWay || s.highway === "living_street" || s.highway === "service") bad.add(p);
    }
  }
  return { degree, bad };
}

/** Nodes where three or more segments meet, found once per graph (for where runs end). */
const JUNCTIONS = new WeakMap();
function junctions(graph) {
  if (!JUNCTIONS.has(graph)) {
    const { degree } = nodeInfo(graph);
    JUNCTIONS.set(graph, graph.points.filter((p) => degree.get(p) >= 3));
  }
  return JUNCTIONS.get(graph);
}

/**
 * Held-out start poses: graph nodes of degree ≥ 2 on two-way through roads
 * (no lane, service road or one-way, 80 m clear of dual carriageways — the
 * rule of DrivingTask.randomizeStart, with junctions allowed), reachable from
 * the training start, with ≥ 2 km of road from them, ≥ 250 m from the
 * training start and ≥ 150 m from each other. Shuffled with `seed`; the
 * first `nVal` are validation poses, the next `nTest` test poses.
 * `clearOfStartM` 0 drops the distance to the training start, for a map
 * nothing was trained on.
 */
function samplePoses(env, { nVal, nTest, seed, clearOfStartM = 250 }) {
  const { sim, task, world } = env;
  const g = world.graph;
  const ppm = task.ppm;
  const { degree, bad } = nodeInfo(g);
  const oneWayGrid = sim.SpatialGrid.fromSegments(g.segments.filter((s) => s.oneWay), 256);
  const clearance = 80 * ppm;
  const fromTrain = Float64Array.from(task.fromStart.dist); // task still at the training start
  const idx = task.fromStart.pointIndex;
  const candidates = g.points.filter((p) =>
    (degree.get(p) || 0) >= 2 && !bad.has(p) && Number.isFinite(fromTrain[idx.get(p)]) &&
    !oneWayGrid.queryRadius(p, clearance).some((s) => s.distanceToGeoPoint(p) < clearance));

  const rand = mulberry32(seed);
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }

  const chosen = [];
  const far = (p, q, m) => Math.hypot(p.x - q.x, p.y - q.y) >= m * ppm;
  for (const p of candidates) {
    if (chosen.length >= nVal + nTest) break;
    if (!far(p, env.trainStart, clearOfStartM) || !chosen.every((c) => far(p, c, 150))) continue;
    task.setStart(p);
    let reach = 0;
    for (const d of task.fromStart.dist) if (Number.isFinite(d) && d > reach) reach = d;
    if (reach < 2000 * ppm) continue;
    const pose = task.spawn("start");
    const seg = g.getSegmentsWithPoint(p)[0];
    chosen.push({
      x: p.x, y: p.y, heading: +pose.heading.toFixed(4), degree: degree.get(p),
      highway: seg?.highway || null, name: seg?.name || null,
      xM: +(p.x / ppm).toFixed(1), yM: +(p.y / ppm).toFixed(1),
    });
  }
  resetStart(env);
  const val = chosen.slice(0, nVal).map((p, i) => ({ id: `V${i + 1}`, ...p }));
  const test = chosen.slice(nVal).map((p, i) => ({ id: `T${i + 1}`, ...p }));
  return { val, test, candidates: candidates.length };
}

/** Back to the training start (setStart locks it; the trainers never move a locked start). */
function resetStart(env) {
  env.task.setStart(env.trainStart);
  env.task.startLocked = false;
}

/**
 * Keep DrivingTask.randomizeStart off the held-out poses: its start pool
 * (drivingTask.js:451-466) loses every node within `clearM` of a pose in
 * `held`. The pool is cached by graph (drivingTask.js:428), so the filtered
 * copy stays in use. Building it draws a start, which moves the task's start
 * and uses Math.random. Returns the filtered pool and both sizes.
 */
function excludeFromStartPool(task, held, clearM) {
  task.randomizeStart();
  const before = task.startPool.length;
  task.startPool = task.startPool.filter((p) => held.every((h) => Math.hypot(p.x - h.x, p.y - h.y) >= clearM * task.ppm));
  return { pool: task.startPool, before, after: task.startPool.length };
}

/**
 * A start from `pool` by randomizeStart's rule (drivingTask.js:436-447: the
 * first of up to 30 draws with ≥ 2 km of road, else the one with the most),
 * drawn with `rand` instead of Math.random. Leaves `task` at that start.
 */
function drawStart(task, pool, rand) {
  let best = null, bestReach = -1;
  for (let tries = 0; tries < 30; tries++) {
    const p = pool[Math.floor(rand() * pool.length)];
    task.setStart(p);
    let reach = 0;
    for (const d of task.fromStart.dist) if (d > reach && Number.isFinite(d)) reach = d;
    if (reach >= 2000 * task.ppm) return p;
    if (reach > bestReach) [best, bestReach] = [p, reach];
  }
  task.setStart(best);
  return best;
}

/**
 * `n` routes of minKm..maxKm by road between random through-road starts and
 * destinations (tools/pretrain.js sampleRoutes, returning coordinates).
 */
function sampleRoutes(env, n, seed, minKm, maxKm) {
  const { sim, task } = env;
  sim.setSeed(seed);
  task.cfg.world.maxRouteKm = maxKm;
  const out = [];
  while (out.length < n) {
    task.randomizeStart();
    task.randomizeGoal();
    if (task.legs[0].px >= minKm * 1000 * task.ppm) {
      out.push({ id: `R${out.length + 1}`, start: { x: task.start.x, y: task.start.y }, goal: { x: task.goal.x, y: task.goal.y }, km: +(task.legs[0].px / task.ppm / 1000).toFixed(3) });
    }
  }
  return out;
}

// --- drivers: (agent, inputs) => set the car's controls -------------------------

function controllerDriver(ctrl) {
  return (a, x) => {
    const o = ctrl.act(x);
    a.vehicle.setControls(o.forward, o.left, o.right, o.reverse);
  };
}

/**
 * A driver for an arm spec, built in env's context:
 *   { kind: "net", json }           a network (either head) from toJSON()
 *   { kind: "random", seed }        a fresh network of the task's default shape
 *   { kind: "fsm" | "pid", params } a baseline with cfg.baseline overrides
 *   { kind: "autopilot" }           the map-aware teacher (privileged)
 */
function makeDriver(env, spec) {
  const { sim, cfg, task } = env;
  if (spec.kind === "net") {
    const net = sim.NeuralNetwork.fromJSON(spec.json);
    return (a, x) => sim.driveWithNet(a.vehicle, net, x);
  }
  if (spec.kind === "random") {
    sim.setSeed(spec.seed);
    const net = sim.makeActuatorNet(task, cfg);
    return (a, x) => sim.driveWithNet(a.vehicle, net, x);
  }
  if (spec.kind === "fsm" || spec.kind === "pid") {
    const c = { ...cfg, baseline: { ...cfg.baseline, ...(spec.params || {}) } };
    return controllerDriver(spec.kind === "fsm" ? new sim.FsmController(c) : new sim.PidController(c));
  }
  if (spec.kind === "autopilot") {
    const pilot = new sim.Autopilot(task);
    return (a) => a.vehicle.setAction(pilot.act(a.vehicle));
  }
  throw new Error(`unknown arm kind ${spec.kind}`);
}

/**
 * One run of `drive` from the task's current start until the episode ends.
 * Lane share: of the frames on two-way roads, the share driven left of the
 * centre line (Sri Lanka keeps left), measured as EpisodeTracker does; the
 * tracker itself only counts it when a driving side is set (default: none).
 *
 * Milestone 1 driving-quality measures, over the frames the car survived:
 *   rmsJerk                m/s³, RMS of the frame-to-frame change in acceleration.
 *                          The pedals are binary, so acceleration takes a handful of
 *                          values (+4 throttle, -7 brake, -2 reversing, -0.8 coasting,
 *                          0 at the speed limit, and partial steps where a limit clips
 *                          them, in m/s²) and every pedal change is one spike of up to
 *                          ~660 m/s³ (throttle to brake): it measures how often and how
 *                          hard the pedals switch, not ride comfort.
 *   steerReversalsPer1000  left/right flips between consecutive non-zero steering
 *                          commands, per 1000 frames.
 *   meanAbsLateralM        mean distance (m) of the car's centre from the centre line
 *                          of its road segment.
 *   offCorridorShare       share of frames with the centre beyond its segment's half
 *                          width. Small, since the borders follow the union of the road
 *                          envelopes and leaving every road is a collision: what it
 *                          counts is the car on an overlapping road that the sticky
 *                          projection has not switched to yet.
 *   end                    where the run ended: x, y (px, like pose.x/y), junctionDistM
 *                          (straight line to the nearest node of degree >= 3) and the
 *                          road's highway class, speedLimitKmh, level and onLink.
 * They only read the car after each step, so the run itself is unchanged.
 */
function runEpisode(env, drive, maxSeconds) {
  const { sim, task } = env;
  task.cfg.episode.maxSeconds = maxSeconds;
  const ag = task.makeAgent(task.spawn("start"));
  const segs = task.world.graph.segments;
  const v = ag.vehicle;
  let cause = null, laneFrames = 0, leftFrames = 0;
  let alive = 0, lastSpeed = v.speed, lastAcc = null, jerkSq = 0, jerkFrames = 0;
  let lastSteer = 0, reversals = 0, lateral = 0, offFrames = 0;
  for (let f = 0; !cause; f++) {
    cause = sim.stepAgent(task, ag, f, drive);
    const seg = segs[ag.tracker.segHint];
    if (!cause && seg && !seg.oneWay) {
      const dx = seg.p2.x - seg.p1.x, dy = seg.p2.y - seg.p1.y;
      const cross = dx * (v.y - seg.p1.y) - dy * (v.x - seg.p1.x);
      const along = dx * Math.cos(v.heading) + dy * Math.sin(v.heading);
      laneFrames++;
      if (along >= 0 ? cross < 0 : cross > 0) leftFrames++;
    }
    if (!cause) {
      alive++;
      const acc = v.speed - lastSpeed; // px/frame²
      lastSpeed = v.speed;
      if (lastAcc !== null) {
        jerkSq += (acc - lastAcc) ** 2;
        jerkFrames++;
      }
      lastAcc = acc;
      const steer = v.controls.left ? -1 : v.controls.right ? 1 : 0; // setControls never leaves both on
      if (steer) {
        if (lastSteer && steer !== lastSteer) reversals++;
        lastSteer = steer;
      }
      // Read only: nearestSegment depends on the position, the hint and the roads alone, and its
      // per-car memo is a cache of that answer, so the tracker's own projection next frame is unchanged.
      const near = task.fromStart.nearestSegment(v, ag.tracker.segHint);
      lateral += near.lateral;
      if (near.lateral > near.seg.widthPx / 2) offFrames++;
    }
  }
  const t = ag.tracker, ppm = task.ppm;
  const seconds = t.frames / 60;
  const endSeg = task.fromStart.nearestSegment(v, t.segHint).seg;
  let junctionPx = Infinity;
  for (const p of junctions(task.world.graph)) junctionPx = Math.min(junctionPx, Math.hypot(p.x - v.x, p.y - v.y));
  return {
    progressM: +(t.peakProgress / ppm).toFixed(2),
    cause,
    frames: t.frames,
    collision: cause === "collision",
    travelM: +(t.travel / ppm).toFixed(2),
    meanSpeedKmh: seconds > 0 ? +((t.travel / ppm / seconds) * 3.6).toFixed(2) : 0,
    speedRatio: +t.speedRatio.toFixed(4),
    laneShare: laneFrames ? +(leftFrames / laneFrames).toFixed(4) : null,
    rmsJerk: jerkFrames ? +((Math.sqrt(jerkSq / jerkFrames) * 60 ** 3) / ppm).toFixed(2) : null, // px/frame³ to m/s³
    steerReversalsPer1000: alive ? +((reversals * 1000) / alive).toFixed(2) : null,
    meanAbsLateralM: alive ? +(lateral / alive / ppm).toFixed(3) : null,
    offCorridorShare: alive ? +(offFrames / alive).toFixed(4) : null,
    end: {
      x: +v.x.toFixed(1), y: +v.y.toFixed(1), junctionDistM: +(junctionPx / ppm).toFixed(1),
      highway: endSeg.highway, speedLimitKmh: endSeg.speedLimitKmh, level: endSeg.level || 0, onLink: !!endSeg.link,
    },
  };
}

/** A run from a held-out pose (drive as far as possible, scored from the pose). */
function runFromPose(env, pose, drive, maxSeconds = EVAL_SECONDS) {
  env.task.setStart(pose);
  return runEpisode(env, drive, maxSeconds);
}

/** A run along a route (destination task); adds arrival and the share of the route driven. */
function runRoute(env, route, drive, maxSeconds = ROUTE_SECONDS) {
  const { task } = env;
  task.setStart(route.start);
  task.setGoal(route.goal);
  const legPx = task.legs[0].px;
  const r = runEpisode(env, drive, maxSeconds);
  return { ...r, arrived: r.cause === "goal", share: +Math.min(1, (r.progressM * task.ppm) / legPx).toFixed(4), routeKm: +(legPx / task.ppm / 1000).toFixed(3) };
}

// --- summaries --------------------------------------------------------------------

/**
 * Descriptive statistics of a set of runs, with a bootstrap CI of the mean of `values`.
 * MDBF (mean distance between failures) is the metres driven per collision,
 * total travel / max(1, collisions), so without a collision it is a lower bound.
 * MDBF and the driving-quality measures of runEpisode (a mean over poses of each
 * pose's mean over its runs) get bootstrap CIs that resample poses (or routes),
 * so all the seeds driven from one pose stay together.
 */
function summarise(runs, values, seed, iterations = 2000) {
  const causes = {};
  for (const r of runs) causes[r.cause] = (causes[r.cause] || 0) + 1;
  const mean = (k) => {
    const v = runs.map((r) => r[k]).filter((x) => x !== null && Number.isFinite(x));
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  const byPose = new Map();
  for (const r of runs) {
    const id = r.pose ?? r.route;
    if (!byPose.has(id)) byPose.set(id, []);
    byPose.get(id).push(r);
  }
  const poses = [...byPose.values()];
  const rand = mulberry32(~seed); // a stream of its own, so progressCI keeps its numbers
  const travel = poses.map((rs) => rs.reduce((s, r) => s + r.travelM, 0));
  const crashes = poses.map((rs) => rs.filter((r) => r.collision).length);
  const mdbf = (idx) => idx.reduce((s, i) => s + travel[i], 0) / Math.max(1, idx.reduce((s, i) => s + crashes[i], 0));
  const boot = Array.from({ length: iterations }, () => mdbf(poses.map(() => Math.floor(rand() * poses.length)))).sort((a, b) => a - b);
  const avg = (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
  const overPoses = (k) => {
    const m = poses.map((rs) => avg(rs.map((r) => r[k]).filter(Number.isFinite))).filter(Number.isFinite);
    return { n: m.length, mean: avg(m), ...bootstrapCI(m, rand, iterations) };
  };
  return {
    runs: runs.length,
    progress: describe(values),
    progressCI: bootstrapCI(values, mulberry32(seed), iterations),
    collisionRate: runs.filter((r) => r.collision).length / Math.max(1, runs.length),
    causes,
    meanSpeedKmh: mean("meanSpeedKmh"),
    laneShare: mean("laneShare"),
    meanSeconds: mean("frames") / 60,
    mdbf: { metres: mdbf(poses.map((_, i) => i)), collisions: crashes.reduce((a, b) => a + b, 0), lo: quantile(boot, 0.025), hi: quantile(boot, 0.975) },
    rmsJerk: overPoses("rmsJerk"),
    steerReversalsPer1000: overPoses("steerReversalsPer1000"),
    meanAbsLateralM: overPoses("meanAbsLateralM"),
    offCorridorShare: overPoses("offCorridorShare"),
  };
}

/** Mann–Whitney U and Cliff's delta between two samples. */
function compare(nameA, a, nameB, b) {
  return {
    a: nameA, b: nameB, meanA: describe(a).mean, meanB: describe(b).mean,
    mannWhitney: mannWhitneyU(a, b), cliffsDelta: cliffsDelta(a, b),
  };
}

module.exports = {
  TRAIN_SECONDS, EVAL_SECONDS, ROUTE_SECONDS,
  makeEnv, applyOverrides, nodeInfo, samplePoses, resetStart, excludeFromStartPool, drawStart, sampleRoutes,
  makeDriver, runEpisode, runFromPose, runRoute,
  summarise, holm, compare, describe, bootstrapCI, mulberry32,
};
