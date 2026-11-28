/**
 * run.js — Evaluation protocol for simulator v3 (Kadawatha, Milestone 1 defaults).
 *
 *   V0  world statistics and the held-out poses
 *   V1  baselines: FSM and PID grids tuned on validation poses, a random
 *       network, the autopilot (privileged reference)
 *   V2  GA operators: roulette (Milestone 1) vs tournament vs clone-and-mutate,
 *       with fitness-separation and termination health, and a determinism check
 *   V3  extensions: DAgger (FSM teacher), hybrid (DAgger → evolution), Double DQN
 *   V4  held-out comparison of every champion and baseline on the test poses
 *   V5  ablations: hidden layers, activation, mutation σ, beams
 *   V6  route following on 2–3 km destination routes
 *
 * Usage
 *   node experiments/v3/run.js                    # V0–V6 (V4 reads V1–V3)
 *   node experiments/v3/run.js --smoke            # tiny settings, results in the OS temp dir
 *   node experiments/v3/run.js --only=V2,V5 --jobs=4
 *   node experiments/v3/run.js --manifest         # rebuild run_manifest.json only
 *
 * Training runs fork this file once per seed (a fresh simulator context
 * seeded by the job alone), so results do not depend on --jobs or order.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fork, execSync } = require("child_process");
const H = require("./harness");
const { describe } = require("../harness/stats");

const args = process.argv.slice(2);
const SMOKE = args.includes("--smoke");
const arg = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const ONLY = arg("only")?.split(",") || null;
const OUT = SMOKE ? path.join(os.tmpdir(), "nnac-v3-smoke") : path.join(__dirname, "..", "results_v3");

/* ------------------------------------------------------------------ *
 * Configuration — every number quoted in the report comes from here.
 * ------------------------------------------------------------------ */
const FULL = {
  masterSeed: 2026,
  poses: { nVal: 20, nTest: 40, seed: 2026 ^ 0x5eed },
  bootstrapIterations: 2000,
  baselines: {
    fsm: { fsmBlock: [0.35, 0.45, 0.55, 0.65, 0.75], fsmBrake: [0.75, 0.85, 0.95], fsmAsymmetry: [0.1, 0.25, 0.5] },
    pid: { pidKp: [0.8, 1.5, 2.2, 3.5, 5, 8], pidDeadband: [0.02, 0.05, 0.08, 0.15], pidBrake: [0.75, 0.85, 0.95] },
    randomSeeds: [11, 22, 33, 44, 55],
  },
  ga: { operators: ["roulette", "tournament", "clone"], seeds: [11, 22, 33, 44, 55], population: 100, generations: 30, determinismSeed: 11 },
  dagger: { seeds: [11, 22, 33, 44, 55] },
  hybrid: { seeds: [11, 22, 33, 44, 55], generations: 15 },
  dqn: { seeds: [11, 22, 33], frames: 60000 },
  ablation: { seeds: [11, 22, 33], population: 100, generations: 20 },
  route: {
    seeds: [31, 32], generations: 45, snapshotGeneration: 10, validateFrom: 20,
    validation: { n: 20, seed: 7777, minKm: 1.5, maxKm: 3 },
    test: { n: 30, seed: 9001, minKm: 2, maxKm: 3 },
  },
  jobs: 4,
  trims: [
    "V3: Double DQN trains for 60,000 frames per seed instead of the 120,000 of tools/pretrain.js (about 18 CPU-minutes per seed); ε reaches its floor after about 11,000 frames (60,000 decisions by 16 cars deciding every 3 frames).",
    "V6: the route champion is trained with 2 seeds (31, 32) instead of the 4 of tools/pretrain.js, to stay within the CPU budget; the best of the 2 on the 20 validation routes is kept, as tools/pretrain.js does with its 4.",
    "V6: the GA-from-scratch arm is each route seed's best genome after generation 10 of the same run (a snapshot), not a separate run.",
  ],
  notes: [
    "Champion of a GA run = EvolutionTrainer.bestNet: replaced only when a generation's best beats the stored fitness by more than 1 %, so bestFitness can sit slightly below the highest per-generation best in the history.",
    "Training runs are capped at 120 s, so the best genomes at the training start reach a ceiling of about 1.65 km (the distance drivable in 120 s under the speed limits); best-ever training fitness then no longer separates the arms, the held-out poses do.",
    "DAgger teacherProgress30 counts only runs the teacher drove alone (β = 1 for every decision); with β halving each iteration few such runs end, so it is mostly null; the teacher's own performance is the FSM (app defaults) arm of V1 and V4.",
    "Runtimes were measured on a shared laptop with other workloads running (load average up to ~300 at times); wall and CPU seconds are indicative only.",
  ],
};
const SMOKE_CFG = {
  ...FULL,
  poses: { nVal: 3, nTest: 4, seed: FULL.poses.seed },
  bootstrapIterations: 200,
  baselines: { fsm: { fsmBlock: [0.35, 0.55], fsmBrake: [0.75], fsmAsymmetry: [0.25] }, pid: { pidKp: [0.8, 3.5], pidDeadband: [0.05], pidBrake: [0.95] }, randomSeeds: [11, 22] },
  ga: { operators: ["roulette", "tournament", "clone"], seeds: [11, 22], population: 12, generations: 3, determinismSeed: 11 },
  dagger: { seeds: [11], iterations: 1, samplesPerIter: 1500 },
  hybrid: { seeds: [11], generations: 2, iterations: 1, samplesPerIter: 1500 },
  dqn: { seeds: [11], frames: 3000, warmup: 500 },
  ablation: { seeds: [11], population: 12, generations: 2 },
  route: { ...FULL.route, seeds: [31], generations: 4, snapshotGeneration: 2, validateFrom: 4, population: 12, validation: { ...FULL.route.validation, n: 3 }, test: { ...FULL.route.test, n: 3 } },
  trims: [],
};
const CONFIG = SMOKE ? SMOKE_CFG : FULL;
CONFIG.jobs = +(arg("jobs") || CONFIG.jobs);

/** Settings directions switch on, from tools/pretrain.js routeConfig (copied: requiring that file runs it). */
function routeConfig(cfg) {
  Object.assign(cfg.episode, { task: "destination", goalMode: "both" });
  Object.assign(cfg.sensors, { guidance: "route", speed: true });
  cfg.net.activation = "tanh";
  Object.assign(cfg.evo, { adaptive: false, mutationRate: 0.05, mutationSigma: 0.2, eliteCount: 5 });
}

