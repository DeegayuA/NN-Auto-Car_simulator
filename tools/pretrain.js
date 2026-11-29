/**
 * pretrain.js — Train the champions shipped in simulation/pretrained.js, so
 * cars drive well the first time the page opens.
 *
 *   node tools/pretrain.js            # all modes (~20 min, CPU only)
 *   node tools/pretrain.js evolution  # one mode
 *   node tools/pretrain.js route      # the route-following champion (~11 min, 4 processes)
 *
 * Uses the default configuration (Milestone 1 sensing and network) on the
 * bundled Kadawatha extract; the route champion has the route and speed
 * inputs that directions switch on. Seeded, so reruns give the same networks.
 */
const fs = require("fs");
const path = require("path");
const { fork } = require("child_process");
const { loadSim, ROOT } = require("../tests/headless");

const OUT = path.join(ROOT, "simulation", "pretrained.js");
const only = process.argv[2];

function setup(seed, tweak = () => {}) {
   const sim = loadSim({ seed, bundles: ["kadawatha"] });
   const cfg = sim.Config.defaults();
   cfg.episode.maxSeconds = 120; // bound each run while training
   tweak(cfg);
   const md = sim.OsmImporter.buildMapData(sim.window.OSM_BUNDLES.kadawatha, { pixelsPerMeter: cfg.world.pixelsPerMeter });
   const world = sim.SimulationWorld.build(md, cfg);
   return { sim, cfg, task: new sim.DrivingTask(world, cfg) };
}

/** toJSON with weights rounded to 6 significant digits (smaller file, same behaviour). */
function compactJson(net, meta) {
   const j = net.toJSON();
   const round = (a) => a.map((v) => +v.toPrecision(6));
   j.weights = j.weights.map(round);
   j.biases = j.biases.map(round);
   j.meta = { ...j.meta, ...meta, map: "kadawatha", createdAt: new Date().toISOString().slice(0, 10) };
   return j;
}

// --- route following -----------------------------------------------------------

const ROUTE_SEEDS = [31, 32, 33, 34]; // one process each; the best on validation is kept
const ROUTE_GENERATIONS = 45;
const ROUTE_VALIDATION_SEED = 7777;

/** What directions switch on (destination task, route and speed inputs), with tanh units. */
function routeConfig(cfg) {
   Object.assign(cfg.episode, { task: "destination", goalMode: "both" });
   Object.assign(cfg.sensors, { guidance: "route", speed: true });
   cfg.net.activation = "tanh";
   // The shipped champion learned on shortest routes (fastest routing came later): keep them, so a rerun reproduces it.
   cfg.world.routeBy = "distance";
   // A new route every generation makes the best-ever fitness partly luck, so σ stays
   // fixed; gentler mutation and more elites keep what works on every route.
   Object.assign(cfg.evo, { adaptive: false, mutationRate: 0.05, mutationSigma: 0.2, eliteCount: 5 });
}

/** `n` routes of minKm..maxKm by road between random through-road starts and destinations. */
function sampleRoutes(sim, task, n, seed, minKm, maxKm) {
   sim.setSeed(seed);
   task.cfg.world.maxRouteKm = maxKm;
   const out = [];
   while (out.length < n) {
      task.randomizeStart();
      task.randomizeGoal();
      if (task.legs[0].px >= minKm * 1000 * task.ppm) out.push({ start: task.start, goal: task.goal });
   }
   return out;
}

/**
 * One seed of the route champion: neuroevolution with a new start and
 * destination every generation, the routes growing from 0.8 to 3 km over the
 * first 35 generations, each run limited to 60 s + 150 s per km. From
 * generation 20, every 5 generations the two best genomes drive 20 fixed
 * 1.5–3 km validation routes; the one with the most arrivals (then the most
 * progress) is the result.
 */
