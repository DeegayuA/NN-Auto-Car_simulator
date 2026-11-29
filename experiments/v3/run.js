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
 *   V7  generalisation-aware GA: a new start every generation away from the
 *       held-out poses, k starts per genome, validation-based champion selection
 *   V9  cross-city transfer: the Kadawatha champions and baselines on Colombo Fort
 *
 * Usage
 *   node experiments/v3/run.js                    # V0–V7, V9 (V4 and V9 read V1–V3 and V7)
 *   node experiments/v3/run.js --smoke            # tiny settings, results in the OS temp dir
 *   node experiments/v3/run.js --only=V2,V5 --jobs=4
 *   node experiments/v3/run.js --manifest         # rebuild run_manifest.json only
 *
 * A smoke run reads the stored full results of the experiments it does not run.
 *
 * Training runs fork this file once per seed (a fresh simulator context
 * seeded by the job alone), so results do not depend on --jobs or order.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fork, execSync } = require("child_process");
const H = require("./harness");
const { describe, wilcoxonSignedRank, pairedBootstrapMeanDiff } = require("../harness/stats");

const args = process.argv.slice(2);
const SMOKE = args.includes("--smoke");
const arg = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const ONLY = arg("only")?.split(",") || null;
const OUT = SMOKE ? path.join(os.tmpdir(), "nnac-v3-smoke") : path.join(__dirname, "..", "results_v3");

/* ------------------------------------------------------------------ *
 * Configuration — every number quoted in the report comes from here.
 * ------------------------------------------------------------------ */