const r2 = (x) => (Number.isFinite(x) ? +x.toFixed(2) : x);
const netJson = (net) => JSON.parse(JSON.stringify(net.toJSON()));

/* ------------------------------------------------------------------ *
 * Jobs — each runs in its own forked process
 * ------------------------------------------------------------------ */

/**
 * Step an EvolutionTrainer through `generations` generations, recording per
 * generation: best and mean fitness, termination shares, the number of
 * distinct fitness values (0.01 m) and the median run length.
 */
function evolve(tr, generations) {
  const history = [];
  for (let gen = tr.generation; gen <= generations; gen++) {
    let agents = tr.agents;
    while (tr.generation === gen) {
      agents = tr.agents; // the generation's cars, before the last step replaces them
      tr.step();
    }
    const fits = agents.map((a) => tr.fitness(a));
    const frames = agents.map((a) => a.tracker.frames).sort((a, b) => a - b);
    const h = tr.history[tr.history.length - 1];
    const causes = {};
    for (const [k, v] of Object.entries(h.causes)) causes[k] = +v.toFixed(4);
    history.push({
      gen, best: r2(h.best), mean: r2(h.mean), bestEver: r2(tr.bestFitness), causes,
      distinct: new Set(fits.map((f) => f.toFixed(2))).size,
      medianSeconds: r2(frames[frames.length >> 1] / 60), sigmaNext: +tr.sigma.toFixed(4),
    });
  }
  return history;
}

/** The champion on the validation poses, in a separate evaluation context. */
function evalOnPoses(json, poses, overrides) {
  if (!poses?.length) return null;
  const ev = H.makeEnv(CONFIG.masterSeed, (cfg, sim) => H.applyOverrides(sim, cfg, overrides));
  const drive = H.makeDriver(ev, { kind: "net", json });
  return poses.map((p) => ({ pose: p.id, ...H.runFromPose(ev, p, drive) }));
}

const JOBS = {
  /** Neuroevolution from scratch at the training start (Milestone 1: the same start every generation). */
  ga({ seed, selection, population, generations, hidden = null, overrides = {}, valPoses }) {
    const { sim, cfg, task } = H.makeEnv(seed, (c, s) => {
      Object.assign(c.evo, { population, selection });
      H.applyOverrides(s, c, overrides);
    });
    const tr = new sim.EvolutionTrainer(task, cfg, {});
    if (hidden && !hidden.length) {
      // No hidden layer: Config's layer list cannot be empty, so the population is built here.
      tr.population = [];
      for (let i = 0; i < population; i++) {
        const net = new sim.NeuralNetwork([task.inputSize(), 4], { hidden: cfg.net.activation });
        net.meta = { head: "actuators4", inputSpec: task.inputSpec() };
        tr.population.push(net);
      }
    }
    tr.start();
    const history = evolve(tr, generations);
    const champion = netJson(tr.bestNet);
    return { seed, selection, parameters: tr.bestNet.paramCount(), bestFitness: r2(tr.bestFitness), history, champion, val: evalOnPoses(champion, valPoses, overrides) };
  },

  /** DAgger with the default teacher (the FSM with the app's baseline settings). */
  dagger({ seed, iterations, samplesPerIter, valPoses }) {
    const { sim, cfg, task } = H.makeEnv(seed, (c) => {
      if (iterations) c.il.iterations = iterations;
      if (samplesPerIter) c.il.samplesPerIter = samplesPerIter;
    });
    const tr = new sim.ImitationTrainer(task, cfg, { budgetMs: Infinity });
    tr.start();
    let frames = 0;
    while (tr.phase !== "evaluate") {
      tr.step();
      frames++;
    }
    const n = tr.studentRuns.length;
    while (tr.studentRuns.length < n + 30) tr.step(); // as tools/pretrain.js: 30 runs the student drives alone
    const champion = netJson(tr.net);
    return {
      seed, teacher: tr.teacherKind, framesToTrain: frames, samples: tr.data.size + tr.data.valSize,
      lossHistory: tr.lossHistory.map((h) => ({ train: +h.train.toFixed(4), val: +h.val.toFixed(4), acc: +h.acc.toFixed(4), actAcc: +h.actAcc.toFixed(4) })),
      iterHistory: tr.iterHistory.map((h) => ({ student: r2(h.student), teacher: r2(h.teacher) })),
      studentProgress30: r2(tr.studentProgress(30)), teacherProgress30: r2(tr.teacherProgress(30)),
      champion, val: evalOnPoses(champion, valPoses),
    };
  },

  /** DAgger pre-training, then evolution seeded with the student (as tools/pretrain.js hybrid). */
  hybrid({ seed, generations, iterations, samplesPerIter, valPoses }) {
    const { sim, cfg, task } = H.makeEnv(seed, (c) => {
      if (iterations) c.il.iterations = iterations;
      if (samplesPerIter) c.il.samplesPerIter = samplesPerIter;
    });
    const tr = new sim.HybridTrainer(task, cfg, { budgetMs: Infinity });
    tr.start();
    const il = tr.inner;
    while (tr.phase !== "evolution") tr.step();
    const last = il.lossHistory[il.lossHistory.length - 1];
    const history = evolve(tr.inner, generations);
    const champion = netJson(tr.inner.bestNet);
    return {
      seed, imitation: { valAccuracy: +last.acc.toFixed(4), studentProgress: r2(il.studentProgress(30)) },
      bestFitness: r2(tr.inner.bestFitness), history, champion, val: evalOnPoses(champion, valPoses),
    };
  },

  /** Double DQN for a fixed number of frames (16 parallel cars); the greedy online network is the champion. */
  dqn({ seed, frames, warmup, valPoses }) {
    const { sim, cfg, task } = H.makeEnv(seed, (c) => {
      if (warmup) c.rl.warmup = warmup;
    });
    const tr = new sim.DQNTrainer(task, cfg, { budgetMs: Infinity });
    tr.start();
    for (let f = 0; f < frames; f++) tr.step();
    const eps = tr.episodes;
    const ma = sim.movingAverage(eps.map((e) => e.metres), 100);
    const window = (a) => ({ episodes: a.length, metres: r2(a.reduce((s, e) => s + e.metres, 0) / Math.max(1, a.length)), ret: +(a.reduce((s, e) => s + e.ret, 0) / Math.max(1, a.length)).toFixed(3) });
    const causes = {};
    for (const e of eps.slice(-200)) causes[e.cause] = (causes[e.cause] || 0) + 1;
    const champion = netJson(tr.online);
    return {
      seed, frames, episodes: eps.length, updates: tr.updates, transitions: tr.transitions,
      first100: window(eps.slice(0, 100)), last100: window(eps.slice(-100)), causesLast200: causes,
      progressMA100: Array.from(sim.downsample(ma, 200), r2),
      tdLoss: Array.from(sim.downsample(tr.tdLoss, 200), (x) => +x.toFixed(5)),
      champion, val: evalOnPoses(champion, valPoses),
    };
  },

  /**
   * One seed of the route champion, as tools/pretrain.js trainRoute: a new
   * start and destination every generation, routes growing from 0.8 to 3 km
   * over 35 generations, runs limited to 60 s + 150 s per km; from generation
   * 20, every 5 generations the two best genomes drive the validation routes
   * and the one with the most arrivals (then progress) is kept. Also keeps
   * the best genome after `snapshotGeneration` (GA from scratch, early).
   */
  route({ seed, generations, snapshotGeneration, validateFrom, population, validation }) {
    const { sim, cfg, task } = H.makeEnv(seed, (c) => {
      routeConfig(c);
      if (population) c.evo.population = population;
    });
    const v = H.makeEnv(1, routeConfig);
    const val = H.sampleRoutes(v, validation.n, validation.seed, validation.minKm, validation.maxKm);
    const validate = (net) => {
      const drive = H.makeDriver(v, { kind: "net", json: netJson(net) });
      let arrivals = 0, share = 0;
      for (const r of val) {
        const run = H.runRoute(v, r, drive);
        if (run.arrived) arrivals++;
        share += run.share / val.length;
      }
      return { arrivals, share };
    };
    const stage = (gen) => {
      cfg.world.maxRouteKm = 0.8 + 2.2 * Math.min(1, (gen - 1) / 35);
      cfg.episode.maxSeconds = Math.round(60 + 150 * cfg.world.maxRouteKm);
    };
    stage(1);
    const tr = new sim.EvolutionTrainer(task, cfg, {});
    tr.start();
    let best = null, snapshot = null;
    const checks = [];
    const history = [];
    for (let gen = 1; gen <= generations; gen++) {
      stage(gen + 1); // the next route is drawn when this generation ends
      history.push(...evolve(tr, gen));
      if (gen === snapshotGeneration) snapshot = netJson(tr.bestNet);
      if (gen < validateFrom || (gen % 5 && gen !== generations)) continue;
      for (const net of tr.population.slice(0, 2)) { // elites: this generation's two best
        const r = validate(net);
        checks.push({ gen, arrivals: r.arrivals, share: +r.share.toFixed(4) });
        if (!best || r.arrivals > best.arrivals || (r.arrivals === best.arrivals && r.share > best.share)) best = { ...r, gen, json: netJson(net) };
      }
    }
    return { seed, history, checks, best: { gen: best.gen, arrivals: best.arrivals, share: +best.share.toFixed(4) }, champion: best.json, snapshot, validationRoutes: val };
  },

  /**
   * Evaluate arms on poses (explore task) or routes (destination task).
   * arms: [{ arm, seed, spec }]; returns one record per arm and pose/route.
   */
  eval({ arms, poses, routes, overrides = {}, route = false }) {
    const env = H.makeEnv(CONFIG.masterSeed, (cfg, sim) => {
      if (route) routeConfig(cfg);
      H.applyOverrides(sim, cfg, overrides);
    });
    const out = [];
    for (const a of arms) {
      const drive = H.makeDriver(env, a.spec);
      for (const p of route ? routes : poses) {
        const r = route ? H.runRoute(env, p, drive) : H.runFromPose(env, p, drive);
        out.push({ arm: a.arm, seed: a.seed ?? null, [route ? "route" : "pose"]: p.id, ...r });
      }
    }
    return out;
  },
};