function trainRoute(seed) {
   const { sim, cfg, task } = setup(seed, routeConfig);
   const v = setup(1, routeConfig);
   const val = sampleRoutes(v.sim, v.task, 20, ROUTE_VALIDATION_SEED, 1.5, 3);
   v.cfg.episode.maxSeconds = 600;
   const validate = (net) => {
      let arrivals = 0, share = 0;
      for (const r of val) {
         v.task.setStart(r.start);
         v.task.setGoal(r.goal);
         const ag = v.task.makeAgent(v.task.spawn("start"));
         let cause = null;
         for (let f = 0; !cause; f++) cause = v.sim.stepAgent(v.task, ag, f, (a, x) => v.sim.driveWithActuatorNet(a.vehicle, net, x));
         if (cause === "goal") arrivals++;
         share += Math.min(1, ag.tracker.peakProgress / v.task.legs[0].px) / val.length;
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
   let best = null;
   for (let gen = 1; gen <= ROUTE_GENERATIONS; gen++) {
      stage(gen + 1); // the next route is drawn when this generation ends
      while (tr.generation === gen) tr.step();
      if (gen < 20 || gen % 5) continue;
      for (const net of tr.population.slice(0, 2)) { // elites: this generation's two best
         const r = validate(net);
         if (!best || r.arrivals > best.arrivals || (r.arrivals === best.arrivals && r.share > best.share)) best = { ...r, gen, net: net.clone() };
      }
   }
   const brain = compactJson(best.net, {
      trainedBy: "neuroevolution, route following (pretrained)",
      generation: best.gen,
      seed,
      validation: { routes: val.length, arrivals: best.arrivals, progress: +best.share.toFixed(3) },
   });
   return { seed, gen: best.gen, arrivals: best.arrivals, share: best.share, brain };
}

const jobs = {
   evolution() {
      const { sim, cfg, task } = setup(11);
      const tr = new sim.EvolutionTrainer(task, cfg, {});
      tr.start();
      while (tr.generation <= 25) tr.step();
      const best = Math.round(tr.bestFitness);
      console.log(`evolution: best ${best} m after 25 generations (${tr.history.map((h) => h.best.toFixed(0)).join(" ")})`);
      return compactJson(tr.brain(), { trainedBy: "neuroevolution (pretrained)", generations: 25, bestFitnessM: best });
   },
   imitation() {
      const { sim, cfg, task } = setup(3);
      const tr = new sim.ImitationTrainer(task, cfg, { budgetMs: Infinity });
      tr.start();
      while (tr.phase !== "evaluate") tr.step();
      const n = tr.studentRuns.length;
      while (tr.studentRuns.length < n + 30) tr.step();
      const acc = tr.lossHistory[tr.lossHistory.length - 1].acc;
      console.log(`imitation: validation accuracy ${(acc * 100).toFixed(1)}%, student ${tr.studentProgress(30).toFixed(0)} m per run`);
      return compactJson(tr.brain(), { trainedBy: "imitation, DAgger (pretrained)", valAccuracy: +acc.toFixed(3), studentProgressM: Math.round(tr.studentProgress(30)) });
   },
   rl() {
      const { sim, cfg, task } = setup(5);
      const tr = new sim.DQNTrainer(task, cfg, { budgetMs: Infinity });
      tr.start();
      for (let f = 0; f < 120000; f++) tr.step();
      const last = tr.episodes.slice(-100);
      const metres = last.reduce((s, e) => s + e.metres, 0) / Math.max(1, last.length);
      console.log(`rl: ${tr.episodes.length} episodes, ${tr.updates} updates, last-100 progress ${metres.toFixed(0)} m`);
      return compactJson(tr.brain(), { trainedBy: "deep Q-learning (pretrained)", episodes: tr.episodes.length, progressM: Math.round(metres) });
   },
   hybrid() {
      const { sim, cfg, task } = setup(13);
      const tr = new sim.HybridTrainer(task, cfg, { budgetMs: Infinity });
      tr.start();
      while (tr.phase !== "evolution") tr.step();
      while (tr.inner.generation <= 15) tr.step();
      const best = Math.round(tr.inner.bestFitness);
      console.log(`hybrid: best ${best} m after imitation + 15 generations`);
      return compactJson(tr.brain(), { trainedBy: "hybrid: DAgger then evolution (pretrained)", bestFitnessM: best });
   },
   /** Each seed trains in its own process (trainRoute); the most validation arrivals win. */
   async route() {
      const runs = await Promise.all(ROUTE_SEEDS.map((seed) => new Promise((resolve, reject) => {
         const child = fork(__filename, [], { env: { ...process.env, ROUTE_SEED: String(seed) } });
         child.once("message", resolve);
         child.once("exit", (code) => code && reject(new Error(`route seed ${seed} stopped (exit ${code})`)));
      })));
      for (const r of runs) console.log(`route seed ${r.seed}: ${r.arrivals}/20 validation routes arrived, ${(r.share * 100).toFixed(1)} % of their length driven (generation ${r.gen})`);
      runs.sort((a, b) => b.arrivals - a.arrivals || b.share - a.share);
      return runs[0].brain;
   },
};

async function main() {
   let existing = {};
   try {
      const sim = loadSim({ sources: ["simulation/pretrained.js"] });
      existing = JSON.parse(JSON.stringify(sim.PRETRAINED_BRAINS || {}));
   } catch {
      existing = {};
   }
   for (const [mode, job] of Object.entries(jobs)) {
      if (only && only !== mode) continue;
      const t0 = Date.now();
      existing[mode] = await job();
      console.log(`  (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
   }
   const header = "/**\n * pretrained.js — Networks trained headlessly on the Kadawatha extract by\n * tools/pretrain.js with the default settings (the route champion with the\n * route and speed inputs). Loaded when a mode has no saved network yet.\n * Regenerate with: node tools/pretrain.js\n */\n";
   fs.writeFileSync(OUT, `${header}const PRETRAINED_BRAINS = ${JSON.stringify(existing)};\n`);
   console.log(`wrote ${path.relative(ROOT, OUT)} (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB)`);
}

if (process.env.ROUTE_SEED) process.send(trainRoute(+process.env.ROUTE_SEED), () => process.exit(0)); // a worker of jobs.route
else main();