const GA_G = "GA-G (improved)"; // V7's proposed method, DR+K3+VS
// The FSM/PID settings the app shipped when V1-V4 ran on 4 Oct 2026. The app's
// defaults became the tuned values afterwards (core/config.js), so the "app
// defaults" arms and the DAgger teacher name these values instead of reading
// cfg.baseline, which keeps a re-run identical to the stored results.
const V21_BASELINE = { fsmBlock: 0.35, fsmBrake: 0.75, fsmAsymmetry: 0.25, pidKp: 0.8, pidDeadband: 0.15, pidBrake: 0.95 };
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
  generalisation: {
    seeds: [11, 22, 33, 44, 55], population: 100, generations: 30, excludeM: 250, vsEvery: 5, vsTop: 5,
    arms: [
      { id: "DR", name: "GA DR", k: 1, vs: false },
      { id: "DR+VS", name: "GA DR+VS", k: 1, vs: true },
      { id: "DR+K3", name: "GA DR+K3", k: 3, vs: false },
      { id: "DR+K3+VS", name: GA_G, k: 3, vs: true },
      { id: "DR+VS 90g", name: "GA DR+VS 90g", k: 1, vs: true, generations: 90 }, // DR+K3's car-episodes
    ],
    determinism: { arm: "DR+K3+VS", seed: 11, generations: 3 },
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
  generalisation: { ...FULL.generalisation, seeds: [11], population: 12, generations: 3, vsEvery: 2, arms: FULL.generalisation.arms.map((a) => (a.generations ? { ...a, generations: 9 } : a)) },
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
  // The V6 routes of 4 Oct 2026 were the shortest by distance; the app now routes by travel time.
  // A core/config.js without the key routes by distance anyway, and ignores it.
  cfg.world.routeBy = "distance";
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
 * `onGeneration` gets the cars of each generation once it has ended.
 */
function evolve(tr, generations, onGeneration = () => {}) {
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
    onGeneration(agents);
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
      Object.assign(c.baseline, V21_BASELINE); // the teacher as run on 4 Oct 2026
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
      Object.assign(c.baseline, V21_BASELINE);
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
   * V7: neuroevolution (roulette, Milestone 1 operators, σ fixed) with a new start every
   * generation (goalMode random on the explore task), drawn from DrivingTask's start pool
   * without the nodes within excludeM of a validation or test pose.
   *   arm.k > 1  every genome also drives k - 1 more starts per generation, drawn from the same
   *              pool with a generator of this job's own; fitness is the mean progress.
   *   arm.vs     every vsEvery generations and at the last, the vsTop genomes with the highest
   *              training fitness drive the validation poses; the best mean progress (then fewer
   *              collisions, then the earliest) is the champion, and EvolutionTrainer.bestNet
   *              is kept for reference.
   */
  generalise({ arm, seed, population, generations, vsEvery, vsTop, excludeM, valPoses, testPoses }) {
    const { sim, cfg, task, world } = H.makeEnv(seed, (c) => {
      Object.assign(c.evo, { population, selection: "roulette", eliteCount: 2, adaptive: false });
      c.episode.goalMode = "random";
    });
    const { pool, before, after } = H.excludeFromStartPool(task, [...valPoses, ...testPoses], excludeM);
    sim.setSeed(seed); // building the pool drew a start; restarted, the first population is V2's for this seed
    // Validation and the extra starts drive on a second task over the same roads, with a cfg of its
    // own (runEpisode sets its time limit). Driving draws no random numbers, so the trainer's random
    // stream is untouched: validation alone leaves the whole training run as it would be without it.
    const ev = { sim, task: new sim.DrivingTask(world, JSON.parse(JSON.stringify(cfg))) };
    const tr = new sim.EvolutionTrainer(task, cfg, {});
    let extra = []; // this generation's extra starts
    if (arm.k > 1) {
      const fitness = tr.fitness, memo = new WeakMap(), rand = H.mulberry32(seed ^ 0x7a11);
      const drive = (net) => {
        const ag = ev.task.makeAgent(ev.task.spawn("start"));
        for (let f = 0; !sim.stepAgent(ev.task, ag, f, (a, x) => sim.driveWithActuatorNet(a.vehicle, net, x)); f++);
        return ag;
      };
      // The trainer asks for every car's fitness when a generation ends (evolution.js:94); evolve()
      // and the validation ask again, so the first call scores the whole generation, once.
      tr.fitness = function (ag) {
        if (!memo.has(ag)) {
          extra = Array.from({ length: arm.k - 1 }, () => H.drawStart(ev.task, pool, rand));
          const sum = new Map(this.agents.map((a) => [a, fitness.call(this, a)]));
          ev.task.cfg.episode.maxSeconds = H.TRAIN_SECONDS;
          for (const p of extra) {
            ev.task.setStart(p);
            for (const a of this.agents) sum.set(a, sum.get(a) + fitness.call(this, drive(a.net)));
          }
          for (const [a, s] of sum) memo.set(a, s / arm.k);
        }
        return memo.get(ag);
      };
    }
    const validate = (net) => {
      const val = valPoses.map((p) => ({ pose: p.id, ...H.runFromPose(ev, p, (a, x) => sim.driveWithNet(a.vehicle, net, x)) }));
      return { val, valMean: r2(describe(val.map((r) => r.progressM)).mean), valCollisions: val.filter((r) => r.collision).length };
    };

    const used = []; // every start a genome was scored from, for the audit
    const history = [], checks = [];
    let best = null;
    tr.start();
    for (let gen = 1; gen <= generations; gen++) {
      const start = { x: task.start.x, y: task.start.y, heading: +task.startPose.heading.toFixed(4) };
      let agents = null;
      const [h] = evolve(tr, gen, (a) => (agents = a));
      used.push(start, ...extra);
      history.push({ ...h, start, ...(arm.k > 1 && { extraStarts: extra.map((p) => ({ x: p.x, y: p.y })) }) });
      if (!arm.vs || (gen % vsEvery && gen !== generations)) continue;
      // The finished generation's nets are intact: reproduction copies its parents.
      const top = agents.map((a) => ({ net: a.net, fitness: tr.fitness(a) })).sort((a, b) => b.fitness - a.fitness).slice(0, vsTop);
      checks.push({
        gen,
        candidates: top.map((c, i) => {
          const v = validate(c.net);
          const row = { rank: i + 1, fitness: r2(c.fitness), valMean: v.valMean, valCollisions: v.valCollisions };
          if (!best || v.valMean > best.valMean || (v.valMean === best.valMean && v.valCollisions < best.valCollisions)) best = { gen, ...row, val: v.val, net: netJson(c.net) };
          return row;
        }),
      });
    }
    const ref = validate(tr.bestNet);
    const champ = arm.vs ? best : { ...ref, net: netJson(tr.bestNet) };
    const nearest = (held) => +(Math.min(...used.map((s) => Math.min(...held.map((p) => Math.hypot(s.x - p.x, s.y - p.y))))) / task.ppm).toFixed(1);
    return {
      seed, arm: arm.id, generations, parameters: tr.bestNet.paramCount(), bestFitness: r2(tr.bestFitness), history,
      champion: champ.net, valMean: champ.valMean, valCollisions: champ.valCollisions, val: champ.val,
      ...(arm.vs && { selected: { gen: best.gen, rank: best.rank, fitness: best.fitness }, checks, bestNet: { net: netJson(tr.bestNet), valMean: ref.valMean, valCollisions: ref.valCollisions } }),
      pool: { before, after },
      audit: { starts: used.length, nearestTestM: nearest(testPoses), nearestValM: nearest(valPoses) },
    };
  },

  /**
   * Evaluate arms on poses (explore task) or routes (destination task), on
   * `map` (a bundle id; Kadawatha by default).
   * arms: [{ arm, seed, spec }]; returns one record per arm and pose/route.
   */
  eval({ arms, poses, routes, overrides = {}, route = false, map }) {
    const env = H.makeEnv(CONFIG.masterSeed, (cfg, sim) => {
      if (route) routeConfig(cfg);
      H.applyOverrides(sim, cfg, overrides);
    }, map);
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

/** An experiment's results; a smoke run falls back to the stored full results (read only). `optional`: null when absent. */
function readJson(name, optional = false) {
  let file = path.join(OUT, name);
  if (SMOKE && !fs.existsSync(file)) file = path.join(__dirname, "..", "results_v3", name);
  if (optional && !fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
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

/** The pre-registered family of V4 and V9: the proposed GA against the Milestone 1 GA and the best baseline. */
const PRIMARY = [[GA_G, "GA roulette (Milestone 1)"], [GA_G, "FSM (tuned)"]];

/**
 * Pairs of arms driven on the same poses: Wilcoxon signed-rank on the per-pose
 * differences of the pose means (Holm over the family), a paired bootstrap 95 %
 * CI of the mean difference, Cliff's delta, and Mann–Whitney U as in the
 * all-pairs table. Null without the first arm of the family.
 */
function primaryTests(means, salt, pairs = PRIMARY) {
  if (!means[pairs[0][0]]) return null;
  const rows = pairs.filter(([a, b]) => means[a] && means[b]).map(([a, b], k) => ({
    ...H.compare(a, means[a], b, means[b]),
    wilcoxon: wilcoxonSignedRank(means[a].map((x, i) => x - means[b][i])),
    meanDiff: pairedBootstrapMeanDiff(means[a], means[b], CONFIG.bootstrapIterations, H.mulberry32(CONFIG.masterSeed ^ salt ^ k)),
  }));
  const adj = H.holm(rows.map((r) => r.wilcoxon.p));
  rows.forEach((r, k) => (r.wilcoxon.pHolm = adj[k]));
  return rows;
}

/** Spread across training seeds: each seed's mean over the poses, for arms with several seeds. */
function addPerSeedMeans(summary, records) {
  for (const arm of Object.keys(summary)) {
    const seeds = [...new Set(records.filter((r) => r.arm === arm).map((r) => r.seed))];
    if (seeds.length > 1) summary[arm].perSeedMeans = seeds.map((s) => ({ seed: s, mean: r2(describe(records.filter((r) => r.arm === arm && r.seed === s).map((r) => r.progressM)).mean) }));
  }
}

/** Segments and km for each value of a segment property. */
function roadTally(g, ppm, key) {
  const out = {};
  for (const s of g.segments) {
    const t = (out[s[key]] ||= { segments: 0, km: 0 });
    t.segments++;
    t.km += Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y) / ppm / 1000;
  }
  for (const t of Object.values(out)) t.km = +t.km.toFixed(3);
  return out;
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
    byClass: roadTally(g, ppm, "highway"), bySpeedLimitKmh: roadTally(g, ppm, "speedLimitKmh"),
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
  const defaults = V21_BASELINE;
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
      dagger: { seeds: dagger.seeds, il: cfg.il, teacher: "fsm", teacherParams: V21_BASELINE },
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

/** Fields of a V4 record before the driving-quality measures were added (4 Oct 2026). */
const RECORD_FIELDS = ["progressM", "cause", "frames", "collision", "travelM", "meanSpeedKmh", "speedRatio", "laneShare"];

/**
 * How many records and arm summaries of the previous V4 results this run
 * reproduces exactly: the record fields above, and each arm's progress, its CI
 * and per-seed means (fields added since are not compared).
 */
function reproduction(prev, records, summary) {
  if (!prev) return null;
  const key = (r) => `${r.arm}|${r.seed}|${r.pose}`;
  const now = new Map(records.map((r) => [key(r), r]));
  const recs = prev.records.filter((r) => now.has(key(r)));
  const arms = Object.keys(prev.summary).filter((a) => summary[a]);
  const kept = (s) => JSON.stringify([s.progress, s.progressCI, s.perSeedMeans]);
  return {
    previous: prev.meta,
    records: { compared: recs.length, identical: recs.filter((r) => RECORD_FIELDS.every((k) => now.get(key(r))[k] === r[k])).length },
    summaries: { compared: arms.length, identical: arms.filter((a) => kept(summary[a]) === kept(prev.summary[a])).length },
  };
}

async function V4() {
  console.log("\n[V4] Held-out comparison on the test poses");
  const t0 = clock();
  const test = poses().test;
  const v1 = readJson("v1_baselines.json"), v2 = readJson("v2_ga_operators.json"), v3 = readJson("v3_extensions.json");
  const v7 = readJson("v7_generalisation.json", true);
  const prevFile = path.join(OUT, FILES.V4);
  const prev = fs.existsSync(prevFile) ? JSON.parse(fs.readFileSync(prevFile, "utf8")) : null;
  const v7Names = Object.fromEntries((v7?.config.arms || []).map((a) => [a.id, a.name]));
  const arms = [
    ...v2.runs.map((r) => ({ arm: OPERATOR_NAMES[r.selection], seed: r.seed, spec: { kind: "net", json: r.champion } })),
    ...v3.dagger.map((r) => ({ arm: "DAgger (FSM teacher)", seed: r.seed, spec: { kind: "net", json: r.champion } })),
    ...v3.hybrid.map((r) => ({ arm: "Hybrid (DAgger → GA)", seed: r.seed, spec: { kind: "net", json: r.champion } })),
    ...v3.dqn.map((r) => ({ arm: "Double DQN", seed: r.seed, spec: { kind: "net", json: r.champion } })),
    { arm: "FSM (tuned)", spec: { kind: "fsm", params: v1.tuned.fsm.params } },
    { arm: "PID (tuned)", spec: { kind: "pid", params: v1.tuned.pid.params } },
    { arm: "FSM (app defaults)", spec: { kind: "fsm", params: V21_BASELINE } },
    { arm: "PID (app defaults)", spec: { kind: "pid", params: V21_BASELINE } },
    ...v1.config.randomSeeds.map((seed) => ({ arm: "Random network", seed, spec: { kind: "random", seed } })),
    { arm: "Autopilot (privileged)", spec: { kind: "autopilot" } },
    // Last, so the arms above keep their order, job chunks and bootstrap streams.
    ...(v7?.runs || []).map((r) => ({ arm: v7Names[r.arm], seed: r.seed, spec: { kind: "net", json: r.champion } })),
  ];
  const results = await runJobs(chunks(arms, 2).map((a) => ({ kind: "eval", arms: a, poses: test })));
  const records = results.flatMap((r) => r.records);
  const ids = test.map((p) => p.id);
  const means = poseMeans(records, ids);
  const summary = armSummaries(records, means, 0x400);
  addPerSeedMeans(summary, records);
  const comparisons = pairwise(means);
  const out = {
    meta: meta(t0, cpuSeconds(results), { jobs: results.length }),
    config: {
      testPoses: ids, maxSeconds: H.EVAL_SECONDS, aggregation: "per arm, the mean over training seeds at each pose; CIs, tests and effect sizes over the 40 pose means",
      tests: "two-sided Mann–Whitney U (normal approximation, tie-corrected), Holm-adjusted over all pairs; Cliff's delta",
      primary: `pre-registered family ${PRIMARY.map(([a, b]) => `${a} vs ${b}`).join("; ")}: two-sided Wilcoxon signed-rank on the per-pose differences of the pose means (normal approximation, tie-corrected), Holm-adjusted over the family; paired bootstrap 95 % CI of the mean difference (A − B); Cliff's delta; Mann–Whitney U for continuity with the all-pairs table`,
      ...(v7 && { holm: `the V7 arms (from v7_generalisation.json) come after the arms of 4 Oct 2026, which keep their records, means and CIs; the all-pairs Holm family grows from 66 to ${comparisons.length} pairs, so only their pHolm values change` }),
    },
    summary, poseMeans: means, comparisons, primary: primaryTests(means, 0x4a0), reproduction: reproduction(prev, records, summary), records,
  };
  for (const [arm, s] of Object.entries(summary)) console.log(`  ${arm.padEnd(28)} ${s.progress.mean.toFixed(0)} m [${s.progressCI.lo.toFixed(0)}, ${s.progressCI.hi.toFixed(0)}], collisions ${(s.collisionRate * 100).toFixed(0)}%`);
  logPrimary(out.primary);
  if (out.reproduction) console.log(`  previous results reproduced: records ${out.reproduction.records.identical}/${out.reproduction.records.compared}, summaries ${out.reproduction.summaries.identical}/${out.reproduction.summaries.compared}`);
  writeJson("v4_heldout.json", out);
  return out;
}

function logPrimary(rows) {
  for (const r of rows || []) console.log(`  primary ${r.a} − ${r.b}: ${r.meanDiff.mean.toFixed(0)} m [${r.meanDiff.lo.toFixed(0)}, ${r.meanDiff.hi.toFixed(0)}], Wilcoxon p ${r.wilcoxon.p.toPrecision(3)} (Holm ${r.wilcoxon.pHolm.toPrecision(3)}), Cliff's δ ${r.cliffsDelta.delta.toFixed(2)}`);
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

// --- V7 -------------------------------------------------------------------------
async function V7() {
  console.log("\n[V7] Generalisation-aware GA");
  const t0 = clock();
  const g = CONFIG.generalisation;
  const { val, test } = poses();
  const job = (arm, seed, generations, extra = {}) => ({
    kind: "generalise", arm, seed, generations, population: g.population, vsEvery: g.vsEvery, vsTop: g.vsTop,
    excludeM: g.excludeM, valPoses: val, testPoses: test, ...extra,
  });
  const jobs = g.arms.flatMap((arm) => g.seeds.map((seed) => job(arm, seed, arm.generations ?? g.generations)));
  const d = g.determinism;
  const detArm = g.arms.find((a) => a.id === d.arm);
  jobs.push(job(detArm, d.seed, d.generations, { repeat: 1 }), job(detArm, d.seed, d.generations, { repeat: 2 }));
  const results = await runJobs(jobs);
  const runs = results.filter((r, i) => !jobs[i].repeat);
  const [rep1, rep2] = results.filter((r, i) => jobs[i].repeat);
  const run = (id, seed) => runs.find((r) => r.arm === id && r.seed === seed);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const main = run(d.arm, d.seed);
  const determinism = {
    arm: d.arm, seed: d.seed, generations: d.generations,
    identicalHistory: same(rep1.history, rep2.history), identicalChecks: same(rep1.checks, rep2.checks), identicalChampion: same(rep1.champion, rep2.champion),
    mainRunPrefixIdentical: main ? same(main.history.slice(0, d.generations), rep1.history) : null,
  };
  // Validation selection only picks which genome is exported: a VS arm must train exactly as its twin without it.
  const selectionOnly = {};
  for (const a of g.arms.filter((x) => x.vs)) {
    const twin = g.arms.find((b) => !b.vs && b.k === a.k && b.generations === a.generations);
    if (twin) selectionOnly[`${a.id} vs ${twin.id}`] = g.seeds.every((s) => same(run(a.id, s).history, run(twin.id, s).history) && same(run(a.id, s).bestNet.net, run(twin.id, s).champion));
  }
  const summary = {};
  g.arms.forEach((arm, i) => (summary[arm.id] = { name: arm.name, ...trainingSummary(runs.filter((r) => r.arm === arm.id), val.map((p) => p.id), 0x700 + i) }));
  const out = {
    meta: meta(t0, cpuSeconds(results), { jobs: results.length }),
    config: {
      arms: g.arms.map((a) => ({ ...a, generations: a.generations ?? g.generations })), seeds: g.seeds,
      evo: { ...H.makeEnv(CONFIG.masterSeed).cfg.evo, population: g.population, selection: "roulette", eliteCount: 2, adaptive: false },
      trainingSeconds: H.TRAIN_SECONDS, evalSeconds: H.EVAL_SECONDS, valPoses: val.map((p) => p.id), testPoses: test.map((p) => p.id),
      starts: `episode.goalMode random on the explore task: DrivingTask.randomizeStart (and randomizeGoal, which sets the heading) every generation, from its start pool without the nodes within ${g.excludeM} m (straight line) of any validation or test pose`,
      extraStarts: "k > 1: k - 1 more starts per generation, the same for every genome, from the same pool by randomizeStart's rule, drawn with mulberry32(seed ^ 0x7a11); fitness is the mean progress over the k starts",
      validationSelection: `every ${g.vsEvery} generations and at the last, the ${g.vsTop} genomes with the highest training fitness drive the validation poses (${H.EVAL_SECONDS} s cap); the highest mean progress, then fewer collisions, then the earliest, is the champion`,
      notes: [
        "Each run starts from V2's first population for its seed: the trainer's random stream is restarted after the start pool is built.",
        "σ stays at the Milestone 1 value (adaptive off): under changing starts the stale-generation rule would compare fitness across starts. The champion without VS is still EvolutionTrainer.bestNet, so its best-ever fitness is the best score on a single, possibly easy, start and is not comparable with V2's.",
        "A VS champion's valMean is the score it was selected on, so it is optimistic; the test poses (V4) compare the arms without that bias.",
        "The exclusion keeps the training starts away from the held-out poses; cars can still drive past them during training.",
        "DR+VS 90g has the car-episodes of DR+K3 (generations × population × k).",
      ],
    },
    pool: { ...runs[0].pool, excludeM: g.excludeM },
    audit: {
      startsUsed: runs.reduce((s, r) => s + r.audit.starts, 0),
      nearestTestM: Math.min(...runs.map((r) => r.audit.nearestTestM)), nearestValM: Math.min(...runs.map((r) => r.audit.nearestValM)),
      note: "straight-line distance from every start a genome was scored from (generation starts and extra starts) to the nearest test and validation pose",
    },
    determinism, selectionOnly, summary, runs,
  };
  for (const arm of g.arms) {
    const s = summary[arm.id];
    console.log(`  ${arm.id.padEnd(10)} val ${s.valMean.mean.toFixed(0)} m [${s.valMean.ci.lo.toFixed(0)}, ${s.valMean.ci.hi.toFixed(0)}], best-ever ${s.bestEver.mean.toFixed(0)} m`);
  }
  console.log(`  start pool ${out.pool.before} -> ${out.pool.after}; nearest training start: test ${out.audit.nearestTestM} m, val ${out.audit.nearestValM} m`);
  console.log(`  determinism: ${determinism.identicalHistory && determinism.identicalChecks && determinism.identicalChampion && determinism.mainRunPrefixIdentical !== false ? "identical" : "DIFFERENT"}; VS only selects: ${JSON.stringify(selectionOnly)}`);
  writeJson("v7_generalisation.json", out);
  return out;
}

// --- V9 -------------------------------------------------------------------------
/** Size and road mix of a map's network, the context for a change of city. */
function networkStats({ world, task }) {
  const g = world.graph, ppm = task.ppm;
  const { degree } = H.nodeInfo(g);
  const km = (segs) => segs.reduce((s, x) => s + Math.hypot(x.p2.x - x.p1.x, x.p2.y - x.p1.y), 0) / ppm / 1000;
  const roadKm = km(g.segments);
  const junctions = g.points.filter((p) => degree.get(p) >= 3).length;
  return {
    map: world.mapData.meta.id, name: world.mapData.meta.name, radiusM: world.mapData.meta.radiusM,
    nodes: g.points.length, segments: g.segments.length, roadKm: +roadKm.toFixed(2),
    junctions, junctionsPerKm: +(junctions / roadKm).toFixed(2), deadEnds: g.points.filter((p) => degree.get(p) === 1).length,
    oneWayKm: +km(g.segments.filter((s) => s.oneWay)).toFixed(2), levels: world.levels.length,
    byClass: roadTally(g, ppm, "highway"), bySpeedLimitKmh: roadTally(g, ppm, "speedLimitKmh"),
  };
}

async function V9() {
  console.log("\n[V9] Cross-city transfer: Colombo Fort");
  const t0 = clock();
  const v1 = readJson("v1_baselines.json"), v2 = readJson("v2_ga_operators.json"), v3 = readJson("v3_extensions.json");
  const v7 = readJson("v7_generalisation.json", true);
  const env = H.makeEnv(CONFIG.masterSeed, undefined, "colombo");
  const p = H.samplePoses(env, { nVal: 0, nTest: CONFIG.poses.nTest, seed: CONFIG.poses.seed, clearOfStartM: 0 });
  const net = (arm) => (r) => ({ arm, seed: r.seed, spec: { kind: "net", json: r.champion } });
  const arms = [
    { arm: "FSM (tuned)", spec: { kind: "fsm", params: v1.tuned.fsm.params } },
    { arm: "PID (tuned)", spec: { kind: "pid", params: v1.tuned.pid.params } },
    ...v2.runs.filter((r) => r.selection === "roulette").map(net(OPERATOR_NAMES.roulette)),
    ...(v7?.runs || []).filter((r) => r.arm === "DR+K3+VS").map(net(GA_G)),
    ...v3.dagger.map(net("DAgger (FSM teacher)")),
    ...v3.hybrid.map(net("Hybrid (DAgger → GA)")),
    ...v1.config.randomSeeds.map((seed) => ({ arm: "Random network", seed, spec: { kind: "random", seed } })),
    { arm: "Autopilot (privileged)", spec: { kind: "autopilot" } },
  ];
  const results = await runJobs(chunks(arms, 2).map((a) => ({ kind: "eval", arms: a, poses: p.test, map: "colombo" })));
  const records = results.flatMap((r) => r.records);
  const ids = p.test.map((q) => q.id);
  const means = poseMeans(records, ids);
  const summary = armSummaries(records, means, 0x900);
  addPerSeedMeans(summary, records);
  const meta0 = env.world.mapData.meta;
  const out = {
    meta: meta(t0, cpuSeconds(results), { jobs: results.length }),
    config: {
      map: { id: meta0.id, name: meta0.name, center: meta0.center, radiusM: meta0.radiusM, fetchedAt: meta0.fetchedAt },
      testPoses: ids, maxSeconds: H.EVAL_SECONDS,
      transfer: "nothing is trained or tuned on Colombo: the networks are the Kadawatha champions (V2, V3, V7) and the FSM and PID keep the parameters tuned on the Kadawatha validation poses (V1)",
      aggregation: "per arm, the mean over training seeds at each pose; CIs, tests and effect sizes over the pose means",
      primary: `pre-registered family ${PRIMARY.map(([a, b]) => `${a} vs ${b}`).join("; ")}: two-sided Wilcoxon signed-rank on the per-pose differences of the pose means, Holm-adjusted over the family; paired bootstrap 95 % CI of the mean difference (A − B); Cliff's delta; Mann–Whitney U`,
    },
    network: { colombo: networkStats(env), kadawatha: networkStats(H.makeEnv(CONFIG.masterSeed)) },
    poses: {
      rule: "as V0 (harness.js samplePoses) without the distance to a training start: degree >= 2 node on a two-way through road (no one-way, service or living street; 80 m clear of one-way roads), reachable from the map's default start, >= 2 km of road from it, >= 150 m from each other; seeded shuffle",
      seed: CONFIG.poses.seed, candidates: p.candidates, test: p.test,
    },
    summary, poseMeans: means, primary: primaryTests(means, 0x9a0), records,
  };
  const n = out.network;
  console.log(`  Colombo ${n.colombo.nodes} nodes, ${n.colombo.roadKm} km, ${n.colombo.junctions} junctions (Kadawatha ${n.kadawatha.nodes}, ${n.kadawatha.roadKm} km, ${n.kadawatha.junctions}); ${ids.length} test poses of ${p.candidates}`);
  for (const [arm, s] of Object.entries(summary)) console.log(`  ${arm.padEnd(28)} ${s.progress.mean.toFixed(0)} m [${s.progressCI.lo.toFixed(0)}, ${s.progressCI.hi.toFixed(0)}], collisions ${(s.collisionRate * 100).toFixed(0)}%`);
  logPrimary(out.primary);
  writeJson("v9_transfer.json", out);
  return out;
}

/* ------------------------------------------------------------------ *
 * Manifest and driver
 * ------------------------------------------------------------------ */
const FILES = { V0: "v0_world.json", V1: "v1_baselines.json", V2: "v2_ga_operators.json", V3: "v3_extensions.json", V4: "v4_heldout.json", V5: "v5_ablations.json", V6: "v6_routes.json", V7: "v7_generalisation.json", V9: "v9_transfer.json" };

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
    host: { platform: `${process.platform} ${process.arch}`, cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model, memoryGB: +(os.totalmem() / 2 ** 30).toFixed(1) },
    simulator: "app sources loaded by tests/headless.js loadSim({ seed, bundles: ['kadawatha'] }) (V9 also ['colombo']) without simulation/pretrained.js; every network trained from scratch",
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
  const steps = { V0, V1, V2, V3, V5, V6, V7 };
  // V1, V2, V3, V5, V6 and V7 are independent; V4 and V9 read V1–V3 and V7.
  for (const [id, fn] of Object.entries(steps)) if (want(id)) await fn();
  if (want("V4")) await V4();
  if (want("V9")) await V9();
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