/** Run jobs in forked processes, at most CONFIG.jobs at once; results in job order. */
function runJobs(jobs) {
  return new Promise((resolve, reject) => {
    const out = new Array(jobs.length);
    let next = 0, active = 0, done = 0;
    const launch = () => {
      while (active < CONFIG.jobs && next < jobs.length) {
        const i = next++;
        active++;
        const child = fork(__filename, [], { env: { ...process.env, V3_JOB: "1" } });
        child.once("message", (msg) => (out[i] = msg));
        child.once("exit", (code) => {
          active--;
          if (code || !out[i]) return reject(new Error(`job ${i} (${jobs[i].kind}) stopped (exit ${code})`));
          if (++done === jobs.length) resolve(out);
          else launch();
        });
        child.send(jobs[i]);
      }
    };
    if (!jobs.length) resolve(out);
    else launch();
  });
}

/** Job CPU time adds up in the parent through each result's cpuMs. */
function cpuSeconds(results) {
  return results.reduce((s, r) => s + (r.cpuMs || 0), 0) / 1000;
}

/* ------------------------------------------------------------------ *
 * Experiments
 * ------------------------------------------------------------------ */
let posesMemo = null;
function poses() {
  if (!posesMemo) posesMemo = H.samplePoses(H.makeEnv(CONFIG.masterSeed), CONFIG.poses);
  return posesMemo;
}

function writeJson(name, obj) {
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, name);
  fs.writeFileSync(file, JSON.stringify(obj, null, 1));
  console.log(`  -> ${file}`);
}

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(OUT, name), "utf8"));
}

/** Pose-wise means over seeds: one value per (arm, pose). */
function poseMeans(records, ids, key = "progressM", idKey = "pose") {
  const out = {};
  for (const arm of [...new Set(records.map((r) => r.arm))]) {
    out[arm] = ids.map((id) => {
      const rs = records.filter((r) => r.arm === arm && r[idKey] === id);
      return r2(rs.reduce((s, r) => s + r[key], 0) / rs.length);
    });
  }
  return out;
}

function armSummaries(records, means, salt) {
  const out = {};
  Object.keys(means).forEach((arm, i) => {
    out[arm] = H.summarise(records.filter((r) => r.arm === arm), means[arm], CONFIG.masterSeed ^ salt ^ (i * 7919), CONFIG.bootstrapIterations);
  });
  return out;
}

/** Every pair of arms: Mann–Whitney U and Cliff's delta on the pose means, Holm-adjusted p. */
function pairwise(means) {
  const arms = Object.keys(means);
  const rows = [];
  for (let i = 0; i < arms.length; i++) for (let j = i + 1; j < arms.length; j++) rows.push(H.compare(arms[i], means[arms[i]], arms[j], means[arms[j]]));
  const adj = H.holm(rows.map((r) => r.mannWhitney.p));
  rows.forEach((r, k) => (r.pHolm = adj[k]));
  return rows;
}

/** Wall clock and this process's CPU at the start of an experiment. */
const clock = () => ({ wall: Date.now(), cpu: process.cpuUsage() });

/** Runtime of an experiment: wall seconds, and CPU seconds of this process plus its jobs. */
function meta(t0, jobCpu, extra = {}) {
  const u = process.cpuUsage(t0.cpu);
  return { wallSeconds: r2((Date.now() - t0.wall) / 1000), cpuSeconds: r2(jobCpu + (u.user + u.system) / 1e6), ...extra };
}

// --- V0 -------------------------------------------------------------------------
async function V0() {
  console.log("\n[V0] World statistics");
  const t0 = clock();
  const env = H.makeEnv(CONFIG.masterSeed);
  const { sim, world, task } = env;
  const g = world.graph, ppm = task.ppm;
  const km = (px) => px / ppm / 1000;
  const len = (s) => Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y);
  const tally = (key) => {
    const out = {};
    for (const s of g.segments) {
      const t = (out[s[key]] ||= { segments: 0, km: 0 });
      t.segments++;
      t.km += km(len(s));
    }
    for (const t of Object.values(out)) t.km = +t.km.toFixed(3);
    return out;
  };
  const oneWay = g.segments.filter((s) => s.oneWay);
  const { degree } = H.nodeInfo(g);
  const degreeHistogram = {};
  for (const p of g.points) degreeHistogram[degree.get(p) || 0] = (degreeHistogram[degree.get(p) || 0] || 0) + 1;
  const reach = (respectOneWay) => {
    const f = new sim.RouteField(g, { respectOneWay });
    f.setGoal(task.start, { forward: true });
    let n = 0, max = 0, kmSum = 0;
    for (const d of f.dist) if (Number.isFinite(d)) (n++, (max = Math.max(max, d)));
    for (const s of g.segments) if (Number.isFinite(f.dist[f.pointIndex.get(s.p1)]) || Number.isFinite(f.dist[f.pointIndex.get(s.p2)])) kmSum += km(len(s));
    return { nodes: n, nodeShare: +(n / g.points.length).toFixed(4), roadKm: +kmSum.toFixed(2), farthestKm: +km(max).toFixed(3) };
  };
  const levels = world.levels.map((l) => ({ level: l.level, segments: l.segments.length, km: +l.segments.reduce((s, x) => s + km(len(x)), 0).toFixed(3) }));
  const startSeg = g.getSegmentsWithPoint(task.start)[0];
  const p = poses();
  const out = {
    meta: meta(t0, 0),
    map: world.mapData.meta.id, name: world.mapData.meta.name, center: world.mapData.meta.center, radiusM: world.mapData.meta.radiusM,
    fetchedAt: world.mapData.meta.fetchedAt, pixelsPerMeter: ppm,
    nodes: g.points.length, segments: g.segments.length, roadKm: +g.segments.reduce((s, x) => s + km(len(x)), 0).toFixed(2),
    ways: new Set(g.segments.map((s) => s.wayId)).size, namedRoads: new Set(g.segments.filter((s) => s.name).map((s) => s.name)).size,
    byClass: tally("highway"), bySpeedLimitKmh: tally("speedLimitKmh"),
    speedTaggedSegments: g.segments.filter((s) => s.speedTagged).length,
    links: g.segments.filter((s) => s.link).length,
    oneWay: { segments: oneWay.length, km: +oneWay.reduce((s, x) => s + km(len(x)), 0).toFixed(3) },
    levels, separatedSegments: world.separated,
    borders: { segments: world.roadBorders.length, km: +world.roadBorders.reduce((s, b) => s + km(len(b)), 0).toFixed(2) },
    buildings: world.buildings.length, areas: world.areas.length, rails: world.rails.length,
    extentKm: { width: +km(world.bounds.maxX - world.bounds.minX).toFixed(3), height: +km(world.bounds.maxY - world.bounds.minY).toFixed(3) },
    bounds: world.bounds,
    degreeHistogram,
    reachability: { twoWay: reach(false), oneWayRespected: reach(true) },
    trainingStart: { x: task.start.x, y: task.start.y, heading: +task.startPose.heading.toFixed(4), highway: startSeg?.highway, name: startSeg?.name, degree: degree.get(task.start) },
    poses: { rule: "degree >= 2 node on a two-way through road (no one-way, service or living street; 80 m clear of one-way roads), reachable from the training start, >= 2 km of road from it, >= 250 m from the training start and >= 150 m from each other; seeded shuffle", seed: CONFIG.poses.seed, candidates: p.candidates, val: p.val, test: p.test },
  };
  console.log(`  ${out.nodes} nodes, ${out.segments} segments, ${out.roadKm} km; ${out.oneWay.segments} one-way; ${levels.length} levels; ${out.borders.segments} borders; poses ${p.val.length}+${p.test.length} of ${p.candidates}`);
  writeJson("v0_world.json", out);
  return out;
}

// --- V1 -------------------------------------------------------------------------
function grid(spec) {
  let out = [{}];
  for (const [k, vals] of Object.entries(spec)) out = out.flatMap((o) => vals.map((v) => ({ ...o, [k]: v })));
  return out;
}

const chunks = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

async function V1() {
  console.log("\n[V1] Baselines on the validation poses");
  const t0 = clock();
  const val = poses().val;
  const b = CONFIG.baselines;
  const fsm = grid(b.fsm), pid = grid(b.pid);
  const arms = [
    ...fsm.map((params, i) => ({ arm: `fsm#${i}`, spec: { kind: "fsm", params } })),
    ...pid.map((params, i) => ({ arm: `pid#${i}`, spec: { kind: "pid", params } })),
    ...b.randomSeeds.map((seed) => ({ arm: "Random network", seed, spec: { kind: "random", seed } })),
    { arm: "Autopilot (privileged)", spec: { kind: "autopilot" } },
  ];
  const results = await runJobs(chunks(arms, 8).map((a) => ({ kind: "eval", arms: a, poses: val })));
  const records = results.flatMap((r) => r.records);
  const ids = val.map((p) => p.id);
  const score = (prefix, params) => params.map((pr, i) => {
    const rs = records.filter((r) => r.arm === `${prefix}#${i}`);
    const v = rs.map((r) => r.progressM);
    return { params: pr, valMean: r2(describe(v).mean), valMedian: r2(describe(v).median), collisions: rs.filter((r) => r.collision).length, progress: v };
  });
  const fsmGrid = score("fsm", fsm), pidGrid = score("pid", pid);
  const best = (rows) => rows.reduce((a, x) => (x.valMean > a.valMean ? x : a)); // first on ties
  const app = (rows, cfgKeys) => rows.find((r) => Object.entries(r.params).every(([k, v]) => v === cfgKeys[k])) || null;
  const defaults = H.makeEnv(CONFIG.masterSeed).cfg.baseline;
  const tuned = { fsm: best(fsmGrid), pid: best(pidGrid) };
  const appRows = { fsm: app(fsmGrid, defaults), pid: app(pidGrid, defaults) };

  // Arm records for the summary table (app defaults and tuned point at grid rows).
  const named = [];
  const pick = (name, prefix, rows, row) => {
    if (!row) return;
    const i = rows.indexOf(row);
    for (const r of records.filter((x) => x.arm === `${prefix}#${i}`)) named.push({ ...r, arm: name });
  };
  pick("FSM (app defaults)", "fsm", fsmGrid, appRows.fsm);
  pick("FSM (tuned)", "fsm", fsmGrid, tuned.fsm);
  pick("PID (app defaults)", "pid", pidGrid, appRows.pid);
  pick("PID (tuned)", "pid", pidGrid, tuned.pid);
  named.push(...records.filter((r) => r.arm === "Random network" || r.arm === "Autopilot (privileged)"));
  const means = poseMeans(named, ids);
  const out = {
    meta: meta(t0, cpuSeconds(results), { jobs: results.length }),
    config: { valPoses: ids, maxSeconds: H.EVAL_SECONDS, grids: { fsm: b.fsm, pid: b.pid }, randomSeeds: b.randomSeeds, appDefaults: defaults, selection: "highest mean progress on the validation poses (first on ties)" },
    tuned: { fsm: { params: tuned.fsm.params, valMean: tuned.fsm.valMean }, pid: { params: tuned.pid.params, valMean: tuned.pid.valMean } },
    fsmGrid, pidGrid,
    summary: armSummaries(named, means, 0x51),
    poseMeans: means,
    records: named,
  };
  for (const [arm, s] of Object.entries(out.summary)) console.log(`  ${arm.padEnd(24)} ${s.progress.mean.toFixed(0)} m [${s.progressCI.lo.toFixed(0)}, ${s.progressCI.hi.toFixed(0)}], collisions ${(s.collisionRate * 100).toFixed(0)}%`);
  console.log(`  tuned FSM ${JSON.stringify(tuned.fsm.params)}; tuned PID ${JSON.stringify(tuned.pid.params)}`);
  writeJson("v1_baselines.json", out);
  return out;
}

// --- V2 -------------------------------------------------------------------------
function trainingSummary(runs, valIds, salt) {
  const bestEver = runs.map((r) => r.bestFitness);
  const valMeans = runs.map((r) => (r.val ? describe(r.val.map((x) => x.progressM)).mean : NaN));
  const hist = runs.map((r) => r.history);
  const lastGen = hist.map((h) => h[h.length - 1]);
  const meanOf = (a) => r2(a.reduce((s, x) => s + x, 0) / a.length);
  const causes = {};
  for (const g of lastGen) for (const [k, v] of Object.entries(g.causes)) causes[k] = (causes[k] || 0) + v / lastGen.length;
  const rand = H.mulberry32(CONFIG.masterSeed ^ salt);
  return {
    seeds: runs.length,
    bestEver: { ...describe(bestEver), ci: H.bootstrapCI(bestEver, rand, CONFIG.bootstrapIterations) },
    valMean: { ...describe(valMeans), ci: H.bootstrapCI(valMeans, rand, CONFIG.bootstrapIterations) },
    distinctFitness: { firstGen: meanOf(hist.map((h) => h[0].distinct)), lastGen: meanOf(lastGen.map((g) => g.distinct)), meanOverGens: meanOf(hist.map((h) => h.reduce((s, g) => s + g.distinct, 0) / h.length)) },
    lastGenCauses: Object.fromEntries(Object.entries(causes).map(([k, v]) => [k, +v.toFixed(4)])),
    lastGenMean: meanOf(lastGen.map((g) => g.mean)),
    lastGenMedianSeconds: meanOf(lastGen.map((g) => g.medianSeconds)),
    valPoses: valIds,
  };
}

async function V2() {
  console.log("\n[V2] GA operators");
  const t0 = clock();
  const { operators, seeds, population, generations, determinismSeed } = CONFIG.ga;
  const val = poses().val;
  const jobs = [];
  for (const selection of operators) for (const seed of seeds) jobs.push({ kind: "ga", seed, selection, population, generations, valPoses: val });
  for (const selection of operators) jobs.push({ kind: "ga", seed: determinismSeed, selection, population, generations, repeat: true });
  const results = await runJobs(jobs);
  const runs = results.filter((r, i) => !jobs[i].repeat);
  const determinism = operators.map((selection) => {
    const a = runs.find((r) => r.selection === selection && r.seed === determinismSeed);
    const b = results.find((r, i) => jobs[i].repeat && r.selection === selection);
    return {
      selection, seed: determinismSeed,
      identicalHistory: JSON.stringify(a.history) === JSON.stringify(b.history),
      identicalChampion: JSON.stringify(a.champion) === JSON.stringify(b.champion),
    };
  });
  const summary = {}, ops = {};
  operators.forEach((op, i) => {
    const rs = runs.filter((r) => r.selection === op);
    summary[op] = trainingSummary(rs, val.map((p) => p.id), 0x200 + i);
    ops[op] = rs;
  });
  const comparisons = [];
  for (let i = 0; i < operators.length; i++) {
    for (let j = i + 1; j < operators.length; j++) {
      const [a, b] = [ops[operators[i]], ops[operators[j]]];
      comparisons.push({ metric: "best-ever training fitness (per seed)", ...H.compare(operators[i], a.map((r) => r.bestFitness), operators[j], b.map((r) => r.bestFitness)) });
      const vm = (rs) => rs.map((r) => describe(r.val.map((x) => x.progressM)).mean);
      comparisons.push({ metric: "mean validation progress (per seed)", ...H.compare(operators[i], vm(a), operators[j], vm(b)) });
    }
  }
  const out = {
    meta: meta(t0, cpuSeconds(results), { jobs: results.length }),
    config: { operators, seeds, population, generations, trainingSeconds: H.TRAIN_SECONDS, start: "training start every generation (episode.goalMode fixed, Milestone 1)", evo: H.makeEnv(CONFIG.masterSeed).cfg.evo, valPoses: val.map((p) => p.id), evalSeconds: H.EVAL_SECONDS },
    summary, comparisons, determinism, runs,
  };
  for (const op of operators) {
    const s = summary[op];
    console.log(`  ${op.padEnd(11)} best-ever ${s.bestEver.mean.toFixed(0)} m [${s.bestEver.ci.lo.toFixed(0)}, ${s.bestEver.ci.hi.toFixed(0)}], val ${s.valMean.mean.toFixed(0)} m, distinct ${s.distinctFitness.meanOverGens}/${population}`);
  }
  console.log(`  determinism: ${determinism.map((d) => `${d.selection} ${d.identicalHistory && d.identicalChampion ? "identical" : "DIFFERENT"}`).join(", ")}`);
  writeJson("v2_ga_operators.json", out);
  return out;
}

// --- V3 -------------------------------------------------------------------------
async function V3() {
  console.log("\n[V3] Extensions: DAgger, hybrid, Double DQN");
  const t0 = clock();
  const val = poses().val;
  const { dagger, hybrid, dqn } = CONFIG;
  const jobs = [
    ...dqn.seeds.map((seed) => ({ kind: "dqn", seed, frames: dqn.frames, warmup: dqn.warmup, valPoses: val })),
    ...hybrid.seeds.map((seed) => ({ kind: "hybrid", seed, generations: hybrid.generations, iterations: hybrid.iterations, samplesPerIter: hybrid.samplesPerIter, valPoses: val })),
    ...dagger.seeds.map((seed) => ({ kind: "dagger", seed, iterations: dagger.iterations, samplesPerIter: dagger.samplesPerIter, valPoses: val })),
  ];
  const results = await runJobs(jobs);
  const by = (k) => results.filter((r, i) => jobs[i].kind === k);
  const valSummary = (rs, salt) => {
    const v = rs.map((r) => describe(r.val.map((x) => x.progressM)).mean);
    return { ...describe(v), ci: H.bootstrapCI(v, H.mulberry32(CONFIG.masterSeed ^ salt), CONFIG.bootstrapIterations) };
  };
  const cfg = H.makeEnv(CONFIG.masterSeed).cfg;
  const out = {
    meta: meta(t0, cpuSeconds(results), { jobs: results.length }),
    config: {
      dagger: { seeds: dagger.seeds, il: cfg.il, teacher: "fsm", teacherParams: cfg.baseline },
      hybrid: { seeds: hybrid.seeds, generations: hybrid.generations, note: "DAgger with the il defaults, then evolution with the evo defaults seeded with the student" },
      dqn: { seeds: dqn.seeds, frames: dqn.frames, rl: cfg.rl },
      trainingSeconds: H.TRAIN_SECONDS, valPoses: val.map((p) => p.id), evalSeconds: H.EVAL_SECONDS,
    },
    summary: {
      dagger: { valMean: valSummary(by("dagger"), 0x301), valAccuracy: describe(by("dagger").map((r) => r.lossHistory[r.lossHistory.length - 1].acc)), studentProgress30: describe(by("dagger").map((r) => r.studentProgress30)), teacherProgress30: describe(by("dagger").map((r) => r.teacherProgress30)) },
      hybrid: { valMean: valSummary(by("hybrid"), 0x302), bestEver: describe(by("hybrid").map((r) => r.bestFitness)) },
      dqn: { valMean: valSummary(by("dqn"), 0x303), last100Metres: describe(by("dqn").map((r) => r.last100.metres)), first100Metres: describe(by("dqn").map((r) => r.first100.metres)) },
    },
    dagger: by("dagger"), hybrid: by("hybrid"), dqn: by("dqn"),
  };
  for (const [k, s] of Object.entries(out.summary)) console.log(`  ${k.padEnd(7)} val ${s.valMean.mean.toFixed(0)} m [${s.valMean.ci.lo.toFixed(0)}, ${s.valMean.ci.hi.toFixed(0)}]`);
  writeJson("v3_extensions.json", out);
  return out;
}

// --- V4 -------------------------------------------------------------------------
const OPERATOR_NAMES = { roulette: "GA roulette (Milestone 1)", tournament: "GA tournament", clone: "GA clone-and-mutate (v2.1)" };

async function V4() {
  console.log("\n[V4] Held-out comparison on the test poses");
  const t0 = clock();
  const test = poses().test;
  const v1 = readJson("v1_baselines.json"), v2 = readJson("v2_ga_operators.json"), v3 = readJson("v3_extensions.json");
  const arms = [
    ...v2.runs.map((r) => ({ arm: OPERATOR_NAMES[r.selection], seed: r.seed, spec: { kind: "net", json: r.champion } })),
    ...v3.dagger.map((r) => ({ arm: "DAgger (FSM teacher)", seed: r.seed, spec: { kind: "net", json: r.champion } })),
    ...v3.hybrid.map((r) => ({ arm: "Hybrid (DAgger → GA)", seed: r.seed, spec: { kind: "net", json: r.champion } })),
    ...v3.dqn.map((r) => ({ arm: "Double DQN", seed: r.seed, spec: { kind: "net", json: r.champion } })),
    { arm: "FSM (tuned)", spec: { kind: "fsm", params: v1.tuned.fsm.params } },
    { arm: "PID (tuned)", spec: { kind: "pid", params: v1.tuned.pid.params } },
    { arm: "FSM (app defaults)", spec: { kind: "fsm", params: {} } },
    { arm: "PID (app defaults)", spec: { kind: "pid", params: {} } },
    ...v1.config.randomSeeds.map((seed) => ({ arm: "Random network", seed, spec: { kind: "random", seed } })),
    { arm: "Autopilot (privileged)", spec: { kind: "autopilot" } },
  ];
  const results = await runJobs(chunks(arms, 2).map((a) => ({ kind: "eval", arms: a, poses: test })));
  const records = results.flatMap((r) => r.records);
  const ids = test.map((p) => p.id);
  const means = poseMeans(records, ids);
  const summary = armSummaries(records, means, 0x400);
  // Spread across training seeds: each seed's mean over the test poses.
  for (const arm of Object.keys(summary)) {
    const seeds = [...new Set(records.filter((r) => r.arm === arm).map((r) => r.seed))];
    if (seeds.length > 1) summary[arm].perSeedMeans = seeds.map((s) => ({ seed: s, mean: r2(describe(records.filter((r) => r.arm === arm && r.seed === s).map((r) => r.progressM)).mean) }));
  }
  const out = {
    meta: meta(t0, cpuSeconds(results), { jobs: results.length }),
    config: { testPoses: ids, maxSeconds: H.EVAL_SECONDS, aggregation: "per arm, the mean over training seeds at each pose; CIs, tests and effect sizes over the 40 pose means", tests: "two-sided Mann–Whitney U (normal approximation, tie-corrected), Holm-adjusted over all pairs; Cliff's delta" },
    summary, poseMeans: means, comparisons: pairwise(means), records,
  };
  for (const [arm, s] of Object.entries(summary)) console.log(`  ${arm.padEnd(28)} ${s.progress.mean.toFixed(0)} m [${s.progressCI.lo.toFixed(0)}, ${s.progressCI.hi.toFixed(0)}], collisions ${(s.collisionRate * 100).toFixed(0)}%`);
  writeJson("v4_heldout.json", out);
  return out;
}

// --- V5 -------------------------------------------------------------------------
async function V5() {
  console.log("\n[V5] Ablations");
  const t0 = clock();
  const val = poses().val;
  const { seeds, population, generations } = CONFIG.ablation;
  const variants = [
    { id: "default", name: "Milestone 1: 5-12-10-4 step, σ 0.3, 5 beams" },
    { id: "h0", name: "no hidden layer (5-4)", hidden: [] },
    { id: "h6", name: "one hidden layer (5-6-4)", overrides: { "net.hidden": "6" } },
    { id: "h24", name: "wide (5-24-16-4)", overrides: { "net.hidden": "24,16" } },
    { id: "tanh", name: "tanh hidden units", overrides: { "net.activation": "tanh" } },
    { id: "s01", name: "mutation σ 0.1", overrides: { "evo.mutationSigma": 0.1 } },
    { id: "s06", name: "mutation σ 0.6", overrides: { "evo.mutationSigma": 0.6 } },
    { id: "b3", name: "3 beams", overrides: { "sensors.rays": 3 } },
    { id: "b9", name: "9 beams", overrides: { "sensors.rays": 9 } },
  ];
  const groups = { architecture: ["h0", "h6", "default", "h24"], activation: ["default", "tanh"], mutationSigma: ["s01", "default", "s06"], beams: ["b3", "default", "b9"] };
  const jobs = variants.flatMap((v) => seeds.map((seed) => ({ kind: "ga", seed, selection: "roulette", population, generations, hidden: v.hidden ?? null, overrides: v.overrides || {}, valPoses: val, variant: v.id })));
  const results = await runJobs(jobs);
  const rows = variants.map((v, k) => {
    const rs = results.filter((r, i) => jobs[i].variant === v.id);
    const perSeed = rs.map((r) => ({ seed: r.seed, trainBestFitness: r.bestFitness, valMean: r2(describe(r.val.map((x) => x.progressM)).mean), valCollisions: r.val.filter((x) => x.collision).length, history: r.history.map((h) => h.best) }));
    const vm = perSeed.map((s) => s.valMean);
    return {
      id: v.id, name: v.name, hidden: v.hidden ?? null, overrides: v.overrides || {}, parameters: rs[0].parameters,
      trainBestFitness: describe(perSeed.map((s) => s.trainBestFitness)),
      valMean: { ...describe(vm), ci: H.bootstrapCI(vm, H.mulberry32(CONFIG.masterSeed ^ 0x500 ^ k), CONFIG.bootstrapIterations) },
      perSeed,
    };
  });
  const out = {
    meta: meta(t0, cpuSeconds(results), { jobs: results.length }),
    config: { seeds, population, generations, selection: "roulette (Milestone 1)", trainingSeconds: H.TRAIN_SECONDS, valPoses: val.map((p) => p.id), evalSeconds: H.EVAL_SECONDS, note: "the default variant is run once and shared by every group; σ is the starting mutation strength (adaptive mutation stays on, as in the defaults)" },
    groups, rows,
  };
  for (const r of rows) console.log(`  ${r.name.padEnd(44)} ${String(r.parameters).padStart(4)} params, train ${r.trainBestFitness.mean.toFixed(0)} m, val ${r.valMean.mean.toFixed(0)} ± ${(r.valMean.sd || 0).toFixed(0)} m`);
  writeJson("v5_ablations.json", out);
  return out;
}

// --- V6 -------------------------------------------------------------------------
/** The route champion in simulation/pretrained.js, if any (read only as a labelled reference). */
function shippedRouteBrain() {
  try {
    const { loadSim } = require("../../tests/headless");
    const sim = loadSim({ sources: ["simulation/pretrained.js"] });
    return sim.PRETRAINED_BRAINS?.route ? JSON.parse(JSON.stringify(sim.PRETRAINED_BRAINS.route)) : null;
  } catch {
    return null;
  }
}

async function V6() {
  console.log("\n[V6] Route following");
  const t0 = clock();
  const rc = CONFIG.route;
  const env = H.makeEnv(1, routeConfig);
  const routes = H.sampleRoutes(env, rc.test.n, rc.test.seed, rc.test.minKm, rc.test.maxKm);
  const trained = await runJobs(rc.seeds.map((seed) => ({ kind: "route", seed, generations: rc.generations, snapshotGeneration: rc.snapshotGeneration, validateFrom: rc.validateFrom, population: rc.population, validation: rc.validation })));
  const champ = [...trained].sort((a, b) => b.best.arrivals - a.best.arrivals || b.best.share - a.best.share)[0];
  const shipped = shippedRouteBrain();
  const arms = [
    { arm: "Autopilot (privileged)", spec: { kind: "autopilot" } },
    { arm: "Route champion (trained here)", seed: champ.seed, spec: { kind: "net", json: champ.champion } },
    ...trained.map((t) => ({ arm: `GA from scratch, ${rc.snapshotGeneration} generations`, seed: t.seed, spec: { kind: "net", json: t.snapshot } })),
  ];
  if (shipped) arms.push({ arm: "Shipped route champion (simulation/pretrained.js)", spec: { kind: "net", json: shipped } });
  const results = await runJobs(arms.map((a) => ({ kind: "eval", arms: [a], routes, route: true })));
  const records = results.flatMap((r) => r.records);
  const ids = routes.map((r) => r.id);
  const shares = poseMeans(records, ids, "share", "route");
  const metres = poseMeans(records, ids, "progressM", "route");
  const summary = {};
  Object.keys(shares).forEach((arm, i) => {
    const rs = records.filter((r) => r.arm === arm);
    const seeds = new Set(rs.map((r) => r.seed)).size;
    summary[arm] = {
      ...H.summarise(rs, metres[arm], CONFIG.masterSeed ^ 0x600 ^ (i * 7919), CONFIG.bootstrapIterations),
      arrivals: rs.filter((r) => r.arrived).length / seeds, routes: ids.length, seeds,
      share: describe(shares[arm]), shareCI: H.bootstrapCI(shares[arm], H.mulberry32(CONFIG.masterSeed ^ 0x6a0 ^ i), CONFIG.bootstrapIterations),
    };
  });
  const out = {
    meta: meta(t0, cpuSeconds(trained) + cpuSeconds(results), { jobs: trained.length + results.length }),
    config: {
      routes: rc.test, maxSeconds: H.ROUTE_SECONDS, training: { ...rc, settings: "tools/pretrain.js routeConfig: destination task, new start and destination every generation, route + speed inputs, tanh, σ 0.2 fixed, rate 0.05, 5 elites" },
      measures: "arrivals = runs ending at the destination (per seed for multi-seed arms); share = progress along the route / route length, capped at 1; progress in metres; comparisons on the per-route share",
      shipped: shipped ? { included: true, meta: shipped.meta } : { included: false },
    },
    routes, summary, training: trained.map((t) => ({ seed: t.seed, best: t.best, checks: t.checks, history: t.history, validationRoutes: t.validationRoutes.map((r) => r.id) })),
    champion: { seed: champ.seed, ...champ.best, network: champ.champion },
    comparisons: pairwise(shares), records,
  };
  for (const [arm, s] of Object.entries(summary)) console.log(`  ${arm.padEnd(50)} arrivals ${s.arrivals}/${s.routes}, route driven ${(s.share.mean * 100).toFixed(0)}%`);
  writeJson("v6_routes.json", out);
  return out;
}

/* ------------------------------------------------------------------ *
 * Manifest and driver
 * ------------------------------------------------------------------ */
const FILES = { V0: "v0_world.json", V1: "v1_baselines.json", V2: "v2_ga_operators.json", V3: "v3_extensions.json", V4: "v4_heldout.json", V5: "v5_ablations.json", V6: "v6_routes.json" };

function sh(cmd) {
  try {
    return execSync(cmd, { cwd: path.join(__dirname, "..", ".."), encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

function writeManifest() {
  const experiments = {};
  for (const [id, file] of Object.entries(FILES)) {
    if (fs.existsSync(path.join(OUT, file))) experiments[id] = { file, ...readJson(file).meta };
  }
  const status = sh("git status --porcelain") || "";
  writeJson("run_manifest.json", {
    createdAt: new Date().toISOString(),
    smoke: SMOKE,
    command: "node experiments/v3/run.js",
    gitHead: sh("git rev-parse HEAD"),
    workingTree: status ? `uncommitted changes: ${status.split("\n").length} paths modified or untracked (git status --porcelain); the results describe the working tree, not the commit` : "clean",
    node: process.version,
    host: { hostname: os.hostname(), platform: `${process.platform} ${process.arch}`, cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model, memoryGB: +(os.totalmem() / 2 ** 30).toFixed(1) },
    simulator: "app sources loaded by tests/headless.js loadSim({ seed, bundles: ['kadawatha'] }) without simulation/pretrained.js; every network trained from scratch",
    defaults: "Config.defaults() (Milestone 1) unless an experiment varies a setting; speed limits are on (the app default): each road's limit is the car's top speed",
    caps: { trainingSeconds: H.TRAIN_SECONDS, evalSeconds: H.EVAL_SECONDS, routeSeconds: H.ROUTE_SECONDS, note: "the app default is no time limit; runs are capped so every experiment ends" },
    determinism: "trainers run with { budgetMs: Infinity }; each training run is a fresh context seeded by its own seed",
    config: CONFIG,
    trims: CONFIG.trims,
    notes: CONFIG.notes,
    experiments,
    totalCpuSeconds: r2(Object.values(experiments).reduce((s, e) => s + (e.cpuSeconds || 0), 0)),
  });
}

async function main() {
  if (args.includes("--manifest")) return writeManifest();
  const want = (id) => !ONLY || ONLY.includes(id);
  console.log(`v3 protocol (smoke=${SMOKE}, jobs=${CONFIG.jobs}) -> ${OUT}`);
  const t0 = Date.now();
  const steps = { V0, V1, V2, V3, V5, V6 };
  // V1, V2, V3, V5 and V6 are independent; V4 reads V1–V3.
  for (const [id, fn] of Object.entries(steps)) if (want(id) && id !== "V4") await fn();
  if (want("V4")) await V4();
  writeManifest();
  console.log(`\nDone in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

if (process.env.V3_JOB) {
  process.once("message", (job) => {
    const t0 = Date.now();
    const out = JOBS[job.kind](job);
    const u = process.cpuUsage();
    const result = Array.isArray(out) ? { records: out } : out;
    process.send({ ...result, cpuMs: (u.user + u.system) / 1000, wallMs: Date.now() - t0 }, () => process.exit(0));
  });
} else {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
