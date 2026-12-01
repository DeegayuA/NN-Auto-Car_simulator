/**
 * content.js — The report itself, as a block-model document.
 *
 * Every figure quoted in the prose is read out of the experiment JSON through
 * the helpers at the top of this file, so the text cannot drift away from the
 * data. Simulator v3 results come from experiments/results_v3/ (D.v3); the
 * v2.1 history (the defect in the May 2026 submission) comes from experiments/results/.
 * A missing arm or comparison throws instead of printing a placeholder.
 */

/* ------------------------------------------------------------------ *
 * Formatting helpers
 * ------------------------------------------------------------------ */
const n0 = (v) => (Number.isFinite(v) ? Math.round(v).toLocaleString("en-US") : "n/a");
const n1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : "n/a");
const n2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : "n/a");
const n3 = (v) => (Number.isFinite(v) ? v.toFixed(3) : "n/a");
const pct = (v, d = 0) => (Number.isFinite(v) ? (v * 100).toFixed(d) + "%" : "n/a");
const px = (v) => n0(v) + " px";
const m0 = (v) => n0(v) + " m";
/** Signed value with a typographic minus. */
const sg = (v, d = 2) => (Number.isFinite(v) ? (v < 0 ? "−" : v > 0 ? "+" : "") + Math.abs(v).toFixed(d) : "n/a");
const SUP = { "-": "⁻", 0: "⁰", 1: "¹", 2: "²", 3: "³", 4: "⁴", 5: "⁵", 6: "⁶", 7: "⁷", 8: "⁸", 9: "⁹" };
/** A p-value: two decimals, three below 0.01, scientific below 0.001. */
const fp = (p) => {
  if (!Number.isFinite(p)) return "n/a";
  if (p >= 0.01) return p.toFixed(2);
  if (p >= 0.001) return p.toFixed(3);
  const [mant, exp] = p.toExponential(1).split("e");
  return `${mant} × 10${String(Number(exp)).split("").map((c) => SUP[c]).join("")}`;
};

/* v2.1 arm names (history only) */
const ARM = {
  A: "NE-A: as-committed",
  C: "NE-C: corrected route fitness",
  D: "NE-D: corrected + tournament/crossover",
  PP: "Pure-Pursuit (oracle)",
  P: "P-Controller",
};

/* v3 arm names, exactly as the V4 and V6 JSON spell them */
const A = {
  rou: "GA roulette (Milestone 1)",
  tou: "GA tournament",
  clo: "GA clone-and-mutate (v2.1)",
  dag: "DAgger (FSM teacher)",
  hyb: "Hybrid (DAgger → GA)",
  dqn: "Double DQN",
  fsm: "FSM (tuned)",
  pid: "PID (tuned)",
  fsm0: "FSM (app defaults)",
  pid0: "PID (app defaults)",
  rnd: "Random network",
  ap: "Autopilot (privileged)",
  // GA-G and its ablation arms (V7), named as in V7's config
  gag: "GA-G (improved)",
  dr: "GA DR",
  drvs: "GA DR+VS",
  drk3: "GA DR+K3",
  drvs90: "GA DR+VS 90g",
};
/* Report labels. The JSON's "app defaults" arms are the settings derived from
 * v2.1, which were the app's defaults when V1 ran (see the Baselines section). */
const LABEL = {
  [A.rou]: "GA roulette (Milestone 1)",
  [A.tou]: "GA tournament",
  [A.clo]: "GA clone-and-mutate (v2.1)",
  [A.dag]: "DAgger (FSM teacher)",
  [A.hyb]: "Hybrid (DAgger → GA)",
  [A.dqn]: "Double DQN",
  [A.fsm]: "FSM, tuned",
  [A.pid]: "PID, tuned",
  [A.fsm0]: "FSM, v2.1 settings",
  [A.pid0]: "PID, v2.1 settings",
  [A.rnd]: "Random network",
  [A.ap]: "Autopilot (privileged)",
  [A.gag]: "GA-G (improved)",
  [A.dr]: "Ablation: DR",
  [A.drvs]: "Ablation: DR + VS",
  [A.drk3]: "Ablation: DR + K3",
  [A.drvs90]: "Ablation: DR + VS, 90 gen.",
};
const R6 = {
  ap: "Autopilot (privileged)",
  champ: "Route champion (trained here)",
  ga: "GA from scratch, 10 generations",
  shipped: "Shipped route champion (simulation/pretrained.js)",
};

const { mannWhitneyU } = require("../experiments/harness/stats");

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs) => {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, xs.length - 1));
};
const need = (obj, key, what) => {
  if (!obj || !(key in obj)) throw new Error(`content.js: missing ${what || key}`);
  return obj[key];
};

/** A pairwise comparison oriented as a-vs-b, whichever order the JSON stored it in. */
function cmpOf(list, a, b) {
  const f = list.find((x) => x.a === a && x.b === b);
  const r = f || list.find((x) => x.a === b && x.b === a);
  if (!r) throw new Error(`content.js: no comparison ${a} vs ${b}`);
  const flip = !f;
  return {
    meanA: flip ? r.meanB : r.meanA,
    meanB: flip ? r.meanA : r.meanB,
    U: r.mannWhitney.U,
    z: flip ? -r.mannWhitney.z : r.mannWhitney.z,
    p: r.mannWhitney.p,
    pHolm: r.pHolm,
    d: flip ? -r.cliffsDelta.delta : r.cliffsDelta.delta,
    mag: r.cliffsDelta.magnitude,
  };
}

function buildContent(D) {
  const { stats, e1, e3, e5, manifest, git, host, cfg } = D;
  const W = D.v3.world;
  const V1 = D.v3.v1;
  const V2 = D.v3.v2;
  const V3 = D.v3.v3;
  const V4 = D.v3.v4;
  const V5 = D.v3.v5;
  const V6 = D.v3.v6;
  const V7 = D.v3.v7; // GA-G and its ablation (training, validation selection, leakage audit)
  const V8 = D.v3.v8; // exploratory analysis of the networks, the poses and the sensor data
  const V9 = D.v3.v9; // transfer to Colombo Fort
  const V10 = D.v3.v10; // where the held-out runs crash
  const M3 = D.v3.manifest;

  /* ---------------- v2.1 history: derived quantities ---------------- */
  const e1row = (i) => e1.rows[i];
  const runsA = e3.runs.filter((r) => r.arm === ARM.A);
  const F21 = e5.summary;

  /* ---------------- v3: world and poses ---------------- */
  const nVal = W.poses.val.length;
  const nTest = W.poses.test.length;
  const nRoutes = V6.routes.length;
  const levelsOff = W.levels.filter((l) => l.level !== 0);
  const kmOf = (cls) => need(W.byClass, cls, `road class ${cls}`).km;

  /* ---------------- v3: vehicle and sensing, from Config.defaults() ---------------- */
  const turnRad = (cfg.vehicle.turnRateDegS * Math.PI) / 180; // rad per simulated second
  const turnRadiusTop = cfg.vehicle.maxSpeedKmh / 3.6 / turnRad; // m at the top speed
  const ppm = cfg.world.pixelsPerMeter;
  const hidden = cfg.net.hidden.split(",").map(Number);
  const sizes = [cfg.sensors.rays, ...hidden, 4];
  const nParams = sizes.slice(1).reduce((s, n, i) => s + n * sizes[i] + n, 0);
  const routeSizes = need(V6.champion.network, "sizes", "route champion sizes");

  /* ---------------- v3: V1 baselines ---------------- */
  const s1 = (arm) => need(V1.summary, arm, `V1 arm ${arm}`);
  const byVal = (rows) => [...rows].sort((a, b) => b.valMean - a.valMean); // stable: first on ties stays first
  const fsmRank = byVal(V1.fsmGrid);
  const pidRank = byVal(V1.pidGrid);
  const fsmTies = V1.fsmGrid.filter((r) => r.valMean === V1.tuned.fsm.valMean).length;
  const pidWorst = pidRank[pidRank.length - 1];
  const isAppPid = (r) => Object.entries(V1.config.appDefaults).every(([k, v]) => !(k in r.params) || r.params[k] === v);

  /* ---------------- v3: V2 GA operators ---------------- */
  const OPS = ["roulette", "tournament", "clone"];
  const OPNAME = { roulette: "Roulette (Milestone 1)", tournament: "Tournament", clone: "Clone-and-mutate (v2.1)" };
  const s2 = (op) => need(V2.summary, op, `V2 operator ${op}`);
  const topFit = Math.max(...V2.runs.map((r) => r.bestFitness));
  const reached = V2.runs.filter((r) => r.bestFitness >= 0.9 * topFit);
  const ceilLo = Math.min(...reached.map((r) => r.bestFitness));
  const ceilHi = Math.max(...reached.map((r) => r.bestFitness));
  const stuck = V2.runs.filter((r) => r.bestFitness < 0.9 * topFit);
  const rouAll = V2.runs.filter((r) => r.selection === "roulette").every((r) => r.bestFitness >= 0.9 * topFit);
  const below = V2.runs.filter((r) => Math.max(...r.history.map((h) => h.best)) > r.bestFitness);
  const maxGap = Math.max(...V2.runs.map((r) => Math.max(...r.history.map((h) => h.best)) - r.bestFitness));
  const c2 = (a, b, metric) => {
    const r = V2.comparisons.find((x) => x.a === a && x.b === b && x.metric === metric);
    if (!r) throw new Error(`content.js: no V2 comparison ${a} vs ${b} (${metric})`);
    return r;
  };
  const V2VAL = "mean validation progress (per seed)";
  const V2FIT = "best-ever training fitness (per seed)";
  const v2MinP = Math.min(...V2.comparisons.map((c) => c.mannWhitney.p));
  // The smallest p the V2 test can give: every seed of one arm above every seed of the other.
  const nS = V2.config.seeds.length;
  const pSeparated = mannWhitneyU(
    Array.from({ length: nS }, (_, i) => i),
    Array.from({ length: nS }, (_, i) => nS + i)
  ).p;
  const detOk = V2.determinism.every((d) => d.identicalHistory && d.identicalChampion);
  const trainCap = M3.caps.trainingSeconds;
  const evalCap = M3.caps.evalSeconds;
  const routeCap = M3.caps.routeSeconds;

  /* ---------------- v3: V3 extensions ---------------- */
  const X = V3.summary;
  const lastAct = mean(V3.dagger.map((r) => r.lossHistory[r.lossHistory.length - 1].actAcc));
  const flatSeeds = V3.dagger.filter((r) => {
    const a = r.lossHistory.slice(0, 4).map((h) => h.acc);
    return a.every((x) => x === a[0]) && a[0] > 0.5;
  });
  const flatEx = flatSeeds[0];
  const valCauses = (runs) => {
    const c = {};
    let n = 0;
    for (const r of runs) for (const v of r.val) (c[v.cause] = (c[v.cause] || 0) + 1), n++;
    return { c, n };
  };
  const dqnVal = valCauses(V3.dqn);
  const hybMaxSeed = V3.hybrid.reduce((a, r) => {
    const v = mean(r.val.map((x) => x.progressM));
    return v > a.v ? { seed: r.seed, v } : a;
  }, { seed: null, v: -Infinity });

  /* ---------------- v3: V4 held-out ---------------- */
  const s4 = (arm) => need(V4.summary, arm, `V4 arm ${arm}`);
  const mu4 = (arm) => s4(arm).progress.mean;
  const share4 = (arm, ...causes) => causes.reduce((s, c) => s + (s4(arm).causes[c] || 0), 0) / s4(arm).runs;
  const c4 = (a, b) => cmpOf(V4.comparisons, a, b);
  const LEARNED = [A.rou, A.tou, A.clo, A.dag, A.hyb, A.dqn];
  const TIED = [A.rou, A.tou, A.clo, A.dag, A.hyb];
  const rank4 = Object.keys(V4.summary).sort((a, b) => mu4(b) - mu4(a));
  const bestLearned = LEARNED.reduce((a, b) => (mu4(b) > mu4(a) ? b : a));
  const tiedLo = Math.min(...TIED.map(mu4));
  const tiedHi = Math.max(...TIED.map(mu4));
  const tiedPairs = [];
  for (let i = 0; i < TIED.length; i++) for (let j = i + 1; j < TIED.length; j++) tiedPairs.push(c4(TIED[i], TIED[j]));
  const tiedMinP = Math.min(...tiedPairs.map((c) => c.p));
  const tiedMaxHolmMin = Math.min(...tiedPairs.map((c) => c.pHolm));
  const vsFsm = TIED.map((a) => c4(a, A.fsm));
  const vsFsmHolmMax = Math.max(...vsFsm.map((c) => c.pHolm));
  const vsFsmDLo = Math.min(...vsFsm.map((c) => c.d));
  const vsFsmDHi = Math.max(...vsFsm.map((c) => c.d));
  const rouFsm = c4(A.rou, A.fsm);
  const rouDqn = c4(A.rou, A.dqn);
  const mdbf = (arm) => {
    const rs = V4.records.filter((r) => r.arm === arm);
    const c = rs.filter((r) => r.collision).length;
    return c ? rs.reduce((s, r) => s + r.travelM, 0) / c : null;
  };
  const rndSeeds = need(s4(A.rnd), "perSeedMeans", "random-network seed means");
  const rndTop = rndSeeds.reduce((a, b) => (b.mean > a.mean ? b : a));
  const rndRest = Math.max(...rndSeeds.filter((s) => s !== rndTop).map((s) => s.mean));
  const nPairs4 = V4.comparisons.length;

  /* ---------------- GA-G (V7), exploratory analysis (V8), transfer (V9), failures (V10) ---------------- */
  /** A comparison of the pre-registered family (GA-G against one arm), as V4 or V9 stored it. */
  const prim = (v, a, b) => {
    const r = v.primary.find((x) => x.a === a && x.b === b);
    if (!r) throw new Error(`content.js: no primary comparison ${a} vs ${b}`);
    return r;
  };
  /** Mean difference with its 95% CI, Holm-adjusted Wilcoxon p and Cliff's delta. */
  const pstat = (r) =>
    `${sg(r.meanDiff.mean, 0)} m, 95% CI ${sg(r.meanDiff.lo, 0)} to ${sg(r.meanDiff.hi, 0)} m; ` +
    `Wilcoxon p = ${fp(r.wilcoxon.pHolm)} after Holm; Cliff's delta ${sg(r.cliffsDelta.delta)}`;
  const ABL = [A.dr, A.drvs, A.drk3, A.gag, A.drvs90]; // in V7's order
  const arm7 = (arm) => {
    const a = V7.config.arms.find((x) => x.name === arm);
    if (!a) throw new Error(`content.js: no V7 arm ${arm}`);
    return { ...a, ...need(V7.summary, a.id, `V7 summary ${a.id}`) };
  };
  const a90 = arm7(A.drvs90);
  const [, vsEvery, vsTop] = V7.config.validationSelection.match(/every (\d+) generations.*?the (\d+) genomes/) || [];
  if (!vsEvery) throw new Error("content.js: V7 validation-selection rule not recognised");
  const gGa = prim(V4, A.gag, A.rou), gFsm = prim(V4, A.gag, A.fsm);
  const tGa = prim(V9, A.gag, A.rou), tFsm = prim(V9, A.gag, A.fsm);
  const s9 = (arm) => need(V9.summary, arm, `V9 arm ${arm}`);
  const R10 = V10.radiiM[0];
  const jr = (arm) => need(need(V10.arms, arm, `V10 arm ${arm}`).junction.within, R10, `V10 radius ${R10}`);
  const K8 = V8.network.kadawatha, C8 = V8.network.colombo, cor8 = V8.poses.correlations;
  const fsm8 = need(V8.sensors.arms, A.fsm, "V8 sensors of the tuned FSM");
  const steer8 = fsm8.actionShare.left + fsm8.actionShare.right;
  const rho8 = (c) => sg(c.rho, 2);

  /* ---------------- v3: V5 ablations ---------------- */
  const row5 = (id) => {
    const r = V5.rows.find((x) => x.id === id);
    if (!r) throw new Error(`content.js: no V5 row ${id}`);
    return r;
  };
  const v5m = (id) => row5(id).valMean.mean;

  /* ---------------- v3: V6 routes ---------------- */
  const s6 = (arm) => need(V6.summary, arm, `V6 arm ${arm}`);
  const c6 = (a, b) => cmpOf(V6.comparisons, a, b);
  const gaRuns6 = V6.records.filter((r) => r.arm === R6.ga);
  const gaArrived6 = gaRuns6.filter((r) => r.arrived).length;
  const gaArrSeeds6 = new Set(gaRuns6.filter((r) => r.arrived).map((r) => r.seed)).size;
  const gaArr6 = `${gaArrived6} of ${gaRuns6.length} runs (${s6(R6.ga).seeds} seeds)`;
  const apShares = V6.records.filter((r) => r.arm === R6.ap).map((r) => r.share);
  const champAllColl = (s6(R6.champ).causes.goal || 0) + (s6(R6.champ).causes.collision || 0) === s6(R6.champ).runs;
  const sameShipped = s6(R6.shipped).arrivals === s6(R6.champ).arrivals && c6(R6.champ, R6.shipped).p === 1;

  /* ---------------- run budget ---------------- */
  const cpuHours = M3.totalCpuSeconds / 3600;
  const wallOf = (id) => need(M3.experiments, id, `manifest ${id}`).wallSeconds;

  const fig = (id, file, caption, wide = false) => {
    if (!D.svg[file]) throw new Error(`content.js: missing figure ${file}`);
    return { t: "fig", id, file, caption, wide, svg: D.svg[file] };
  };

  /** A screenshot of the running application, inlined as a data URI. */
  const shot = (id, file, caption, wide = false) => {
    if (!D.png || !D.png[file]) throw new Error(`content.js: missing screenshot ${file}`);
    return {
      t: "fig",
      id,
      file,
      caption,
      wide,
      svg: `<img src="${D.png[file]}" alt="${caption.replace(/"/g, "'")}" style="width:100%;height:auto;display:block;border:0.4pt solid #c3c2b7"/>`,
    };
  };

  const B = [];
  const p = (text) => B.push({ t: "p", text });
  const h1 = (text, id) => B.push({ t: "h1", text, id });
  const h2 = (text, id) => B.push({ t: "h2", text, id });
  const li = (items, ordered = false) => B.push({ t: "list", items, ordered });

  B.push({ t: "toc" });

  /* ================================================================
   * I. INTRODUCTION
   * ================================================================ */
  h1("Introduction", "intro");

  p(
    "Autonomous driving research is dominated by two kinds of artefact. At one end sit " +
      "photo-realistic simulators such as CARLA [[ref:carla]], which model sensing and dynamics in " +
      "great detail but present the control problem as a closed box: a student who trains a policy " +
      "inside one of them learns how to call an API, not how a perception-to-actuation loop is " +
      "constructed. At the other end sit toy demonstrations on closed oval tracks, where a car that " +
      "learns to hold a constant steering angle can look competent indefinitely. Neither extreme " +
      "forces the practitioner to confront the part of the problem that actually decides whether a " +
      "learned controller works: the quality of the objective it is optimising, and whether the " +
      "environment is structurally rich enough for that objective to mean anything."
  );
  p(
    "This capstone occupies the space between them. The system is a browser-based two-dimensional " +
      "driving simulator built from first principles — kinematics, ray-cast range sensing, polygon " +
      "collision detection, a multilayer perceptron with hand-written backpropagation and the Adam " +
      "optimiser, a genetic algorithm, DAgger imitation learning and Double DQN are all written for " +
      "this project, with no machine-learning framework and no game engine. Its world is not a " +
      "hand-drawn oval but the real road network of Kadawatha, Sri Lanka, imported from " +
      `OpenStreetMap [[ref:osm]]: ${n0(W.nodes)} nodes and ${n0(W.segments)} road segments covering ` +
      `${n1(W.roadKm)} km of road, expanded into ${n0(W.borders.segments)} collision boundaries, with ` +
      "bridges and tunnels kept apart as separate levels and the speed limits of each road enforced. " +
      "Because every layer is visible, the failure modes are visible too."
  );
  p(
    "That transparency turned out to matter more than expected. The version of the system submitted " +
      "with the May 2026 report draft (earlier offering), version 2.1, **could not learn at all**, for a " +
      "reason that no amount of watching the simulator run would have revealed. The route-progress objective " +
      "driving the genetic algorithm returned exactly zero at every location in the world. Every " +
      "individual in every generation tied. Selection was a coin flip, and the visible behaviour — cars " +
      "driving, dying, respawning, a generation counter incrementing, a live network visualiser " +
      "animating — was indistinguishable from learning. It took a measurement harness, not a " +
      "demonstration, to find it. That defect and its repair are kept in this report as v2.1 history " +
      "([[sec:v21]])."
  );
  p(
    "The present report evaluates version 3 of the simulator, rebuilt after that repair. Its central " +
      "finding is comparative and unflattering to learning: on start poses never seen in training, a " +
      `tuned three-parameter reactive heuristic drives ${m0(mu4(A.fsm))} along the road network, while ` +
      `no learned controller exceeds ${m0(mu4(bestLearned))}. The genetic algorithm with the operators ` +
      "promised in the Milestone 1 definition, two alternative operators, imitation learning and a " +
      "hybrid of the two cannot be told apart from one another, and deep Q-learning trails far behind. " +
      "Given route guidance as an input, however, an evolved network reaches its destination on " +
      `${n0(s6(R6.champ).arrivals)} of ${n0(nRoutes)} held-out routes. The rest of the report explains ` +
      "how those numbers were obtained and what they do and do not show."
  );

  h2("Problem statement", "problem");
  p(
    "The problem addressed is the *evaluation* of learned control strategies for autonomous driving " +
      "in structurally complex road topologies. Concretely: given a vehicle with a five-beam range " +
      "sensor and four binary actuators, operating on a real urban road graph, how far along the road " +
      "network can a neural controller travel before failing — when its weights are evolved by a " +
      "genetic algorithm, learned by imitating a teacher, or learned from reward — and how does that " +
      "compare against hand-written controllers given the same sensing and the same actuators?"
  );
  p(
    "The question is deliberately comparative. A learning result reported on its own is " +
      "uninterpretable: without a baseline, a policy that survives twenty seconds could be a " +
      "sophisticated navigator or a car driving in a large circle. The Milestone 1 project " +
      "definition committed to exactly this comparison — an evolved network against a rule-based " +
      "heuristic — and this report delivers it, together with the reference supplied by a controller " +
      "that is allowed to see the map."
  );

  h2("Contributions", "contributions");
  li([
    "**An end-to-end system**, from OpenStreetMap ingestion through geometric world construction, " +
      "synthetic range sensing, hand-written neural inference and training (evolution, " +
      "backpropagation with Adam, imitation and Q-learning), to quantitative evaluation — with no " +
      "machine-learning dependencies of any kind.",
    "**A reproducible headless evaluation harness** that loads the application's own source files " +
      "into a Node.js context, installs a seeded pseudo-random generator in place of `Math.random`, " +
      "and trains every controller from scratch; a repeated training run reproduces its whole " +
      "history exactly.",
    `**Tuned baselines on held-out poses.** A reactive heuristic and a proportional controller ` +
      `grid-searched over ${n0(V1.fsmGrid.length)} and ${n0(V1.pidGrid.length)} settings on ` +
      `${nVal} validation poses, a random network, and a map-aware autopilot as a privileged ` +
      `reference, compared with every learned controller on ${nTest} test poses never used for ` +
      "training or tuning.",
    "**A controlled comparison of learning methods**: three reproduction operators for the genetic " +
      "algorithm, DAgger imitation of the heuristic, a DAgger-then-evolution hybrid and Double DQN, " +
      "with Holm-adjusted rank tests and effect sizes.",
    "**A route-following result**: a network given route and speed inputs, evolved on a new route " +
      `every generation, evaluated on ${nRoutes} held-out routes of ${V6.config.routes.minKm}–` +
      `${V6.config.routes.maxKm} km.`,
    "**A diagnosed and repaired silent failure** in v2.1, kept as history: the as-committed objective " +
      `produced ${e1row(0).distinctFitnessValues} distinct fitness value across a population of ` +
      `${e1row(0).populationSize}, against ${e1row(2).distinctFitnessValues} for the repaired one.`,
    "**An ablation study** over network depth and width, activation, mutation strength and beam count.",
    "**A genetic algorithm trained for generalisation (GA-G)**, built after the technical checkpoint " +
      "showed that the evolved champions had learned their training road rather than how to drive. It " +
      `trains from random starts kept ${V7.pool.excludeM} m from every held-out pose, scores each ` +
      "genome on three starts and chooses its champion on the validation poses. It doubles the " +
      `held-out progress of the Milestone 1 operator (${m0(mu4(A.rou))} to ${m0(mu4(A.gag))}) and ` +
      "carries over to a second city it never saw.",
    "**An exploratory analysis and a failure analysis**: what the road network and the sensor data " +
      "look like, and where on the network the learned controllers crash.",
  ]);

  h2("From v2.1 to v3", "v3changes");
  p(
    "Version 2.1 was evaluated in the August 2026 edition of this report. Version 3 changes the " +
      "world, the vehicle and the learning code, so its results replace the v2.1 results rather than " +
      "extend them. The world is now the Kadawatha extract in metric units, with levels, speed limits " +
      "and a repaired road graph ([[sec:data]]); the vehicle uses real accelerations and a turn rate in " +
      "degrees per second ([[sec:system]]); the genetic algorithm now has the roulette selection, " +
      "uniform crossover and Gaussian mutation that Milestone 1 promised, with the v2.1 operator kept " +
      "as a comparator; and the network gained backpropagation and Adam, which made imitation " +
      "learning, deep Q-learning and a hybrid possible ([[sec:method]]). The application also gained " +
      "a world map, directions with stops and place search. Three pieces of v2.1 material are kept, " +
      "each labelled: the fitness-signal diagnostic and the defect it exposed ([[sec:v21]]), the " +
      "corrections to earlier submissions (Appendix C), and the source listings of the defect and its " +
      "repair (Appendix G). The v2.1 sources, results and figures remain in the repository under " +
      "`experiments/legacy_v2.1/`, `experiments/results/` and `experiments/figures/`."
  );

  h2("Structure of this report", "structure");
  p(
    "[[sec:related]] positions the work against the neuroevolution, imitation and reinforcement " +
      "learning and simulation literature. [[sec:scope]] states the bounded scope choices and the " +
      "research questions. [[sec:data]] covers data sourcing, geometric engineering and data quality. " +
      "[[sec:system]] and [[sec:method]] describe the system and the learning methods. " +
      "[[sec:baselines]] and [[sec:protocol]] describe what the learned agents are measured against " +
      "and how. [[sec:results]] presents the v3 results and the v2.1 history, [[sec:discussion]] " +
      "interprets them, and [[sec:limitations]] states the limitations and trade-offs. Appendix A is " +
      "the required reproducibility checklist; Appendix C records corrections to earlier submissions."
  );

  B.push(
    fig(
      "arch",
      "fig_v3_architecture.svg",
      "The simulator v3 pipeline. OpenStreetMap data becomes a road graph with collision borders on separate levels; the driving task builds Dijkstra route fields from the start through any stops to the goal; the car senses the borders with range beams; the learning modes train networks on that loop; and the application draws it all. The headless harness drives the same world and task code, the baselines and the map-aware autopilot share the cars' actuators, and the shipped champions are networks this code trained.",
      true
    )
  );

  /* ================================================================
   * II. RELATED WORK
   * ================================================================ */
  h1("Background and Related Work", "related");

  h2("Neuroevolution as an alternative to gradient methods");
  p(
    "Neuroevolution optimises the weights, and sometimes the topology, of a neural network with an " +
      "evolutionary algorithm rather than by gradient descent [[ref:holland,neat]]. Its appeal in " +
      "control is structural: the objective need not be differentiable, and no labelled trajectories " +
      "are required. In sequential decision problems the reward is typically sparse and delayed — a " +
      "vehicle either completes a manoeuvre or does not — which is precisely the regime where " +
      "backpropagation has nothing to propagate without an intermediate value function to " +
      "manufacture one."
  );
  p(
    "The practical viability of the approach at scale was demonstrated by Salimans et al., who " +
      "showed that a simple evolution strategy is competitive with policy-gradient reinforcement " +
      "learning on standard control benchmarks while parallelising almost perfectly [[ref:es]]. " +
      "Koutník et al. had earlier evolved recurrent controllers with over a million weights for " +
      "vision-based driving in TORCS [[ref:koutnik]]. Stanley and Miikkulainen's NEAT introduced " +
      "topology evolution with historical markings and speciation [[ref:neat]]; the present work " +
      "uses a fixed topology per run, a deliberate simplification whose consequences are discussed in " +
      "[[sec:limitations]]."
  );

  h2("Imitation and reinforcement learning");
  p(
    "The two gradient-based alternatives studied here sit on either side of neuroevolution. " +
      "End-to-end supervised imitation [[ref:bojarski]] learns a policy from demonstrations, but a " +
      "policy trained only on the teacher's states drifts into states the teacher never visited, " +
      "where its errors compound. DAgger [[ref:dagger]] addresses this by letting the learner drive, " +
      "asking the teacher to label the states the learner actually reaches, and retraining on the " +
      "growing dataset. In this project demonstrations are cheap, because the rule-based heuristic " +
      "sees exactly what the network sees and can label any state, so DAgger needs no human driver."
  );
  p(
    "Deep Q-learning [[ref:dqn]] learns an action-value function from reward alone, stabilised by " +
      "an experience-replay buffer and a periodically synchronised target network. Double DQN " +
      "[[ref:ddqn]] removes the overestimation that comes from using the same network both to choose " +
      "and to evaluate the next action. Both gradient methods are trained here with Adam " +
      "[[ref:adam]], written by hand together with backpropagation and checked against numerical " +
      "gradients."
  );

  h2("Objective specification and deception");
  p(
    "The dominant failure mode of evolutionary control is not slow convergence but a badly " +
      "specified objective. Lehman and Stanley's work on deception showed that an objective function " +
      "can *actively* misdirect search toward dead ends, and that abandoning the objective in favour " +
      "of behavioural novelty often solves deceptive problems more reliably [[ref:novelty]]. The " +
      "wider literature on specification gaming and reward misspecification makes the same point " +
      "from the safety side [[ref:amodei]]."
  );
  p(
    "The v2.1 history in this report is an extreme and instructive case: an objective that was not " +
      "deceptive but *degenerate*. It did not point the search in a wrong direction; it pointed nowhere " +
      "at all, because it was constant. The distinction matters diagnostically. A deceptive objective " +
      "produces confident, wrong behaviour that improves on its own terms and is therefore detectable " +
      "by inspecting what the agent learned. A degenerate one produces a flat learning curve, a " +
      "population whose fitness values are identical, and a system that still *looks* like it is " +
      "training. Sculley et al.'s catalogue of hidden technical debt in machine-learning systems " +
      "anticipates exactly this class of fault: the entanglement of a data loader with a downstream " +
      "consumer that silently assumes a field the loader never populates [[ref:sculley]]."
  );

  h2("Simulation platforms and the transparency trade-off");
  p(
    "CARLA [[ref:carla]] and comparable platforms provide validated dynamics, sensor models and " +
      "traffic scenarios. The cost is opacity: a result obtained inside such a simulator is " +
      "conditional on modelling decisions the experimenter cannot inspect, and the sim-to-real gap " +
      "is addressed by techniques such as domain randomisation [[ref:tobin]] that presuppose control " +
      "over the very parameters a closed simulator hides. Building the simulator from scratch " +
      "inverts the trade: fidelity is much lower, but every assumption is auditable and every " +
      "failure is attributable. Given that the research question here concerns the *learning " +
      "process* rather than physical realism, that is the correct side of the trade to be on — a " +
      "position made concrete by the fact that the defect reported in [[sec:v21]] would have " +
      "been invisible behind a simulator API."
  );

  h2("Evaluation methodology in evolutionary and reinforcement learning");
  p(
    "A recurring criticism of empirical work in this area is that results are reported from a " +
      "single run, on the conditions the method was developed against, without a competitive " +
      "baseline. Each of those three omissions is individually sufficient to make a result " +
      "unfalsifiable, and together they describe the May 2026 report draft of this project accurately. " +
      "The protocol adopted here is a direct response: multiple independent seeds with dispersion " +
      "reported rather than a single champion; a train/validation/test split over initial " +
      "conditions; baselines tuned on the validation split so that the comparison is not decided by " +
      "how much effort each side received; and rank-based tests with effect sizes rather than " +
      "means alone."
  );
  p(
    "Two methodological choices deserve explicit defence because they are less common. First, the " +
      "primary metric is computed with an instrument that is independent of the training signal: " +
      "every controller, whatever it was trained on, is scored by the same route-progress measure " +
      "from the same held-out poses. Without this, an imitation learner trained on a cross-entropy " +
      "loss could not be compared with an evolved network trained on distance. Second, a " +
      "*privileged* reference controller is included. Reporting a learned agent's collision rate " +
      "without knowing what a controller with map knowledge achieves on the same plant invites the " +
      "reader to attribute the entire residual to the policy or to the plant without evidence for " +
      "either; [[sec:results]] uses the reference to separate the two."
  );

  h2("Geometric baselines");
  p(
    "Pure pursuit [[ref:coulter]] remains the standard geometric path-tracking baseline: it selects " +
      "a goal point a look-ahead distance along a reference path and steers toward it. It requires " +
      "the path, which a learned agent operating on raw range readings does not have, so in this " +
      "study the pure-pursuit autopilot serves as a privileged reference rather than as a competing " +
      "method. Reactive wall-following and proportional steering on sensor asymmetry are the " +
      "classical non-privileged heuristics, and both are implemented and tuned here."
  );

  /* ================================================================
   * III. SCOPE
   * ================================================================ */
  h1("Problem Definition and Scope", "scope");

  h2("Bounded scope choices");
  p(
    "Following the capstone's scoping framework, the project is defined by four explicit choices. " +
      "Three are unchanged from the Milestone 1 definition; the technique category was widened in v3."
  );
  li([
    "**Problem type — control and optimisation.** The system emits actuation commands to maximise " +
      "an objective, rather than predicting a label.",
    "**Data type — graph and synthetic sensor data.** The environment is a geospatial graph " +
      "(OpenStreetMap nodes and ways); the agent observes synthetic range readings derived from " +
      "ray casting against that geometry, plus speed and route guidance in the route-following " +
      "extension.",
    "**Technique category — neuroevolution, with imitation and reinforcement learning as " +
      "extensions.** A multilayer perceptron whose weights are optimised by a genetic algorithm is " +
      "the Milestone 1 core; DAgger, Double DQN and a hybrid are compared against it.",
    "**System context — comparative analysis.** The deliverable is a testbed producing empirical " +
      "comparisons between control strategies, not a deployed product.",
  ]);
  p(
    "No external large language model is used anywhere in the pipeline, so the capstone's " +
      "requirements governing LLM-based projects do not apply to this submission."
  );

  h2("Research questions", "rqs");
  li([
    "**RQ1 (v2.1 history).** Did the route-progress objective as committed for the May 2026 " +
      "submission provide usable selection pressure?",
    "**RQ2.** Does the Milestone 1 reproduction operator — roulette selection, uniform crossover, " +
      "Gaussian mutation and elitism — produce better controllers than tournament selection or the " +
      "v2.1 clone-and-mutate operator?",
    "**RQ3.** Do the gradient-based extensions — DAgger imitation of the heuristic, a " +
      "DAgger-then-evolution hybrid and Double DQN — do better than neuroevolution with the same " +
      "sensing?",
    "**RQ4.** How do the learned controllers compare with tuned rule-based baselines and with a " +
      "map-privileged autopilot on start poses never seen during training?",
    "**RQ5.** Which design choices — hidden layers, activation, mutation strength, beam count — " +
      "actually matter?",
    "**RQ6.** Can an evolved network given route and speed inputs follow a route to a destination, " +
      "and how far is it from the privileged autopilot?",
    "**RQ7.** Does training for generalisation (random starts away from the held-out poses, several " +
      "starts per genome and a champion chosen on validation poses) close the gap between the evolved " +
      "controller and the tuned heuristic, on held-out poses and in a second city?",
  ]);

  h2("Success criteria");
  p(
    "The project succeeds if it produces a working end-to-end pipeline, a statistically defensible " +
      "comparison against at least one non-trivial baseline, and an honest account of where the " +
      "approach fails. Reaching a particular route-progress figure is explicitly *not* a success " +
      "criterion, because the appropriate figure is unknown a priori; the autopilot reference " +
      "exists to supply that missing context."
  );

  /* ================================================================
   * IV. DATA
   * ================================================================ */
  h1("Data: Sources, Engineering and Quality", "data");

  const fetched = new Date(W.fetchedAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const clipFactor = 1.2; // utils/osmImporter.js CLIP_FACTOR
  const lat0 = (W.center.lat * Math.PI) / 180;
  // Relative change of the Mercator scale factor (sec φ) from the centre to the clip rim.
  const scaleDrift = Math.tan(lat0) * ((((W.radiusM * clipFactor) / 110574) * Math.PI) / 180);

  h2("Source and provenance");
  p(
    "The world derives from OpenStreetMap [[ref:osm]]. The Kadawatha extract was downloaded through " +
      `the Overpass API on ${fetched} for a radius of ${n1(W.radiusM / 1000)} km around ` +
      `${W.center.lat.toFixed(4)}° N, ${W.center.lon.toFixed(4)}° E, kept in a compact form ` +
      "(node coordinates and way tags), and committed as a script the page loads directly: " +
      `\`maps/bundled/kadawatha.js\`, ${n0(D.bundleBytes)} bytes (${n1(D.bundleBytes / 1e6)} MB). ` +
      "Committing the extract rather than querying Overpass at run time is a deliberate " +
      "reproducibility decision: Overpass responses vary with server state and with later edits to " +
      "the map, so a live query would make the experiments unrepeatable. Every experiment in this " +
      "report uses the bundle. The application can also download other places, and further map " +
      "squares as the view moves, but none of that live data enters the measurements."
  );
  p(
    "The second data source is entirely synthetic and generated online: the range readings produced " +
      "by casting rays from the vehicle against the road boundary geometry, plus the car's speed and " +
      "route guidance when those inputs are switched on. These are the only observations any learned " +
      "policy in this study receives."
  );

  h2("From OpenStreetMap to a drivable world");
  p(
    "The importer (`utils/osmImporter.js`) keeps the drivable road classes from motorway down to " +
      "living street; service roads are left out by default. Each way carries its class, name, route " +
      "number, one-way flag, speed limit and vertical level, where a bridge sits at level 1 or its " +
      "OSM layer, a tunnel at −1 or its layer, any other road at its OSM layer (clamped to −3 to 3), " +
      "and a road with no layer at ground level. Ways are clipped " +
      `to ${clipFactor} times the area radius, nodes closer than 1.5 m are fused into one junction ` +
      "(never across levels, so a bridge does not fuse with the road beneath it), polylines are " +
      "simplified with Douglas–Peucker at 1.5 m, and only the connected network is kept."
  );
  p(
    "The road graph is then turned into a surface. Each segment becomes an *envelope* — a rounded " +
      `rectangle of the uniform Milestone 1 road width, ${cfg.world.roadWidthM} m — and the envelopes ` +
      "are combined by a boolean polygon union whose outline becomes the collision borders. The union " +
      "is computed per level and per 500 m geometry cell, so that loading more map only rebuilds the " +
      "cells it touches, and every border is tagged with its level. A car and its range beams meet " +
      `only the borders of the level the car is on. The result is ` +
      `${n0(W.borders.segments)} border segments, ${n1(W.borders.km)} km of kerb in all. Buildings ` +
      `(${n0(W.buildings)}) and land-use areas (${n0(W.areas)}) are drawn but are not collidable, a ` +
      "modelling limitation recorded in [[sec:limitations]]."
  );

  B.push(
    fig(
      "map",
      "fig_v3_map.svg",
      `The Kadawatha road network. The large marker is the training start used by every evolutionary run; the ${nVal} validation poses tune the baselines and select ablation variants, and the ${nTest} test poses are used once, for the held-out comparison. The ${nRoutes} lines are the held-out routes of the route-following experiment. The topology contains loops, T-junctions, dead ends, an expressway and grade-separated crossings rather than a closed circuit.`
    )
  );

  h2("Descriptive statistics");
  const deg = W.degreeHistogram;
  const degTotal = Object.values(deg).reduce((a, b) => a + b, 0);
  const junctions = Object.entries(deg).filter(([k]) => Number(k) >= 3).reduce((s, [, v]) => s + v, 0);
  p(
    "[[tab:data]] summarises the ingested world. Three properties dominate the difficulty of the " +
      `control task. First, it is a residential network: ${n1(kmOf("residential"))} of its ` +
      `${n1(W.roadKm)} km are residential streets and another ${n1(kmOf("living_street"))} km are ` +
      `lanes, against ${n1(kmOf("motorway"))} km of expressway. Second, it is full of junctions and ` +
      `dead ends: ${n0(junctions)} nodes (${pct(junctions / degTotal)}) are junctions of degree three ` +
      `or more and ${n0(deg[1])} (${pct(deg[1] / degTotal)}) are dead ends, which a car that may not ` +
      "turn round cannot leave. Third, the road is narrow relative to the car: a " +
      `${cfg.world.roadWidthM} m surface for a ${cfg.vehicle.lengthM} × ${cfg.vehicle.widthM} m vehicle, ` +
      "with no lane discipline in the default configuration."
  );

  const classOrder = Object.keys(W.byClass).sort((a, b) => W.byClass[b].km - W.byClass[a].km);
  B.push({
    t: "table",
    id: "data",
    prose: true,
    caption: "Descriptive statistics of the Kadawatha world",
    head: ["Property", "Value"],
    rows: [
      { group: "Road graph" },
      ["Nodes", n0(W.nodes)],
      ["Road segments", n0(W.segments)],
      ["Road length", `${n1(W.roadKm)} km`],
      ["OSM ways / named roads", `${n0(W.ways)} / ${n0(W.namedRoads)}`],
      [
        `Nodes of degree ${Object.keys(deg).sort((a, b) => a - b).join(" / ")}`,
        Object.keys(deg).sort((a, b) => a - b).map((k) => n0(deg[k])).join(" / "),
      ],
      [
        "Reachable from the training start",
        `${n0(W.reachability.twoWay.nodes)} nodes (${pct(W.reachability.twoWay.nodeShare, 1)}); farthest ${n2(W.reachability.twoWay.farthestKm)} km`,
      ],
      [
        "… with one-way streets respected",
        `${n0(W.reachability.oneWayRespected.nodes)} nodes (${pct(W.reachability.oneWayRespected.nodeShare, 1)}); farthest ${n2(W.reachability.oneWayRespected.farthestKm)} km`,
      ],
      { group: "Road classes (segments, km)" },
      ...classOrder.map((c) => [c.replace("_", " "), `${n0(W.byClass[c].segments)}, ${n1(W.byClass[c].km)} km`]),
      { group: "Attributes" },
      ["One-way segments", `${n0(W.oneWay.segments)} (${n1(W.oneWay.km)} km)`],
      ["Speed limit tagged in OSM", `${n0(W.speedTaggedSegments)} of ${n0(W.segments)} segments`],
      ["Ramp (link) segments", n0(W.links)],
      ["Levels (lowest to highest)", `${W.levels.length} (${W.levels[0].level} to ${W.levels[W.levels.length - 1].level})`],
      ["Segments off ground level", `${n0(levelsOff.reduce((s, l) => s + l.segments, 0))} (${n1(levelsOff.reduce((s, l) => s + l.km, 0))} km)`],
      ["Segments lifted to separate overlaps", n0(W.separatedSegments)],
      { group: "Derived geometry" },
      ["Collision border segments", `${n0(W.borders.segments)} (${n1(W.borders.km)} km)`],
      ["Buildings / land-use areas (not collidable)", `${n0(W.buildings)} / ${n0(W.areas)}`],
      ["Extent", `${n2(W.extentKm.width)} × ${n2(W.extentKm.height)} km`],
      { group: "Poses" },
      ["Training start", `${W.trainingStart.name} (${W.trainingStart.highway}, degree ${W.trainingStart.degree})`],
      ["Pose candidates", n0(W.poses.candidates)],
      ["Validation / test poses", `${nVal} / ${nTest}`],
    ],
    note: "Generated by V0 of `experiments/v3/run.js`; the full record is `experiments/results_v3/v0_world.json`.",
  });

  B.push(
    fig(
      "degree",
      "fig_v3_degree.svg",
      "Node degree distribution of the road graph. Degree-2 nodes are ordinary road curvature; degree-1 nodes are dead ends; degree 3 and above are junctions, where a car that sees only five range beams has to pick a branch."
    )
  );

  h2("Exploratory analysis (V8)", "eda");
  const jj8 = K8.junctionToJunctionM;
  p(
    `Junctions dominate the task. The median link between two junctions is ${m0(jj8.median)} ` +
      `(interquartile range ${n0(jj8.q1)}–${n0(jj8.q3)} m), so a car at 40 km/h meets a junction about ` +
      `every ${n0(jj8.median / (40 / 3.6))} s, and ${pct(K8.deadEndShare.ofNodes)} of the nodes are dead ` +
      "ends. This is why fitness counts progress along the network rather than distance driven: a wrong " +
      "turn into a dead end ends the run. [[fig:eda]] sets the training network beside Colombo Fort, the " +
      `transfer network of [[sec:transfer]]. In Colombo, ${pct(C8.oneWay.shareOfKm)} of the road length is ` +
      `one-way, against ${pct(K8.oneWay.shareOfKm)} in Kadawatha; ${pct(C8.deadEndShare.ofNodes)} of the ` +
      `nodes are dead ends, against ${pct(K8.deadEndShare.ofNodes)}; and the roads bend less.`
  );
  B.push(
    fig(
      "eda",
      "fig_v3_eda_network.svg",
      "The training network (Kadawatha) and the transfer network (Colombo Fort): road length by class, distance between junctions, and the bend at nodes between junctions.",
      true
    )
  );
  p(
    "How hard a start is depends on the controller. Over the test poses, the tuned heuristic's progress " +
      "falls with the number of junctions within 500 m of the start (Spearman [[ref:spearman]] " +
      `ρ = ${rho8(cor8[A.fsm].junctionsWithin500m)}, Holm-adjusted p = ${fp(cor8[A.fsm].junctionsWithin500m.pHolm)}), ` +
      "while the Milestone 1 GA's falls with how much the road bends in its first 300 m " +
      `(ρ = ${rho8(cor8[A.rou].turningWithin300mDeg)}, p = ${fp(cor8[A.rou].turningWithin300mDeg.pHolm)}). ` +
      "The sensor and action data recorded on the validation poses are redundant and imbalanced. " +
      `Neighbouring side beams are correlated (about ${n1(fsm8.beamCorrelation[0][1])}), the centre beam ` +
      `sees nothing within ${cfg.sensors.rangeM} m in ${pct(fsm8.beams[2].zeroShare)} of the frames, and ` +
      `the tuned heuristic steers in only ${pct(steer8, 1)} of them. A learner that never steered would ` +
      `agree with it ${pct(1 - steer8)} of the time, which is the figure the imitation accuracy in ` +
      "[[sec:extensions]] has to be read against."
  );

  h2("Data quality problems and how they were handled");
  p(
    "Five quality problems in the extract are worth recording, because each has a direct " +
      "consequence for the experiments."
  );
  p(
    "**Near-miss junctions.** OpenStreetMap often has T and Y junctions whose ways stop a metre or two " +
      "short of the road they meet, or cross it without a shared node. On the ground the two surfaces " +
      "overlap; in the route graph they are unconnected, so a car could drive onto a road the route " +
      "field thinks it cannot reach. The importer fuses nodes within 1.5 m and then joins every dead " +
      "end that lies within 8 m of another road on the same level, at an existing node within 2 m of " +
      "the nearest point or else by splitting that road there, except at the rim of the loaded area where roads are cut on purpose. This is the " +
      "graph preprocessing the Milestone 1 definition promised and v2.1 did not deliver."
  );
  p(
    "**Roads that overlap without meeting.** A bridge's ground-level approach can still lie over the " +
      "road beside it, OSM ways sometimes cross without a junction, and the two carriageways of a dual " +
      "carriageway run side by side with nothing between them in the data. If such roads shared one " +
      "surface, a car could slide from one onto the other without passing a junction. The world " +
      "builder finds these overlaps, gives a road that approaches a mapped bridge or tunnel the " +
      "deck's level, and otherwise lifts the less important of the two roads one level (on a tie, the " +
      `one that comes first in the road list); ${n0(W.separatedSegments)} segments were lifted this way, in addition to the bridges and ` +
      "tunnels mapped as such."
  );
  p(
    "**Disconnected components.** Clipping a circle out of a road network leaves fragments. Only the " +
      "connected network is kept, so every node is reachable from the training start " +
      `(${pct(W.reachability.twoWay.nodeShare, 1)}). With one-way streets respected, ` +
      `${pct(W.reachability.oneWayRespected.nodeShare, 1)} of nodes remain reachable. Respecting one-way ` +
      `streets is an option that is off by default, so the ${n0(W.oneWay.segments)} one-way segments ` +
      `(${n1(W.oneWay.km)} km) are scored as two-way roads in every experiment here: a car may drive ` +
      "against the flow without penalty. That is a modelling simplification, stated rather than hidden."
  );
  p(
    `**Sparse speed limits.** Only ${n0(W.speedTaggedSegments)} of the ${n0(W.segments)} segments carry ` +
      "an OSM `maxspeed` tag. The rest take Sri Lankan defaults by road class: 100 km/h on " +
      "expressways, 70 on trunk roads, 60 on primary roads, 50 on secondary and tertiary roads, 40 on " +
      "residential and unclassified roads and 20 in lanes. Speed limits are on by default, and the " +
      "limit of the road a car is on is its top speed: on entering a slower road it brakes down to " +
      "the new limit rather than jumping to it."
  );
  p(
    "**Uncollidable clutter.** Buildings and land-use areas come from the same extract and are drawn, " +
      "but they are not part of the collision set; the only obstacles are the kerbs. The environment " +
      "is therefore less cluttered than it looks, and no result here says anything about obstacle " +
      "avoidance beyond the road edge."
  );

  h2("Coordinate system and units");
  p(
    "Version 3 works in metres. Latitude and longitude are projected with a local Web Mercator " +
      "projection: x is linear in longitude, y is linear in the Mercator ordinate, and both are scaled " +
      `so that one pixel is 1/${ppm} of a ground metre at the centre of the extract (${ppm} px per ` +
      "metre). Using Mercator rather than a plain equirectangular grid lets the base-map tiles of a " +
      "web map line up with the roads through one scale per axis and an offset. The Mercator scale factor " +
      "changes with latitude, but across this extract the change from the centre to the clipping rim " +
      `is ${(scaleDrift * 100).toFixed(3)}%, far below anything that matters for driving.`
  );
  p(
    "Every vehicle parameter is specified in physical units — km/h, m/s², degrees per second, metres " +
      "— and converted to per-frame quantities at 60 simulated frames per second. Every distance in " +
      "the v3 results is therefore in metres and every speed in km/h. This replaces the pixel units of " +
      "v2.1, whose speeds and distances had no physical meaning; the v2.1 history in [[sec:v21]] keeps " +
      "its original pixel units."
  );

  h2("Splits: what counts as held out", "splits");
  p(
    "Supervised learning splits rows; a control problem has no rows to split, so the split must be " +
      "over *initial conditions*. Three disjoint sets of start poses are used:"
  );
  li([
    "**Training condition (n = 1).** The application's default start: a mid-road node on the most " +
      `important two-way road near the centre of the map, here on ${W.trainingStart.name}. Every ` +
      "neuroevolution and hybrid run on the Milestone 1 task starts every generation here, exactly " +
      "as the interactive application does by default. " +
      "The imitation and Q-learning trainers spawn their cars at random points along the default " +
      "route from this start instead, as their own defaults prescribe.",
    `**Validation poses (n = ${nVal}).** Used to tune the rule-based baselines, to select ablation ` +
      "variants and to score training runs. Never used for the held-out comparison.",
    `**Test poses (n = ${nTest}).** Used once, for the held-out comparison in [[sec:results]]. ` +
      "Never used for tuning or model selection.",
  ]);
  p(
    "Poses are sampled deterministically. Candidates are nodes of degree at least two on two-way " +
      "through roads — no one-way street, service road or lane, and at least 80 m from any one-way " +
      "road, because a pose on one half of a dual carriageway has an ambiguous direction — that are " +
      "reachable from the training start. Of the " +
      `${n0(W.poses.candidates)} candidates, shuffled with seed ${W.poses.seed} (the master seed ` +
      `${M3.config.masterSeed} exclusive-ORed with 0x5eed), the first that lie at least 250 m from the ` +
      "training start and 150 m from every pose already chosen, and have at least 2 km of road ahead " +
      "of them, are taken. Each pose is scored with its " +
      "own route field, so progress from a held-out start is progress relative to *that* start."
  );
  p(
    `The route-following experiment has its own split: ${nRoutes} test routes of ` +
      `${V6.config.routes.minKm}–${V6.config.routes.maxKm} km by road (seed ${V6.config.routes.seed}) and ` +
      `${V6.config.training.validation.n} validation routes of ${V6.config.training.validation.minKm}–` +
      `${V6.config.training.validation.maxKm} km (seed ${V6.config.training.validation.seed}), each ` +
      "between a random through-road start and a reachable destination, drawn with the same code the " +
      "application uses to pick a new route every generation."
  );

  h2("Feature construction");
  p(
    "The observation vector is built identically for every controller. Each of the " +
      `${cfg.sensors.rays} beams returns either no hit, or the intersection nearest the vehicle ` +
      "expressed as a normalised offset t in [0, 1] along the beam; the feature is 1 − t, so 0 means " +
      "clear to the sensor's full range and a value approaching 1 means an obstacle against the " +
      "bumper, and a missing return is encoded as 0. Two optional inputs extend the Milestone 1 " +
      `vector. The speed input is the signed speed divided by the car's maximum speed setting (${cfg.vehicle.maxSpeedKmh} km/h), clipped to ` +
      "[−1, 1]. The route input is three numbers: the sine and cosine of the angle from the car's " +
      `heading to a point ${cfg.sensors.lookaheadM} m ahead on the best route, and the sharpest turn ` +
      "on that route within the next 40 m or 3 s of driving, whichever is longer, divided by π. Only " +
      "the route-following experiment uses them. No scaling, whitening or temporal history is " +
      "applied: every policy is purely reactive and memoryless, a modelling choice whose consequences " +
      "are examined in [[sec:discussion]]."
  );

  /* ================================================================
   * V. SYSTEM
   * ================================================================ */
  h1("System Architecture", "system");

  h2("Overview");
  p(
    "[[fig:arch]] shows the pipeline. Data engineering turns the OpenStreetMap extract into a road " +
      "graph and collision borders on separate levels; the driving task builds route fields over " +
      "that graph and decides when a run ends; the car senses the borders and is driven by a network, " +
      "a hand-written controller or the autopilot; the learning modes train networks on that loop; " +
      "and the application draws it. The headless harness reuses the world, task, sensing and " +
      "learning code unchanged, so what is measured is what runs in the browser. Keeping the " +
      "measurement separate from every training signal is deliberate and is justified in " +
      "[[sec:protocol]]."
  );

  h2("Perception: simulated range sensing");
  p(
    `The sensor is an array of ${cfg.sensors.rays} rays fanned across a ${cfg.sensors.spreadDeg}° ` +
      `field of view centred on the vehicle's heading, each ${cfg.sensors.rangeM} m long ` +
      `(${cfg.sensors.rangeM * ppm} px), with beam 0 the leftmost. One spatial-grid query returns the ` +
      "border segments near the car; each ray is intersected with those of the car's own level and " +
      "keeps the nearest hit. The test is the standard parametric line-segment formulation: for ray " +
      "*AB* and segment *CD*,"
  );
  B.push({
    t: "eq",
    num: 1,
    tex:
      "t = \\frac{(x_D-x_C)(y_A-y_C)-(y_D-y_C)(x_A-x_C)}{(y_D-y_C)(x_B-x_A)-(x_D-x_C)(y_B-y_A)}",
    html:
      "<i>t</i> = [(x<sub>D</sub>−x<sub>C</sub>)(y<sub>A</sub>−y<sub>C</sub>) − (y<sub>D</sub>−y<sub>C</sub>)(x<sub>A</sub>−x<sub>C</sub>)] / [(y<sub>D</sub>−y<sub>C</sub>)(x<sub>B</sub>−x<sub>A</sub>) − (x<sub>D</sub>−x<sub>C</sub>)(y<sub>B</sub>−y<sub>A</sub>)]",
  });
  p(
    "with the analogous expression for the second parameter u, and a hit recorded only when both lie " +
      "in [0, 1]. A denominator smaller than 0.001 in absolute value is rejected as parallel. The " +
      "returned t is exactly the normalised distance used as a network input, so no separate " +
      "distance computation is required."
  );
  p(
    "[[fig:lidar]] shows the sensor at a crossroads. Two properties of the representation are " +
      "visible. First, the beams end on the kerb and nowhere else — buildings are drawn but are not in " +
      "the collision set, so the agent is blind to them. Second, where a side road opens, a beam " +
      "returns no hit at all and is encoded as 0, the same value as a kerb at exactly the full range. " +
      "The agent consequently cannot distinguish \"open road\" from \"nothing within " +
      `${cfg.sensors.rangeM} m\", and it is at junctions that this ambiguity bites.`
  );
  B.push(
    shot(
      "lidar",
      "lidar_closeup.png",
      `The range sensor of the lead car at a crossroads, captured from the running application. Five beams fan over ${cfg.sensors.spreadDeg}° and reach ${cfg.sensors.rangeM} m; a dot marks where a beam meets a kerb, and the faint continuation is the unused rest of the beam. The beams into the side roads find nothing and read 0. The heads-up display gives the speed against the road's limit, the distance driven, the road's route number and type, and how much of the route is done.`
    )
  );

  h2("Vehicle kinematics");
  p(
    "The vehicle is a kinematic *unicycle* with speed-coupled steering: there is no wheelbase and no " +
      "steering-angle state. Each frame the pedals change the scalar speed, the speed is limited, the " +
      "heading turns if the car is moving, and the car moves along the new heading:"
  );
  B.push({
    t: "eq",
    num: 2,
    tex:
      "\\theta_{t+1} = \\theta_t + \\delta\\,\\mathrm{sgn}(v_{t+1})\\,\\big(u_{\\mathrm{right}}-u_{\\mathrm{left}}\\big)",
    html:
      "θ<sub>t+1</sub> = θ<sub>t</sub> + δ · sgn(<i>v</i><sub>t+1</sub>) · (u<sub>right</sub> − u<sub>left</sub>)",
  });
  B.push({
    t: "eq",
    num: 3,
    tex:
      "x_{t+1} = x_t + v_{t+1}\\cos\\theta_{t+1}, \\qquad y_{t+1} = y_t + v_{t+1}\\sin\\theta_{t+1}",
    html:
      "x<sub>t+1</sub> = x<sub>t</sub> + <i>v</i><sub>t+1</sub> cos θ<sub>t+1</sub>,&nbsp;&nbsp;&nbsp; y<sub>t+1</sub> = y<sub>t</sub> + <i>v</i><sub>t+1</sub> sin θ<sub>t+1</sub>",
  });
  p(
    `The default parameters are an acceleration of ${cfg.vehicle.accelMps2} m/s², braking of ` +
      `${cfg.vehicle.brakeMps2} m/s², a rolling drag of ${cfg.vehicle.dragMps2} m/s² when no pedal is ` +
      `pressed, a top speed of ${cfg.vehicle.maxSpeedKmh} km/h, ${cfg.vehicle.maxReverseKmh} km/h in ` +
      `reverse, and a turn rate of ${cfg.vehicle.turnRateDegS}° per second, so δ = ` +
      `${n1(cfg.vehicle.turnRateDegS / 60)}° per frame; the car is ${cfg.vehicle.lengthM} m by ` +
      `${cfg.vehicle.widthM} m. With speed limits on, the top speed is the limit of the road the car ` +
      "is on, and a car that enters a slower road brakes down to it. Pressing reverse while moving " +
      "forward brakes; pressing it at a standstill reverses."
  );
  p(
    "The multiplication by sgn(v) is the most consequential modelling decision in the simulator: a " +
      "stationary vehicle cannot rotate, so any policy must learn that turning requires moving. " +
      "Because the turn rate is fixed, the turning radius grows with speed, R = v/ω: about " +
      `${n1(turnRadiusTop)} m at ${cfg.vehicle.maxSpeedKmh} km/h and proportionally less when slower. ` +
      "The plant can therefore take the corners of this network if the controller slows for them, " +
      "which is exactly what the speed input and the autopilot's speed control are for."
  );

  h2("Collision model");
  p(
    "The vehicle is a rotated rectangle rebuilt each frame from its centre, heading and dimensions. " +
      "A collision is declared when any edge of that rectangle intersects a border segment on the " +
      "car's level. Collision is terminal: there is no damage accumulation and no recovery, so an " +
      "episode ends at first contact. It is tested inside the vehicle's own step, immediately after " +
      "the move and before any of the episode rules in [[sec:method]], so a car that hits a kerb on " +
      "the frame it would also have stalled is recorded as a collision."
  );

  h2("Policy networks");
  p(
    "The network class is a general multilayer perceptron with a linear output layer and a choice " +
      "of hidden activation: step, logistic (sigmoid), tanh, ReLU or leaky ReLU. The Milestone 1 " +
      `default is a ${sizes.join("–")} network of step units, ${n0(nParams)} trainable parameters. Each ` +
      "hidden unit computes"
  );
  B.push({
    t: "eq",
    num: 4,
    tex:
      "a^{(l)}_j = \\mathbb{1}\\Big[\\textstyle\\sum_i w^{(l)}_{ij} a^{(l-1)}_i + b^{(l)}_j > 0\\Big]",
    html:
      "a<sup>(l)</sup><sub>j</sub> = 1[ Σ<sub>i</sub> w<sup>(l)</sup><sub>ij</sub> a<sup>(l−1)</sup><sub>i</sub> + b<sup>(l)</sup><sub>j</sub> &gt; 0 ]",
  });
  p(
    "which is the Milestone 1 unit — a logistic function thresholded at 0.5 — written without the " +
      "logistic, since σ(z) > 0.5 exactly when z > 0. The network is therefore a stack of linear " +
      "threshold units: hidden layers can only realise threshold functions of threshold functions, and " +
      "the effective hypothesis class grows far more slowly with depth than the parameter count " +
      "suggests. Step units have no gradient, which is why they are trained only by the genetic " +
      "algorithm; the gradient trainers replace them with the logistic function in a network of the " +
      "same shape."
  );
  p(
    "Two output heads are used. The actuator head has one output per actuator — forward, left, right, " +
      "reverse — and an actuator fires when its output is positive, which is the Milestone 1 " +
      "threshold again; simultaneous left and right cancel to straight, and forward overrides " +
      `reverse. The Q-value head used by deep Q-learning has one output for each of ${D.driveActions} ` +
      "discrete actuator combinations — forward, forward with left or right, coasting, coasting with " +
      "left or right, and brake-or-reverse — and the car takes the combination with the largest value."
  );
  p(
    "Version 3 added training by gradient. Backpropagation runs over preallocated buffers and " +
      "accumulates gradients until an optimiser step; the optimiser is Adam [[ref:adam]] with bias " +
      "correction (β₁ = 0.9, β₂ = 0.999, ε = 10⁻⁸) and clipping of the global gradient norm. Weights " +
      "are initialised by scaled uniform (Xavier) initialisation [[ref:glorot]], with He-scaled " +
      "Gaussian weights for ReLU layers, and biases start at zero. The losses are binary " +
      "cross-entropy on the actuator logits with per-actuator class weights (imitation) and a Huber " +
      "loss on the chosen action's value (Q-learning). The test suite checks every gradient against " +
      "central finite differences in double precision. Finally, a network can be reshaped while " +
      "keeping what it learned: added neurons and inputs start with zero outgoing weights, so the car " +
      "drives exactly as before until training uses them, which is what the live network editor in " +
      "the application relies on."
  );

  h2("Route fields and routes with legs");
  p(
    "Progress along the road network is measured with shortest-path fields. Dijkstra's algorithm " +
      "[[ref:dijkstra]] with a binary heap runs over the road graph with Euclidean edge weights, " +
      "either outwards from the start (distances *from* it, the Milestone 1 progress field) or " +
      "inwards to a target (distances *to* it, used for guidance and the destination task). One-way " +
      "streets are honoured only when that option is on. The value at an arbitrary position is found " +
      "by projecting it onto the nearest road segment and adding the distance along the segment to " +
      "the nearer-by-road of its two end nodes. The projection is sticky: once a car is on a segment, " +
      `a segment that is neither it nor joined to it must be more than 6 m closer to take over, and a ` +
      "segment on another level that does not join the car's road is never taken, so a car on a road " +
      "under a bridge is not projected onto the bridge. A car's progress may also not grow in one frame " +
      "by more than one and a half times the distance it drove plus half a metre, which stops a " +
      "projection slip from counting as progress."
  );
  p(
    "A route runs from the start through up to eight stops to the destination, one *leg* per stop " +
      "and one for the destination, each with its own field to its target. A car's episode tracker " +
      `knows its leg: within ${cfg.world.goalRadiusM} m of a stop by road the car moves on to the next leg, and ` +
      "on the destination task progress is the length of the finished legs plus the distance gained " +
      "on the current one. On the Milestone 1 task — drive as far as possible — progress is the " +
      "distance from the start, which is a *radial potential*: it increases in every direction away " +
      "from the start, so two branches leading to entirely different places are indistinguishable. " +
      "The consequences are analysed in [[sec:discussion]]."
  );

  h2("Evaluation harness");
  p(
    "All experiments run headlessly in Node.js. `tests/headless.js` loads the application's sources " +
      "— the same files, in the same order, as the page, minus the user-interface modules other than " +
      "the colour theme (and, in the harness, the shipped networks) — into one " +
      "`vm` context, supplies stand-ins for the few browser objects they touch, and replaces " +
      "`Math.random` with a seeded mulberry32 generator. `experiments/v3/harness.js` builds the " +
      "Kadawatha world from the bundle exactly as the application does, samples the poses and routes, " +
      "and drives any controller through the same per-frame function the trainers use, so learned " +
      "and hand-written policies share timing, sensing and termination. `experiments/v3/run.js` runs " +
      "the protocol: every training run is a separate process with its own seed, so a result does not " +
      "depend on how many runs execute in parallel or in which order. In the browser the gradient " +
      "trainers spend only a few milliseconds per frame on learning; headless they run without a time " +
      "budget, so a run's outcome depends on its seed alone."
  );
  p(
    "The application has no time limit on a run. The harness caps runs so that every experiment " +
      `ends: ${trainCap} s of simulated time while training, ${evalCap} s on a held-out pose and ` +
      `${routeCap} s on a route. These caps shape some results and are discussed where they do.`
  );

  h2("Verifying the harness and the code");
  p(
    "A measurement instrument that is itself unverified cannot support the claims made in " +
      "[[sec:results]]. Two kinds of check are in place. The first is a determinism check inside the " +
      `protocol: for each of the three reproduction operators, the training run with seed ` +
      `${V2.determinism[0].seed} was executed twice, and the two runs produced ` +
      `${detOk ? "identical" : "different"} per-generation histories and ` +
      `${detOk ? "identical" : "different"} champion networks. The second is the dependency-free test ` +
      "suite (`node tests/selfcheck.js`), which covers the geometry, the OpenStreetMap import and map " +
      "squares, the map projection, incremental road-surface updates, place search, gradient checks " +
      "for the network, route fields and routes with stops, the vehicle rules, the autopilot, and that " +
      "neuroevolution, DAgger and Double DQN measurably improve and every learning mode runs. Every " +
      "functional check passes on the code the report describes; a few checks are timing limits, " +
      "which depend on the load on the machine."
  );
  p(
    "These checks do not verify that the physics is realistic, which it is not; they verify that the " +
      "instrument returns the same reading twice, that the learning code computes what it claims to, " +
      "and that the parts of the pipeline a result depends on behave as specified."
  );

  h2("The interactive application");
  p(
    "The harness is one of two front-ends onto the same simulation core; the other is the browser " +
      "application that constitutes the delivered system. It is a single page with no build step and " +
      `no libraries: \`index.html\` loads ${D.scriptCount} plain scripts in dependency order, and because ` +
      "the bundled maps are scripts too it runs when opened straight from the file system. The page " +
      "has three parts."
  );
  li([
    "**The map canvas** draws the roads, buildings, land use and street names in the style of a web " +
      "map, over a base map of raster tiles, with the cars, their beams, the route and a crash map of " +
      "where runs ended. A heads-up display shows the followed car's speed against the road's limit, " +
      "the progress it has made along the road network with the best so far, the road's route number and type, and the generation; playback " +
      "controls pause, single-step and run the simulation at up to sixteen times real time or as fast " +
      "as possible, and a minimap shows the whole network.",
    "**The Drive tab** chooses who drives — the four learning modes, the two rule-based baselines, " +
      "the autopilot, manual driving or a showcase of a saved network — and shows live numbers, short " +
      "insights about what is going wrong, and charts of the learning curve and of how runs ended " +
      "([[fig:runends]]).",
    "**The Map and Brain tabs.** The Map tab holds directions, place search and the task and layer " +
      "settings. The Brain tab draws the live network of the followed car and edits it: beams, " +
      "inputs, hidden layers and activation can be changed while the learned weights are kept, and a " +
      "network can be saved, exported, imported or replaced by the pretrained champion.",
  ]);
  B.push(
    shot(
      "screenshot",
      "sim_overview.png",
      "The delivered application during a neuroevolution run on the Kadawatha map, captured unedited. The sidebar floats over the map; its Drive tab takes the run in numbered steps: who drives, the live numbers and the learning curve (insights appear below when the run gives cause for one). The canvas shows the lead car with its five beams, the surviving cars of the generation as translucent sprites, and red marks where earlier runs ended in a collision; the heads-up display above it gives the speed against the road's limit with a bar that rises and falls with it, the distance driven, the road's route number and type, the generation, and how much of the route the car has driven.",
      true
    )
  );
  B.push(
    shot(
      "runends",
      "run_endings.png",
      "The learning curve of the Drive tab in its \"How runs ended\" view after 43 generations of the default neuroevolution run on Kadawatha, captured unedited. Each line is the share of a generation's cars whose run ended in a stall, a timeout, with no progress (the lost rule) or in a collision; the legend gives the latest generation. Collisions end most runs from the first generation to the last (77% over the first five generations, 70% over the last ten), stalls stay near a fifth, and no run times out, because the application sets no time limit by default. Endings the chart leaves out, such as reversing or oscillating, make up the rest. The held-out evaluation shows the same pattern ([[fig:termination]])."
    )
  );
  p(
    "Version 3 also turned the map into a world map. The view zooms from street level out to the " +
      "whole world; views wider than 25 km show only the base map, the cars as dots, the route and " +
      "its pins. The base map is CARTO's once a free key is entered and the Humanitarian style hosted " +
      "by OpenStreetMap France until then; OpenStreetMap's own tiles (when the page is served from a " +
      "web address) or no base map can be chosen instead. " +
      "Beyond the first area, roads load in squares of 0.025° (about 2.8 km) where the view rests, " +
      "around the followed car and along a route, join the running world without a restart, and are " +
      "kept in the browser's IndexedDB so a place loads instantly the next time ([[fig:worldmap]])."
  );
  p(
    "Directions ([[fig:directions]]) take a start, up to eight stops and a destination, each entered " +
      "by search as you type, by \"Your start\" or by choosing a point on the map. Search uses Photon, " +
      "biased to the middle of the map and kept to Sri Lanka unless worldwide search is switched on, " +
      "with Nominatim answering a submitted search when Photon does not. \"Get directions\" loads the " +
      "roads along the route, shows the length of each leg, and switches the task to reaching the " +
      "destination by that route every generation, with the route and speed inputs and the " +
      "route-following champion. A route may span at most 80 km."
  );
  B.push(
    shot(
      "directions",
      "directions.png",
      "Directions in the Map tab: a route from A through two stops to B, found on the loaded roads and drawn over the base map, with the length of each leg listed in the panel. Getting directions switches the cars to reaching the destination through the stops."
    )
  );
  B.push(
    shot(
      "worldmap",
      "world_zoom.png",
      "The same session zoomed out over the base map, with the task and layer settings of the Map tab. The bundled Kadawatha roads sit in the middle; roads beyond the first area load in map squares as the view moves."
    )
  );
  p(
    "Persistence uses the browser's storage: the settings, the network of each mode and the route " +
      "of each place survive a reload. Every learning mode starts from a network shipped in " +
      "`simulation/pretrained.js`, trained headlessly on Kadawatha by `tools/pretrain.js` with this " +
      "same code, so the cars drive sensibly the first time the page opens; with directions, " +
      `neuroevolution, the hybrid and the showcase start from the route-following champion (` +
      `${routeSizes.join("-")}, ${V6.champion.network.hidden}) instead. None of the shipped networks is ` +
      "used in the experiments, which train everything from scratch."
  );
  B.push(
    shot(
      "neuro",
      "neural_panel.png",
      "The Brain tab. The live network of the lead car shows the five beam inputs with their angles and readings, the two hidden layers and the four actuator outputs with their activation; positive weights are blue and negative weights red, and the chosen actions are ringed. Below it, the network editor changes beams, inputs, layers and activation while keeping the learned weights, and the saved-brain controls save, export, import or load the pretrained champion."
    )
  );
  p(
    "This front-end matters to the argument of the report in one specific way. The v2.1 front-end " +
      "was a competent piece of software that displayed no symptom whatsoever of the defect described " +
      "in [[sec:v21]]: every element on screen was consistent with a system that was learning. The v3 " +
      "panel shows more — the mean fitness of the last generation and the share of runs ending in a " +
      "collision — but it still shows nothing about the *dispersion* of fitness within a generation, " +
      "which is the quantity that exposed the defect. That quantity is recorded by the harness " +
      "instead ([[fig:diversity]]). The quality of a demonstration interface is not evidence about " +
      "the correctness of the learning process behind it."
  );

  h2("Computational complexity");
  p(
    "The cost of the pipeline determined the experimental budget. Let n be the number of border " +
      "segments, m the number of graph nodes, e the number of graph edges, b the beam count, P the " +
      "population, G the generations and T the frames of an episode."
  );
  li([
    "**World construction** is dominated by the boolean polygon union, quadratic in the number of " +
      "envelope edges that meet in a cell. Splitting the world into 500 m cells keeps each union " +
      "small and lets a map update rebuild only the cells it touches.",
    `**Dijkstra** with a binary heap is O((m + e) log m); at m = ${n0(W.nodes)} it takes milliseconds, ` +
      "and the destination task runs one per leg.",
    "**Per-frame sensing** is O(b · n_local): a uniform grid of 256 px cells returns only the border " +
      "segments near the car, a few dozen at most.",
    `**Per-frame inference** is linear in the parameter count — about ${n0(nParams)} operations (multiply-accumulates and bias additions) for ` +
      "the default network, negligible beside sensing.",
    "**A training run** is therefore O(P · G · T · (b · n_local + |θ|)). The gradient trainers add " +
      "minibatch backpropagation, whose cost is the batch size times the parameter count per update.",
  ]);
  p(
    `The whole v3 protocol used ${n1(cpuHours)} CPU-hours (${n0(M3.totalCpuSeconds)} CPU-seconds), ` +
      `run ${M3.config.jobs} jobs at a time on a ${M3.host.cpus}-core laptop. The longest ` +
      `experiments were the extensions (${n0(wallOf("V3") / 60)} minutes of wall time) and the ` +
      `ablations (${n0(wallOf("V5") / 60)} minutes); the held-out evaluation of every champion took ` +
      `${n1(wallOf("V4"))} seconds. These runtimes are indicative only: the laptop was shared with ` +
      "other work while they ran."
  );

  /* ================================================================
   * VI. METHOD
   * ================================================================ */
  h1("Learning Methods", "method");

  const evo = cfg.evo;
  const il = V3.config.dagger.il;
  const rl = V3.config.dqn.rl;
  const rt = V6.config.training;

  h2("Genome, initialisation and fitness");
  p(
    "For the genetic algorithm the genome is the flat vector of every weight and bias. A fresh " +
      "network is drawn with the initialisation described in [[sec:system]], so for the default " +
      "network each weight starts uniform on ±√(6/(n_in + n_out)) of its layer. This replaces the " +
      "v2.1 initialisation of U(−0.1, 0.1), which started every pre-activation close to zero and left " +
      "the first generation nearly degenerate."
  );
  p(
    "Fitness is the peak progress along the road network in metres, measured from the start of the " +
      "run: the largest route-field value the car reached before the run ended, so a car that reaches " +
      "a far point and then turns back is scored on the far point. Two optional terms exist. A speed " +
      `reward multiplies the progress by 1 + w times the car's average share of its allowed speed (w = ` +
      `${evo.speedReward} by default, i.e. off), and on the destination task an arrival adds a bonus of ` +
      `${evo.goalBonus} m plus up to 100 m for arriving early. Collision carries no penalty term; it acts ` +
      "by ending the run."
  );

  h2("When a run ends", "termination");
  p(
    "The episode rules decide which behaviours survive long enough to be selected, so they act as an " +
      "implicit shaping term and are stated in full. With the default settings a run ends on the " +
      "first of the following:"
  );
  li([
    "**collision** with a kerb of the car's own level (physical; tested first, in the vehicle step);",
    "**goal**: on the destination task, coming within " +
      `${cfg.world.goalRadiusM} m of the destination by road;`,
    "**timeout**: only when a time limit is set; the application has none by default, and the " +
      "harness caps runs as described in [[sec:system]];",
    `**reverse**: reversing faster than about 6.5 km/h for more than ${cfg.episode.maxReverseSeconds} s;`,
    "**oscillation**: four or more changes between driving forwards and backwards within 3 s;",
    `**stall** (the car has stopped): crawling below 8% of the car's maximum speed setting (${n1(0.08 * cfg.vehicle.maxSpeedKmh)} km/h) for more than 0.5 s after ` +
      `a half-second grace, or driving less than ${cfg.episode.minProgressM} m in a ` +
      `${cfg.episode.stallSeconds} s window, the windows running back to back after the first second;`,
    "**lost**: driving, but gaining no new progress — half a metre beyond the best so far — for 20 s, " +
      "as when circling or heading away from the goal.",
  ]);
  p(
    "Three of these differ from v2.1 in ways that matter. The stall rule now measures distance " +
      "*driven*, not progress, so a road that curves back towards the start does not count as " +
      "stalling; in v2.1 the stagnation rule read the fitness itself, which is how a constant " +
      "fitness turned into one-second episodes ([[sec:v21]]). The only rule that still reads progress " +
      "is \"lost\", over twenty seconds rather than half of one. The oscillation window is 3 s instead " +
      "of 20 frames, because with realistic pedals one change of direction takes about half a second. " +
      "And collision is now tested before the other rules rather than after them. The rules still " +
      "forbid reversing out of a dead end and three-point turns; an optional recovery mode relaxes " +
      "them, but it is off by default and in every experiment."
  );

  h2("Neuroevolution: three reproduction operators", "operators");
  p(
    `Each generation, the ${evo.population} genomes of the population each drive one car from the same ` +
      "start, all at once, until every car's run has ended; the population is then ranked by fitness " +
      "and the next one is bred. Three reproduction operators are compared."
  );
  li([
    `**Roulette (Milestone 1).** The ${evo.eliteCount} best genomes pass unchanged (elitism). Every ` +
      "other child has a parent drawn with probability proportional to its fitness, shifted so the " +
      `worst genome has a weight just above zero; with probability ${evo.crossoverRate} a second ` +
      "parent is drawn and the two are combined by uniform crossover, each weight and bias taken from " +
      "either parent with equal probability; the child is then mutated.",
    `**Tournament.** As roulette, but each parent is the fittest of ${evo.tournamentSize} genomes ` +
      "drawn uniformly at random.",
    "**Clone-and-mutate (v2.1).** The operator v2.1 shipped: the best genome is copied to every " +
      "child, one copy is kept unchanged and the rest are mutated, every fifth at a raised rate of " +
      "0.5. There is no crossover and no selection beyond the single best.",
  ]);
  p(
    `All three use the same Gaussian mutation: each parameter, with probability ${evo.mutationRate}, ` +
      `moves by a draw from N(0, σ²) with σ = ${evo.mutationSigma} at the start. Mutation is ` +
      `${evo.adaptive ? "adaptive" : "fixed"}: after five generations without a new best, σ is ` +
      "multiplied by 1.3 (up to 1.5), and it returns to its starting value when the best improves. " +
      "Because v2.1's clone operator is re-implemented with the v3 kernel, the comparison isolates " +
      "selection and recombination from the mutation distribution. The run's champion is the stored " +
      "best genome, which is replaced only when a generation's best beats it by more than 1%; this " +
      "keeps the champion from changing on noise, but it means the stored champion can score slightly " +
      "below the best single generation."
  );

  h2("Imitation learning with DAgger", "dagger");
  p(
    `The imitation trainer follows DAgger [[ref:dagger]]. ${il.agents} cars drive at once from random ` +
      "points along the route; at every decision the teacher's four actuator flags are recorded with " +
      "the inputs, and the car executes the teacher's command with probability β and the student " +
      `network's otherwise. β starts at ${il.betaStart} and is multiplied by ${il.betaDecay} after each ` +
      `of ${il.iterations} iterations, so the data shift towards the states the student itself reaches. ` +
      `Each iteration collects ${n0(il.samplesPerIter)} samples and then trains for ${il.epochs} epochs ` +
      `on everything collected so far (up to ${n0(il.maxDataset)} samples), in minibatches of ` +
      `${il.batchSize}, with Adam at a learning rate of ${il.learningRate}. The loss is binary ` +
      "cross-entropy on the four actuator logits, with each actuator's positive class weighted by " +
      "the square root of its negative-to-positive ratio, clipped to [0.2, 5], so that rarely pressed " +
      "actuators are not ignored. Every tenth sample is held out; the " +
      "validation accuracy reported is the share of held-out samples on which all four flags are " +
      "predicted correctly."
  );
  p(
    "The teacher in every experiment is the rule-based heuristic of [[sec:baselines]], which sees " +
      "exactly the five beams the student sees and can therefore, in principle, be copied exactly. " +
      "It ran with the settings that were the application's defaults when the experiments were " +
      `made — block ${V3.config.dagger.teacherParams.fsmBlock}, brake ` +
      `${V3.config.dagger.teacherParams.fsmBrake}, asymmetry ${V3.config.dagger.teacherParams.fsmAsymmetry}, ` +
      "the settings derived from v2.1 — not the settings tuned in V1. The application also offers the " +
      "map-aware autopilot and a human at the keyboard as teachers; neither is used here."
  );

  h2("Double DQN", "dqn");
  p(
    "The Q-learning trainer implements Double DQN [[ref:dqn,ddqn]]. A network with " +
      `${rl.hidden.replace(",", " and ")} ${rl.activation === "relu" ? "ReLU" : rl.activation} hidden units ` +
      `maps the inputs to a value for each of the ${D.driveActions} actuator combinations. ${rl.agents} ` +
      `cars act in parallel with ε-greedy exploration, holding each choice for ${rl.actionRepeat} ` +
      `frames; ε falls linearly from ${rl.epsStart} to ${rl.epsEnd} over ${n0(rl.epsDecaySteps)} ` +
      `decisions. Their transitions feed a shared replay buffer of ${n0(rl.replaySize)}; after ` +
      `${n0(rl.warmup)} transitions are stored, the online network takes one Adam step (learning rate ` +
      `${rl.learningRate}, batch ${rl.batchSize}) per ${rl.trainEvery} transitions collected since the start, so about ` +
      `${n0(rl.warmup / rl.trainEvery)} steps run at once when warm-up ends (headless, with no time budget), and the ` +
      `target network is synchronised every ${n0(rl.targetSync)} updates. The target for a ` +
      "transition is r + γ Q_target(s′, argmax_a Q_online(s′, a)) with " +
      `γ = ${rl.gamma}. The reward per decision is the progress gained in units of ${rl.rewardScaleM} m, ` +
      "minus 0.01; a run that ends adds −2 for a collision, −1 for a stall, reversal, oscillation or " +
      "lost run, and +5 for arriving. A timeout is treated as truncation, so its last transition " +
      "still bootstraps."
  );

  h2("Hybrid: imitation, then evolution", "hybrid");
  p(
    "The hybrid trainer runs DAgger with the settings above and then hands the student to the " +
      "genetic algorithm: the first generation is the student plus mutated copies of it, and evolution " +
      "continues with the default operator. The student keeps its logistic hidden units, so the " +
      "evolved network is a smooth one, not a step network. The intent is to start evolution from a " +
      "policy that already drives, instead of from random weights."
  );

  h2("GA-G: evolving for generalisation", "gagmethod");
  p(
    "The technical checkpoint found the evolved champions overfitting their single training start: " +
      `the Milestone 1 operator's champions reach ${m0(s2("roulette").bestEver.mean)} from that start ` +
      `but average ${m0(s2("roulette").valMean.mean)} on the validation poses. GA-G is the Milestone 1 ` +
      "algorithm with three changes aimed at that gap, each of which the ablation switches off in turn. " +
      "The first is a form of domain randomisation [[ref:tobin]], with the start pose as the varied domain."
  );
  li([
    "**Random starts (DR).** Every generation starts from a new pose drawn from a training pool that " +
      `keeps only the nodes more than ${V7.pool.excludeM} m from every validation and test pose ` +
      `(${n0(V7.pool.after)} of ${n0(V7.pool.before)} nodes). The application's own pool of random starts ` +
      "contains most of the held-out poses, so using it unchanged would have leaked them into training. " +
      `Of the ${n0(V7.audit.startsUsed)} starts actually used, the closest lay ${n0(V7.audit.nearestTestM)} m ` +
      "from a test pose.",
    "**Three starts per genome (K3).** A genome's fitness is its mean progress over three starts of the " +
      "generation, which takes some of the luck of an easy or a hard start out of selection.",
    `**Validation selection (VS).** Every ${vsEvery} generations, and at the last, the ${vsTop} genomes ` +
      "with the highest training fitness drive the validation poses, and the best of them becomes the " +
      "champion. The Milestone 1 rule, the best fitness so far, would compare scores earned from " +
      "different starts; for the same reason the mutation step is kept fixed instead of adapting.",
  ]);
  p(
    `Everything else is the Milestone 1 configuration: ${n0(V2.config.population)} cars, ` +
      `${V2.config.generations} generations, roulette selection, uniform crossover, Gaussian mutation and ` +
      `${V2.config.evo.eliteCount} elites, the ${trainCap} s training cap and the same ${V7.config.seeds.length} seeds. Three ` +
      "starts per genome triple the driving in each generation, so the ablation includes an arm that " +
      `spends the same compute on ${a90.generations} generations with one start each. GA-G was designed on ` +
      "training and validation evidence only, and its two comparisons on the test poses were fixed " +
      "before it first drove them ([[sec:protocol]])."
  );

  h2("Route following", "routemethod");
  p(
    "The route-following champion is evolved on the destination task with a new start and " +
      `destination every generation. Its inputs are the ${cfg.sensors.rays} beams, the speed and the ` +
      `three route numbers of [[sec:data]], ${routeSizes[0]} in all, feeding a ${routeSizes.join("-")} ` +
      `network of ${V6.champion.network.hidden} units. Because a new route each generation makes the ` +
      "best-ever fitness partly luck, mutation is fixed rather than adaptive, gentler (rate 0.05, " +
      "σ = 0.2) and five elites are kept. Training follows a curriculum: the longest route grows " +
      "from 0.8 km to 3 km over the first 35 generations, and each run is limited to 60 s plus 150 s " +
      `per kilometre. From generation ${rt.validateFrom}, every five generations the two best genomes ` +
      `drive the ${rt.validation.n} validation routes, and the one with the most arrivals, then the ` +
      "longest share of route driven, is kept."
  );

  h2("The training loop in full");
  p(
    "Stated compactly, with the termination rules made explicit, a neuroevolution run is:"
  );
  B.push({
    t: "code",
    wide: true,
    text: `population <- P networks, Xavier-initialised
for g = 1 .. G:
    cars <- one car per network, all at the start pose
    for frame = 0, 1, 2, ... while any car is driving:
        for each driving car c:
            x <- [1 - t for each beam] (+ speed, route)
            u <- network_c(x) > 0       # forward, left, right, reverse
            move c; if c touches a kerb on its level: end (collision)
            sense; update progress (route field)
            check goal, timeout, reverse, oscillation, stall, lost
    fitness <- peak progress (m) of each car (+ arrival bonus)
    record best, mean, causes, #distinct(fitness)
    if best > 1.01 * champion: champion <- best; reset sigma
    elif 5 generations without: sigma <- min(1.5, 1.3 sigma)
    population <- reproduce(population, fitness)   # operator under test
return champion`,
  });
  p(
    "Two details in this loop are easy to overlook. First, the network's decision on frame t is made " +
      "from the beams sensed at the end of frame t − 1, so every controller in the study acts with one " +
      "frame of delay; the delay is identical for all of them. Second, all cars of a generation share " +
      "the world but not the road: they cannot collide with each other, so the population is a set of " +
      "independent episodes run side by side."
  );

  h2("Hyperparameters", "hyper");
  p(
    "[[tab:hyper]] lists the configuration. Every value is the application's default, read from " +
      "`core/config.js`, except the time caps, which only the harness imposes, and the settings of the " +
      "route-following experiment, the Q-learning budget and the imitation teacher's settings (the v2.1 " +
      "values, which were the defaults when the protocol ran), which are noted."
  );

  B.push({
    t: "table",
    id: "hyper",
    prose: true,
    caption: "Experimental configuration",
    head: ["Parameter", "Value"],
    rows: [
      { group: "Neuroevolution" },
      ["Population / generations (V2)", `${V2.config.population} / ${V2.config.generations}`],
      ["Selection / elites / tournament size", `${evo.selection} / ${evo.eliteCount} / ${evo.tournamentSize}`],
      ["Crossover rate (uniform)", n2(evo.crossoverRate)],
      ["Mutation rate / starting σ", `${evo.mutationRate} / ${evo.mutationSigma}, adaptive`],
      ["Champion replaced when better by", "1%"],
      { group: "Network (Milestone 1 default)" },
      ["Layer widths", sizes.join(" – ")],
      ["Trainable parameters", n0(nParams)],
      ["Hidden activation / output", `${cfg.net.activation} / linear, actuator fires when > 0`],
      ["Initialisation", "Xavier uniform (He for ReLU), zero biases"],
      { group: "Imitation (DAgger)" },
      ["Teacher / parallel cars", `FSM, v2.1 settings / ${il.agents}`],
      ["Iterations / samples per iteration", `${il.iterations} / ${n0(il.samplesPerIter)}`],
      ["β start / decay", `${il.betaStart} / ${il.betaDecay}`],
      ["Epochs / batch / learning rate", `${il.epochs} / ${il.batchSize} / ${il.learningRate}`],
      { group: "Double DQN" },
      ["Hidden layers / actions", `${rl.hidden.replace(",", "-")} ${rl.activation} / ${D.driveActions}`],
      ["Parallel cars / action repeat", `${rl.agents} / ${rl.actionRepeat} frames`],
      ["γ / learning rate / batch", `${rl.gamma} / ${rl.learningRate} / ${rl.batchSize}`],
      ["Replay / warm-up / target sync", `${n0(rl.replaySize)} / ${n0(rl.warmup)} / ${n0(rl.targetSync)} updates`],
      ["ε schedule", `${rl.epsStart} → ${rl.epsEnd} over ${n0(rl.epsDecaySteps)} decisions`],
      ["Training frames (V3)", `${n0(V3.config.dqn.frames)} per seed`],
      { group: "Vehicle and sensing" },
      ["Beams / field of view / range", `${cfg.sensors.rays} / ${cfg.sensors.spreadDeg}° / ${cfg.sensors.rangeM} m`],
      ["Car / road width", `${cfg.vehicle.lengthM} × ${cfg.vehicle.widthM} m / ${cfg.world.roadWidthM} m`],
      ["Top speed / reverse", `${cfg.vehicle.maxSpeedKmh} / ${cfg.vehicle.maxReverseKmh} km/h (speed limits on)`],
      ["Acceleration / braking / drag", `${cfg.vehicle.accelMps2} / ${cfg.vehicle.brakeMps2} / ${cfg.vehicle.dragMps2} m/s²`],
      ["Turn rate", `${cfg.vehicle.turnRateDegS}° per second`],
      { group: "Episodes and evaluation" },
      ["Simulation rate / decision interval", `60 frames per second / ${cfg.episode.controlInterval} frame`],
      ["Time cap: training / held-out / routes", `${trainCap} / ${evalCap} / ${routeCap} s`],
      ["Validation / test poses; test routes", `${nVal} / ${nTest}; ${nRoutes}`],
      ["Seeds: GA, DAgger, hybrid / DQN / ablations", `${M3.config.ga.seeds.length} / ${M3.config.dqn.seeds.length} / ${M3.config.ablation.seeds.length}`],
      ["Bootstrap resamples / master seed", `${n0(M3.config.bootstrapIterations)} / ${M3.config.masterSeed}`],
    ],
    note:
      "Values from `Config.defaults()` and from `experiments/results_v3/run_manifest.json`. The route-following settings are given in [[sec:method]].",
  });

  /* ================================================================
   * VII. BASELINES
   * ================================================================ */
  h1("Baselines", "baselines");

  // The text below states that the app's defaults are now the V1-tuned values.
  const tunedNow = Object.entries({ ...V1.tuned.fsm.params, ...V1.tuned.pid.params }).every(([k, v]) => cfg.baseline[k] === v);
  if (!tunedNow) throw new Error("content.js: core/config.js baseline defaults no longer match the V1-tuned values");

  p(
    "Four reference controllers are implemented. All four write the same four actuators as the " +
      "networks, and the three non-privileged ones read the same five beams, so a performance " +
      "difference among them is attributable to the policy rather than to a sensing or actuation " +
      "advantage — with the single, deliberate exception of the autopilot."
  );

  h2("B0 — Random network");
  p(
    "An untrained network of the default shape, drawn from the application's own initialiser. This " +
      "is the floor: any method that does not beat it has learned nothing. Because it is stochastic " +
      `it is drawn with ${V1.config.randomSeeds.length} seeds and each is evaluated at every pose.`
  );

  h2("B1 — Reactive finite-state heuristic");
  p(
    "The rule-based controller promised in the Milestone 1 definition. It compares the centre beam " +
      "with a block threshold and the summed left and right beams with each other: if the centre " +
      "reading exceeds the block threshold, or the two sides differ by more than an asymmetry " +
      "threshold, it steers towards the freer side; it keeps the throttle on unless the centre " +
      "reading exceeds a brake threshold, in which case it coasts. Three parameters, grid-searched on " +
      "the validation poses."
  );

  h2("B2 — Proportional steering controller", "pcontroller");
  p(
    "The geometric \"PID-style\" controller from the Milestone 1 definition, reduced to its " +
      "proportional term because the actuator is binary and an integral term has nothing continuous " +
      "to act on. An imbalance is formed by weighting each beam by its lateral position, from −1 for " +
      "the leftmost to +1 for the rightmost, so that it is positive when obstacles are nearer on the " +
      "right:"
  );
  B.push({
    t: "eq",
    num: 5,
    tex: "u = \\frac{k_p}{n}\\sum_{i=0}^{n-1} \\frac{i - (n-1)/2}{(n-1)/2}\\; s_i",
    html: "u = (k<sub>p</sub> / n) · Σ<sub>i</sub> [(i − (n−1)/2) / ((n−1)/2)] · s<sub>i</sub>",
  });
  p(
    "and discretised through a dead-band: steer left, away from the nearer obstacle, if u exceeds " +
      "the dead-band, right if it falls below its negative, straight otherwise; the throttle follows " +
      "the same brake rule as the heuristic. The quantisation is a genuine handicap — a " +
      "continuous-steering plant would suit this controller better — and is acknowledged as such."
  );
  p(
    "One correction belongs here. The v2.1 implementation computed the error with the opposite sign, " +
      "err = −Σ w_i s_i, and steered left when it was positive: it turned *towards* the side with the " +
      "nearer obstacle. The v2.1 report explained that controller's 100% collision rate and its " +
      "absence of steering reversals by its dead-band suppressing almost every steering command. That " +
      "explanation was wrong. A controller that steers into the nearer kerb crashes whatever its " +
      "dead-band; the inverted sign was the cause. The v3 controller has the sign corrected " +
      "(`simulation/baselines.js`), and its settings were tuned again from scratch."
  );

  h2("B3 — Autopilot (privileged reference)");
  p(
    "A pure-pursuit driver in the sense of Coulter [[ref:coulter]], given privileged access to the " +
      "route. It steers towards a point on the best route a look-ahead distance ahead, from 4.5 m at " +
      "a standstill to 13 m at full speed, with a small dead-band on the steering angle. It scans the " +
      "route about three seconds (at least 45 m) ahead for its sharpest bend and sets a target speed " +
      "for it, slows near a kerb ahead, pushes away from a kerb on either side unless the route bends " +
      "that way, and turns round on full lock at a crawl when the route leads back the way it came. " +
      `It chooses among the same ${D.driveActions} actuator combinations as the Q-network. On the ` +
      "drive-as-far-as-possible task it follows the application's default route from its start, to " +
      `the farthest point within ${cfg.world.maxRouteKm} km by road.`
  );
  p(
    "This controller is **not a competitor**. It observes the route, which the learned agents never " +
      "see unless given the route input. It is included to answer a question the " +
      "learned-versus-heuristic comparison cannot: how much of the failure rate is attributable to the " +
      "policy, and how much to the vehicle and the road geometry that constrain every policy equally."
  );

  h2("Baseline tuning (V1)", "tuning");
  const g1 = V1.config.grids;
  p(
    `Each hand-written controller was grid-searched on the ${nVal} validation poses with the ` +
      `${evalCap} s cap: ${n0(V1.fsmGrid.length)} settings of the heuristic (block ` +
      `${g1.fsm.fsmBlock.join(", ")}; brake ${g1.fsm.fsmBrake.join(", ")}; asymmetry ` +
      `${g1.fsm.fsmAsymmetry.join(", ")}) and ${n0(V1.pidGrid.length)} of the proportional controller ` +
      `(gain ${g1.pid.pidKp.join(", ")}; dead-band ${g1.pid.pidDeadband.join(", ")}; brake ` +
      `${g1.pid.pidBrake.join(", ")}), selecting the highest mean progress and the first setting on ties. ` +
      "[[tab:tuning]] gives the result next to the settings the application shipped with when V1 ran, " +
      "which came from the v2.1 grid search."
  );

  const t1 = (arm, settings) => {
    const s = s1(arm);
    return [LABEL[arm], settings, n0(s.progress.mean), `${n0(s.progressCI.lo)}–${n0(s.progressCI.hi)}`, pct(s.collisionRate)];
  };
  const ps = (o) => Object.values(o).join(" / ");
  B.push({
    t: "table",
    id: "tuning",
    caption: "Baselines on the validation poses (V1)",
    head: ["Controller", "Settings", "Progress (m)", "95% CI", "Collisions"],
    rows: [
      t1(A.fsm0, ps({ b: V1.config.appDefaults.fsmBlock, r: V1.config.appDefaults.fsmBrake, a: V1.config.appDefaults.fsmAsymmetry })),
      t1(A.fsm, ps(V1.tuned.fsm.params)),
      t1(A.pid0, ps({ k: V1.config.appDefaults.pidKp, d: V1.config.appDefaults.pidDeadband, b: V1.config.appDefaults.pidBrake })),
      t1(A.pid, ps(V1.tuned.pid.params)),
      t1(A.rnd, `${V1.config.randomSeeds.length} seeds`),
      t1(A.ap, "—"),
    ],
    note: `Mean over ${nVal} validation poses (the random network: mean over seeds at each pose first). FSM settings are block / brake / asymmetry; PID settings are gain / dead-band / brake. Full grids in \`experiments/results_v3/v1_baselines.json\`.`,
    wide: true,
  });

  p(
    `Tuning mattered. The tuned heuristic reaches ${m0(V1.tuned.fsm.valMean)} against ` +
      `${m0(s1(A.fsm0).progress.mean)} for the v2.1 settings, and the tuned proportional controller ` +
      `${m0(V1.tuned.pid.valMean)} against ${m0(s1(A.pid0).progress.mean)}; the v2.1 settings of the ` +
      `proportional controller are ${isAppPid(pidWorst) ? "the worst" : "among the worst"} of all ` +
      `${n0(V1.pidGrid.length)} it was tried with, which is what a grid search over a controller that ` +
      "steered the wrong way would be expected to produce. Two features of the grids qualify the " +
      `selection ([[tab:sensitivity]]). The heuristic's best score is shared by ${fsmTies} settings that ` +
      "differ only in the brake threshold, so on these poses the brake threshold never mattered at " +
      "that block and asymmetry. And both winners sit on the edge of their grid on one axis — the " +
      `heuristic's asymmetry of ${V1.tuned.fsm.params.fsmAsymmetry} and the proportional controller's ` +
      `gain of ${V1.tuned.pid.params.pidKp} are the largest tried — so a wider grid might do better still.`
  );
  p(
    "Once the protocol had run, I changed the application's baseline defaults to the tuned values. The arms the " +
      "result files call \"app defaults\" are therefore the v2.1-derived settings, and this report " +
      "calls them that. The random network barely moves, and the autopilot drives for the whole " +
      `${evalCap} s from every validation pose without a collision.`
  );

  B.push({
    t: "table",
    id: "sensitivity",
    prose: true,
    caption: "Baseline tuning sensitivity on the validation poses",
    head: ["Controller", "Rank", "Settings", "Progress (m)", "Collisions"],
    rows: (() => {
      const rows = [];
      for (const [name, g] of [["Reactive FSM", fsmRank], ["P-controller", pidRank]]) {
        rows.push({ group: name });
        const picks = [[0, "best"], [1, "2nd"], [2, "3rd"], [Math.floor(g.length / 2), "median"], [g.length - 1, "worst"]];
        for (const [i, label] of picks) {
          rows.push([
            "",
            label,
            Object.entries(g[i].params).map(([k, v]) => `${k.replace(/^fsm|^pid/, "").toLowerCase()} ${v}`).join(", "),
            n0(g[i].valMean),
            `${g[i].collisions} / ${nVal}`,
          ]);
        }
      }
      return rows;
    })(),
    note: "Settings ranked by mean progress over the validation poses; ties keep grid order. Only the best row of each group is used in any reported comparison.",
    wide: true,
  });

  /* ================================================================
   * VIII. PROTOCOL
   * ================================================================ */
  h1("Experimental Protocol", "protocol");

  h2("Metrics");
  p(
    "The primary outcome is **route progress**: the peak value of the route field rooted at the " +
      "episode's start pose, in metres, measured the same way *regardless of how the controller was " +
      "trained*. Keeping the measurement independent of every training signal is what makes an " +
      "evolved network, an imitation learner, a Q-network and a hand-written rule comparable at all."
  );
  li([
    "**Route progress (m)** — primary outcome; distance along the road network from the start.",
    "**Termination cause** — collision, stall, reverse, oscillation, lost, goal or the time cap; " +
      "the **collision rate** is the share of runs ending in a collision.",
    "**Mean distance between failures (MDBF)** — total distance driven divided by the number of " +
      "collisions.",
    "**Mean speed (km/h)** and **run length (s)**.",
    "**Arrivals and route share** (route following only) — whether the run ended at the " +
      "destination, and the progress along the route as a share of its length, capped at 1.",
    "**Distinct fitness values per generation** (training only) — the number of different fitness " +
      "values, to 0.01 m, among the population; the health metric that would have exposed the v2.1 " +
      "defect.",
  ]);
  p(
    "The v2.1 study also reported RMS jerk, steering reversals and lateral deviation from the " +
      "centre line. The v3 harness does not record them, so they are not reported for v3; this is " +
      "noted in the delivery audit."
  );

  h2("Statistical methodology");
  p(
    "The distributions involved are bounded below, heavy-tailed and frequently bimodal — an agent " +
      "either threads a junction or dies at it — so Gaussian assumptions are avoided throughout. The " +
      "unit of analysis for the held-out comparison is the **pose mean**: for each arm and each test " +
      "pose, progress is averaged over the arm's training seeds, yielding one value per pose. This " +
      "pairs the arms on identical initial conditions and prevents an arm with more seeds from " +
      "acquiring spurious precision. Route following uses the per-route share in the same way."
  );
  li([
    "Central tendency and dispersion are reported as mean, standard deviation, median and quartiles.",
    `Confidence intervals on the mean are percentile bootstrap intervals [[ref:efron]] with ` +
      `${n0(M3.config.bootstrapIterations)} resamples, drawn from a seeded generator so the intervals ` +
      "are themselves reproducible.",
    "Location differences are tested with the two-sided Mann–Whitney U test [[ref:mannwhitney]] " +
      "using the tie-corrected normal approximation.",
    "Effect sizes are reported as Cliff's delta [[ref:cliff]], with the conventional thresholds " +
      "0.147, 0.33 and 0.474 for small, medium and large.",
    `p-values are Holm-adjusted over every pair of arms: all ${nPairs4} pairs of the held-out ` +
      `comparison and all ${V6.comparisons.length} pairs of the route comparison. The operator ` +
      "comparison in V2 is made over the seeds of each arm and is reported unadjusted.",
    "The improved method has its own family of two comparisons, fixed before GA-G drove the test " +
      "poses: GA-G against the Milestone 1 GA and against the tuned heuristic. Both are paired, so they " +
      "use the two-sided Wilcoxon signed-rank test [[ref:wilcoxon]] on the per-pose differences, with " +
      "Holm's correction [[ref:holm]] within the family. The same family is tested again on Colombo.",
  ]);

  h2("Compute budget and determinism");
  p(
    `The protocol ran on ${M3.host.cpuModel} (${M3.host.cpus} cores, ${M3.host.memoryGB} GB RAM, ` +
      `${M3.host.platform}) under Node.js ${M3.node}, CPU only, ${M3.config.jobs} jobs at a time, using ` +
      `${n1(cpuHours)} CPU-hours in total. No GPU is used anywhere in this project. Every stochastic ` +
      "component — weight initialisation, mutation, selection, exploration, spawn points, pose and " +
      "route sampling and bootstrap resampling — draws from a seeded mulberry32 generator, so a given " +
      "seed reproduces a run exactly."
  );

  h2("Experiment matrix", "matrix");
  li([
    `**V0 — World statistics.** The figures in [[tab:data]] and the ${nVal} + ${nTest} poses.`,
    "**V1 — Baselines.** The heuristic and proportional-controller grids, the random network and " +
      "the autopilot on the validation poses.",
    `**V2 — GA operators.** Roulette, tournament and clone-and-mutate, population ` +
      `${V2.config.population}, ${V2.config.generations} generations, ${V2.config.seeds.length} seeds ` +
      `each, trained at the training start with a ${trainCap} s cap and scored on the validation ` +
      "poses; plus the determinism check.",
    `**V3 — Extensions.** DAgger (${V3.config.dagger.seeds.length} seeds), the hybrid ` +
      `(${V3.config.hybrid.seeds.length} seeds, ${V3.config.hybrid.generations} generations of ` +
      `evolution after imitation) and Double DQN (${V3.config.dqn.seeds.length} seeds, ` +
      `${n0(V3.config.dqn.frames)} frames each), scored on the validation poses.`,
    `**V4 — Held-out comparison.** Every champion of V2, V3 and V7 and every V1 baseline on the ` +
      `${nTest} test poses, ${evalCap} s cap; each controller drives them exactly once.`,
    `**V5 — Ablations.** ${V5.rows.length} variants over hidden layers, activation, mutation σ and ` +
      `beam count, roulette operator, ${V5.config.generations} generations, ` +
      `${V5.config.seeds.length} seeds each, scored on the validation poses only.`,
    `**V6 — Route following.** The route champion (${V6.config.training.seeds.length} training ` +
      `seeds, ${V6.config.training.generations} generations), its snapshot after ` +
      `${V6.config.training.snapshotGeneration} generations, the shipped route champion and the ` +
      `autopilot on ${nRoutes} held-out routes, ${routeCap} s cap.`,
    `**V7 — Training for generalisation.** GA-G and four ablation arms, ${V7.config.seeds.length} seeds ` +
      "each, trained from random starts and scored on the validation poses; plus a determinism check " +
      "and an audit of how close the training starts came to the held-out poses.",
    "**V8 — Exploratory analysis.** The preprocessing funnel with its counters, the shape of the two " +
      "networks, start difficulty against held-out progress, and the beam and action data.",
    `**V9 — Transfer.** The Kadawatha champions and baselines, untouched, on ${V9.config.testPoses.length} ` +
      `poses in Colombo Fort, ${V9.config.maxSeconds} s cap.`,
    `**V10 — Failure analysis.** Where the held-out crashes of V4 lie: their distance to the nearest ` +
      `junction against the share of the road within ${V10.radiiM.join(" and ")} m of one, and the road class.`,
  ]);
  p(
    "Two budgets were trimmed to fit the available compute, and both are recorded in the run " +
      `manifest. Double DQN trained for ${n0(V3.config.dqn.frames)} frames per seed, half the budget ` +
      "the shipped Q-network was trained with by `tools/pretrain.js`; and the route champion was " +
      `trained with ${V6.config.training.seeds.length} seeds instead of the four that tool uses, the ` +
      "better of the two on the validation routes being kept, as the tool does with its four."
  );

  /* ================================================================
   * IX. RESULTS
   * ================================================================ */
  h1("Results", "results");

  const dqnStall4 = share4(A.dqn, "stall");
  const sOf = (op) => s2(op).valMean;
  p("The main findings, each developed below, are these.");
  li(
    [
      `**The tuned heuristic beats every learned controller of the original protocol on held-out ` +
        `poses**: ${m0(mu4(A.fsm))} against at most ${m0(mu4(bestLearned))}. For the Milestone 1 genetic ` +
        `algorithm against the heuristic, p = ${fp(rouFsm.p)} unadjusted and ${fp(rouFsm.pHolm)} after ` +
        `Holm adjustment, Cliff's delta ${sg(rouFsm.d)} (${rouFsm.mag}).`,
      `**Training for generalisation closes the gap.** GA-G reaches ${m0(mu4(A.gag))} on the test ` +
        `poses, ${sg(gGa.meanDiff.mean, 0)} m on the Milestone 1 GA (Holm-adjusted Wilcoxon ` +
        `p = ${fp(gGa.wilcoxon.pHolm)}) and level with the heuristic (p = ${fp(gFsm.wilcoxon.pHolm)}); ` +
        `in Colombo, which no controller saw before, it drives ${m0(s9(A.gag).progress.mean)}.`,
      `**The three GA operators, DAgger and the hybrid are statistically tied**, between ` +
        `${m0(tiedLo)} and ${m0(tiedHi)}; no pair among them differs (smallest unadjusted ` +
        `p = ${fp(tiedMinP)}, every Holm-adjusted p = ${fp(tiedMaxHolmMin)}).`,
      `**Double DQN is far behind**, at ${m0(mu4(A.dqn))}, and ${pct(dqnStall4)} of its held-out runs ` +
        "end with the car stopped.",
      `**Route following works but is not solved**: the autopilot arrives on ${n0(s6(R6.ap).arrivals)} ` +
        `of ${nRoutes} held-out routes, the evolved route champion on ${n0(s6(R6.champ).arrivals)}, and ` +
        `evolution stopped after ${V6.config.training.snapshotGeneration} generations in ${gaArr6}.`,
      "**In the ablations, more beams and a smaller mutation step help**, while the differences " +
        "between network architectures stay within the seed-to-seed noise.",
      `**Crashes concentrate at junctions.** ${pct(jr(A.rou).share)} of the Milestone 1 GA's held-out ` +
        `crashes lie within ${R10} m of a junction, where ${pct(V10.baseRate.withinM[R10])} of the road is ` +
        `(relative risk ${n1(jr(A.rou).relativeRisk)}); for GA-G the risk falls to ${n1(jr(A.gag).relativeRisk)}.`,
    ],
    true
  );

  h2("V4: held-out comparison", "heldout");
  p(
    `[[fig:heldout]] and [[tab:final]] give the comparison on the ${nTest} test poses. The tuned ` +
      `heuristic leads at ${m0(mu4(A.fsm))} (bootstrap 95% CI ${n0(s4(A.fsm).progressCI.lo)}–` +
      `${n0(s4(A.fsm).progressCI.hi)} m), followed by the heuristic with its v2.1 settings at ` +
      `${m0(mu4(A.fsm0))} and the tuned proportional controller at ${m0(mu4(A.pid))}. The five learned ` +
      `controllers that drive at all lie in a narrow band from ${m0(tiedLo)} to ${m0(tiedHi)}, Double ` +
      `DQN reaches ${m0(mu4(A.dqn))}, and the random network ${m0(mu4(A.rnd))}. The autopilot drives ` +
      `${m0(mu4(A.ap))} and never collides; every one of its runs is still going when the ${evalCap} s ` +
      "cap ends it, so its figure measures how far it can drive in three minutes, not how far it " +
      `could go. GA-G and its four ablation arms also appear in the figure and the table; they are the ` +
      "subject of [[sec:gag]], and the paragraphs below are about the controllers of the original protocol."
  );

  B.push(
    fig(
      "heldout",
      "fig_v3_heldout.svg",
      `Route progress on the ${nTest} held-out test poses, ranked: the mean of per-pose means, with percentile bootstrap 95% confidence intervals. Learned controllers are blue, hand-designed ones orange. The autopilot is drawn as a line because it observes the route and is a reference rather than a competitor; its runs all end at the ${evalCap} s cap.`
    )
  );

  B.push({
    t: "table",
    id: "final",
    caption: "Held-out evaluation (V4), ranked by route progress",
    head: ["Controller", "Progress (m)", "95% CI", "Median", "Collisions", "MDBF (m)", "km/h"],
    rows: rank4.map((a) => [
      LABEL[a],
      n0(mu4(a)),
      `${n0(s4(a).progressCI.lo)}–${n0(s4(a).progressCI.hi)}`,
      n0(s4(a).progress.median),
      pct(s4(a).collisionRate),
      mdbf(a) === null ? "none" : n0(mdbf(a)),
      n0(s4(a).meanSpeedKmh),
    ]),
    note: `${nTest} test poses, ${evalCap} s cap. Learned arms and the random network are first averaged over their seeds at each pose (${M3.config.ga.seeds.length} seeds; Double DQN ${M3.config.dqn.seeds.length}). MDBF is the total distance driven divided by the number of collisions. "v2.1 settings" are the baseline settings derived from v2.1, which the result files call "app defaults".`,
    wide: true,
  });

  p(
    `Every one of the five tied learned controllers loses to the tuned heuristic: Holm-adjusted ` +
      `p < ${(Math.ceil(vsFsmHolmMax * 100) / 100).toFixed(2)}, Cliff's delta from ${sg(vsFsmDLo)} to ${sg(vsFsmDHi)}. They are ` +
      "indistinguishable from each other, and also from the tuned proportional controller once the " +
      `${nPairs4} comparisons are corrected for (for the Milestone 1 operator, unadjusted ` +
      `p = ${fp(c4(A.rou, A.pid).p)}, Holm-adjusted ${fp(c4(A.rou, A.pid).pHolm)}). Among the hand-written ` +
      "controllers the picture is less sharp than validation suggested. Tuning lifted the heuristic " +
      `from ${m0(s1(A.fsm0).progress.mean)} to ${m0(V1.tuned.fsm.valMean)} on the validation poses, but ` +
      `on the test poses the two settings are ${m0(mu4(A.fsm))} and ${m0(mu4(A.fsm0))}, ` +
      `p = ${fp(c4(A.fsm, A.fsm0).p)}: most of the validation gain did not transfer. The tuned ` +
      `heuristic against the tuned proportional controller gives p = ${fp(c4(A.fsm, A.pid).p)} ` +
      `unadjusted but ${fp(c4(A.fsm, A.pid).pHolm)} after adjustment. [[tab:tests]] lists the comparisons ` +
      "the argument rests on."
  );

  const testRows = [
    ...TIED.map((a) => [a, A.fsm]),
    [A.dqn, A.fsm],
    [A.rou, A.tou],
    [A.rou, A.clo],
    [A.rou, A.dag],
    [A.rou, A.hyb],
    [A.dag, A.hyb],
    [A.rou, A.pid],
    [A.rou, A.dqn],
    [A.dqn, A.rnd],
    [A.fsm, A.fsm0],
    [A.fsm, A.pid],
    [A.fsm, A.ap],
  ];
  B.push({
    t: "table",
    id: "tests",
    caption: "Selected pairwise comparisons on the held-out poses",
    head: ["A vs B", "Mean A", "Mean B", "p", "Holm p", "Cliff's δ", "Magnitude"],
    rows: testRows.map(([a, b]) => {
      const c = c4(a, b);
      return [`${LABEL[a]} vs ${LABEL[b]}`, n0(c.meanA), n0(c.meanB), fp(c.p), fp(c.pHolm), sg(c.d), c.mag];
    }),
    note: `Two-sided Mann–Whitney U on the ${nTest} per-pose means, tie-corrected normal approximation; Holm adjustment over all ${nPairs4} pairs of arms. A negative delta favours B. All pairs are in \`experiments/results_v3/v4_heldout.json\`.`,
    wide: true,
  });

  p(
    "[[fig:termination]] shows how the held-out runs end. Collisions dominate every controller that " +
      `drives: from ${pct(Math.min(...[...TIED, A.fsm, A.fsm0, A.pid, A.pid0].map((a) => share4(a, "collision"))))} ` +
      `to ${pct(Math.max(...[...TIED, A.fsm, A.fsm0, A.pid, A.pid0].map((a) => share4(a, "collision"))))} of runs. ` +
      `The clone-and-mutate operator is the exception among the learned ones, with ` +
      `${pct(share4(A.clo, "stall"))} of its runs ending in a stall. Double DQN and the random network ` +
      `mostly do not move: ${pct(dqnStall4)} and ${pct(share4(A.rnd, "stall", "reverse", "oscillation"))} ` +
      "of their runs end in a stall, reversal or oscillation. Among the controllers of the original " +
      `protocol the tuned heuristic also has the longest distance between failures, ${m0(mdbf(A.fsm))}, against ${m0(Math.min(...TIED.map(mdbf)))}–` +
      `${m0(Math.max(...TIED.map(mdbf)))} for the tied learned controllers.`
  );
  B.push(
    fig(
      "termination",
      "fig_v3_termination.svg",
      `How the held-out runs end, per controller. Red is a collision; amber a stall, reversal or oscillation; salmon a lost run (no new progress for 20 s); green a car still driving at the ${evalCap} s cap, which is the only outcome that is not a failure on this task. The rules are defined in [[sec:method]].`
    )
  );
  p(
    "Two of the means need reading with care. The random network's " +
      `${m0(mu4(A.rnd))} comes almost entirely from one of its ${rndSeeds.length} seeds: seed ${rndTop.seed} ` +
      `averages ${m0(rndTop.mean)} over the test poses while the other seeds average at most ${n2(rndRest)} m. And ` +
      "the learned arms' means hide a seed-to-seed spread that is wider than the differences between " +
      "them: the per-seed means in Appendix E range, for the tournament operator alone, from " +
      `${m0(Math.min(...s4(A.tou).perSeedMeans.map((s) => s.mean)))} to ` +
      `${m0(Math.max(...s4(A.tou).perSeedMeans.map((s) => s.mean)))}. Which seed one happens to train ` +
      "matters more than which operator one chooses."
  );
  p(
    "The autopilot shows what the plant allows. It drives the same car with the same actuators on " +
      `the same roads and does not collide once in ${n0(s4(A.ap).runs)} held-out runs, nor in ` +
      `${n0(s1(A.ap).runs)} validation runs. The roads of this map can therefore be driven safely ` +
      "with this vehicle model; what is missing in the learned controllers is the policy, and in " +
      "particular the knowledge of where the road goes, which the autopilot has and they do not."
  );

  h2("V2: the three GA operators", "gaops");
  p(
    `[[fig:learning]] shows the ${V2.config.generations} generations of each operator at the training ` +
      `start and [[tab:training]] summarises them. The best genome of every run that did not stall ` +
      `early reached a ceiling of ${m0(ceilLo)}–${m0(ceilHi)}. That ceiling is the ${trainCap} s training ` +
      "cap, not the road: it is about as far as a car can drive from this start in two minutes under " +
      "the speed limits. Once a run reaches it, best-ever fitness stops separating anything, and the " +
      "operators have to be compared on the validation poses instead."
  );
  B.push(
    fig(
      "learning",
      "fig_v3_learning.svg",
      `Training at the single training start (V2): (a) the best fitness of each generation and (b) the population mean, as the mean over ${V2.config.seeds.length} seeds with a band from the minimum to the maximum. The plateau near 1.65 km is the ${trainCap} s training cap. The lower edges of the bands in (a) are the runs that never reached it.`,
      true
    )
  );
  B.push({
    t: "table",
    id: "training",
    caption: "GA operators (V2): mean ± SD over seeds",
    head: ["Operator", "Best-ever (m)", "Validation (m)", "95% CI", "Distinct / gen", "Last-gen coll."],
    rows: OPS.map((op) => {
      const s = s2(op);
      return [
        OPNAME[op],
        `${n0(s.bestEver.mean)} ± ${n0(s.bestEver.sd)}`,
        `${n0(s.valMean.mean)} ± ${n0(s.valMean.sd)}`,
        `${n0(s.valMean.ci.lo)}–${n0(s.valMean.ci.hi)}`,
        `${n1(s.distinctFitness.firstGen)} → ${n1(s.distinctFitness.meanOverGens)}`,
        pct(s.lastGenCauses.collision || 0),
      ];
    }),
    note: `${V2.config.seeds.length} seeds per operator, population ${V2.config.population}, ${V2.config.generations} generations, ${trainCap} s cap. Validation is the champion's mean progress over the ${nVal} validation poses (${evalCap} s cap). Distinct / gen is the number of distinct fitness values (0.01 m) in generation 1 → the mean over all generations, out of ${V2.config.population}. Last-gen coll. is the share of the last generation's runs ending in a collision.`,
    wide: true,
  });
  p(
    `On the validation poses the operators score ${m0(sOf("roulette").mean)} (roulette), ` +
      `${m0(sOf("tournament").mean)} (tournament) and ${m0(sOf("clone").mean)} (clone-and-mutate). ` +
      `With ${V2.config.seeds.length} seeds per operator none of the differences is resolved: ` +
      `roulette against clone-and-mutate gives p = ${fp(c2("roulette", "clone", V2VAL).mannWhitney.p)} ` +
      `(delta ${sg(c2("roulette", "clone", V2VAL).cliffsDelta.delta)}), roulette against tournament ` +
      `p = ${fp(c2("roulette", "tournament", V2VAL).mannWhitney.p)}, and no comparison in V2, on ` +
      `validation progress or on training fitness, reaches p < ${fp(v2MinP)}. The held-out comparison ` +
      "above, on forty paired poses, agrees: the operators are tied."
  );
  p(
    `The runs that did not reach the ceiling are worth naming. ${stuck.map((r, i) => `${i ? "the" : "The"} ${r.selection} run with seed ${r.seed} stopped at ${m0(r.bestFitness)}`).join("; ")}` +
      `${rouAll ? `; all ${V2.runs.filter((r) => r.selection === "roulette").length} roulette runs reached the ceiling.` : "."} ${stuck.length} runs out of ${V2.runs.length} is too few ` +
      "to call it a property of an operator, but the stuck runs belong to the operators with stronger " +
      "selection pressure than roulette, which is the direction one would expect. Separately, the stored champion " +
      "is replaced only on a gain of more than 1%, so in " +
      `${below.length} of ${V2.runs.length} runs the champion scores below the best single generation of ` +
      `its own history, by at most ${n1(maxGap)} m — a deliberate trade, noted so that [[tab:training]] ` +
      "and [[fig:learning]] are not read as inconsistent."
  );
  p(
    "The selection signal is healthy in every run ([[fig:diversity]]). The first generation already " +
      `has ${n1(s2("roulette").distinctFitness.firstGen)} distinct fitness values out of ` +
      `${V2.config.population}, and roulette keeps ${n1(s2("roulette").distinctFitness.meanOverGens)} on ` +
      "average — the opposite of the v2.1 defect, where the count was one. The last generation shows " +
      "what selection is working with: the median run lasts " +
      `${n1(s2("roulette").lastGenMedianSeconds)} s and ${pct(s2("roulette").lastGenCauses.collision)} of ` +
      "runs end in a collision, so most of the population crashes within seconds while the elites " +
      "drive the whole two minutes."
  );
  B.push(
    fig(
      "diversity",
      "fig_v3_diversity.svg",
      `Distinct fitness values per generation (to 0.01 m) out of ${V2.config.population}, mean over seeds with a min–max band. This is the quantity that decides whether selection can act at all; in v2.1 it was 1 in every generation.`
    )
  );
  p(
    "The gap between the training start and the held-out poses is the clearest sign of overfitting " +
      `in the study. Every surviving champion drives ${m0(ceilLo)} or more from the training start, and ` +
      `${m0(sOf("roulette").mean)} on average from the validation poses. Training from one start every ` +
      "generation, as the Milestone 1 design and the application's default do, rewards a policy for " +
      "the exact sequence of turns that leaves that start, and gives it no reason to generalise."
  );

  h2("V3: imitation, the hybrid and Double DQN", "extensions");
  const hybLastMean = mean(V3.hybrid.map((r) => r.history[r.history.length - 1].mean));
  B.push(
    fig(
      "extensions",
      "fig_v3_extensions.svg",
      `Training of the extensions (V3). (a) DAgger's training and validation loss per epoch and (b) its validation accuracy, all four flags and per flag, mean over ${V3.config.dagger.seeds.length} seeds with a min–max band; dotted lines mark a new DAgger iteration. (c) Double DQN's progress per episode, moving average over 100 episodes, one line per seed. (d) The hybrid's evolution phase: best and mean fitness per generation at the training start.`,
      true
    )
  );
  B.push({
    t: "table",
    id: "ext",
    caption: "Extensions on the validation poses (V3)",
    head: ["Method", "Seeds", "Validation (m)", "95% CI", "Training indicator"],
    rows: [
      [
        "DAgger (FSM teacher)",
        n0(X.dagger.valMean.n),
        `${n0(X.dagger.valMean.mean)} ± ${n0(X.dagger.valMean.sd)}`,
        `${n0(X.dagger.valMean.ci.lo)}–${n0(X.dagger.valMean.ci.hi)}`,
        `all-flags accuracy ${pct(X.dagger.valAccuracy.mean, 1)}; per flag ${pct(lastAct, 1)}`,
      ],
      [
        "Hybrid (DAgger → GA)",
        n0(X.hybrid.valMean.n),
        `${n0(X.hybrid.valMean.mean)} ± ${n0(X.hybrid.valMean.sd)}`,
        `${n0(X.hybrid.valMean.ci.lo)}–${n0(X.hybrid.valMean.ci.hi)}`,
        `best-ever ${m0(X.hybrid.bestEver.mean)} at the training start`,
      ],
      [
        "Double DQN",
        n0(X.dqn.valMean.n),
        `${n0(X.dqn.valMean.mean)} ± ${n0(X.dqn.valMean.sd)}`,
        `${n0(X.dqn.valMean.ci.lo)}–${n0(X.dqn.valMean.ci.hi)}`,
        `${n1(X.dqn.first100Metres.mean)} → ${n0(X.dqn.last100Metres.mean)} m per episode (first → last 100)`,
      ],
    ],
    note: `Validation is the mean progress over the ${nVal} validation poses (${evalCap} s cap), mean ± SD over seeds. DQN trained for ${n0(V3.config.dqn.frames)} frames per seed, half the budget of \`tools/pretrain.js\`.`,
    wide: true,
  });
  p(
    `**DAgger** copies its teacher to an all-flags validation accuracy of ${pct(X.dagger.valAccuracy.mean, 1)} ` +
      `and a per-flag accuracy of ${pct(lastAct, 1)}, yet drives ${m0(X.dagger.valMean.mean)} on the ` +
      `validation poses, where the teacher it copies — the heuristic with its v2.1 settings — drives ` +
      `${m0(s1(A.fsm0).progress.mean)}. The accuracy should not be read as skill. When most samples carry ` +
      "the same combination of flags, predicting that combination everywhere already scores the " +
      "share of the majority label, and the run did not record that share. The training history " +
      `suggests it is high: in ${flatSeeds.length} of ${V3.dagger.length} seeds the all-flags accuracy ` +
      "stayed exactly constant over the first four epochs while the loss fell — for seed " +
      `${flatEx.seed}, ${pct(flatEx.lossHistory[0].acc, 1)} throughout while the validation loss fell ` +
      `from ${n2(flatEx.lossHistory[0].val)} to ${n2(flatEx.lossHistory[3].val)} — which is what a network ` +
      "predicting the majority combination produces. What matters is the rare states, the junctions " +
      "where the teacher turns, and those are exactly where a small error compounds into a crash."
  );
  p(
    `**The hybrid** starts evolution from the DAgger student and keeps a far better population: ` +
      `its last generation averages ${m0(hybLastMean)} at the training start, against ` +
      `${m0(s2("roulette").lastGenMean)} for roulette from random weights. Its champion still reaches ` +
      `the same training ceiling (${m0(X.hybrid.bestEver.mean)}), and on the validation poses it scores ` +
      `${m0(X.hybrid.valMean.mean)} ± ${m0(X.hybrid.valMean.sd)} — a mean lifted by one seed ` +
      `(${hybMaxSeed.seed}, ${m0(hybMaxSeed.v)}). On the test poses it is tied with everything else.`
  );
  p(
    `**Double DQN** learns something: progress per episode rises from ${n1(X.dqn.first100Metres.mean)} m ` +
      `over the first hundred episodes to ${m0(X.dqn.last100Metres.mean)} over the last hundred. But its ` +
      `greedy policy drives only ${m0(X.dqn.valMean.mean)} on the validation poses, and ` +
      `${n0(dqnVal.c.stall || 0)} of its ${n0(dqnVal.n)} validation runs end in a stall. One plausible ` +
      "reading is the reward: a run that stops costs −1 and one that crashes −2, so with a budget " +
      `this short, standing still is a cheaper habit than driving badly. The budget was ${n0(V3.config.dqn.frames)} ` +
      "frames per seed, half of what the shipped Q-network had, so this is a lower bound on what the " +
      "method reaches here rather than a verdict on it."
  );

  h2("V5: ablations", "ablations");
  const ablRows = ["default", "h0", "h6", "h24", "tanh", "s01", "s06", "b3", "b9"].map(row5);
  const ciAbove = (a, b) => row5(a).valMean.ci.lo > row5(b).valMean.ci.hi;
  p(
    `[[tab:ablation]] and [[fig:ablarch]] to [[fig:ablsense]] report ${V5.rows.length} variants, each ` +
      `trained with the roulette operator for ${V5.config.generations} generations with ` +
      `${V5.config.seeds.length} seeds and scored on the validation poses; the Milestone 1 default is ` +
      "run once and shared by every group. Three findings stand out."
  );
  p(
    `**More beams help.** Three beams reach ${m0(v5m("b3"))}, five ${m0(v5m("default"))} and nine ` +
      `${m0(v5m("b9"))}, a monotone ordering; ${ciAbove("b9", "default") ? "the nine-beam interval lies entirely above the default's" : "the intervals overlap"}. With ` +
      `three beams the network cannot even reach the training ceiling (best-ever ` +
      `${m0(row5("b3").trainBestFitness.mean)}), so the loss is in what the car can see, not in how ` +
      "far it learns to drive."
  );
  p(
    `**A smaller mutation step helps.** Starting σ of 0.1, 0.3 and 0.6 give ${m0(v5m("s01"))}, ` +
      `${m0(v5m("default"))} and ${m0(v5m("s06"))}, again monotone, though the intervals overlap. ` +
      "With Xavier-scaled weights a step of 0.3 is already comparable to a typical weight, so a " +
      "gentler step that changes behaviour less per generation transfers better."
  );
  p(
    `**Architecture does not matter at this sample size.** No hidden layer reaches ${m0(v5m("h0"))}, ` +
      `one layer of six ${m0(v5m("h6"))}, the default ${m0(v5m("default"))}, a wider ${m0(v5m("h24"))} ` +
      `and tanh units ${m0(v5m("tanh"))}. The ordering of the means is not trustworthy: the ` +
      "no-hidden-layer variant's three seeds run from " +
      `${m0(Math.min(...row5("h0").perSeed.map((s) => s.valMean)))} to ` +
      `${m0(Math.max(...row5("h0").perSeed.map((s) => s.valMean)))}, a spread larger than every gap ` +
      "between the variants. What can be said is that a network with no hidden layer at all, " +
      `${n0(row5("h0").parameters)} parameters against ${n0(row5("default").parameters)}, is not worse, which ` +
      "is consistent with the threshold-unit argument of [[sec:system]]: for five inputs and four " +
      "binary outputs, extra depth mostly adds search dimensions."
  );
  B.push({
    t: "table",
    id: "ablation",
    caption: "Ablation study (V5), validation poses only",
    head: ["Variant", "Params", "Best-ever (m)", "Validation (m)", "95% CI"],
    rows: ablRows.map((r) => [
      r.name,
      n0(r.parameters),
      `${n0(r.trainBestFitness.mean)} ± ${n0(r.trainBestFitness.sd)}`,
      `${n0(r.valMean.mean)} ± ${n0(r.valMean.sd)}`,
      `${n0(r.valMean.ci.lo)}–${n0(r.valMean.ci.hi)}`,
    ]),
    note: `${V5.config.seeds.length} seeds per variant, population ${V5.config.population}, ${V5.config.generations} generations, roulette operator, ${trainCap} s training cap. σ is the starting mutation strength; adaptive mutation stays on. Test poses were not used. Per-seed values are in Appendix E.`,
    wide: true,
  });
  B.push(fig("ablarch", "fig_v3_ablation_arch.svg", "Network ablation: hidden layers and activation. Bars are the mean over seeds, dots the individual seeds; the seed spread exceeds the differences between variants."));
  B.push(fig("ablmut", "fig_v3_ablation_mut.svg", "Mutation-strength ablation: starting σ of 0.1, 0.3 (default) and 0.6."));
  B.push(fig("ablsense", "fig_v3_ablation_sense.svg", "Sensor ablation: three, five (default) and nine beams over the same 90° field of view."));

  h2("V6: route following", "routes");
  p(
    `[[fig:routes]] and [[tab:routes]] give the results on the ${nRoutes} held-out routes. The ` +
      `autopilot arrives on all ${nRoutes}; its route share is shown as 1.00 because shares are ` +
      `rounded to 0.01 per route, the unrounded values lying between ${n3(Math.min(...apShares))} and ` +
      `${n3(Math.max(...apShares))}. The route champion — seed ${V6.champion.seed}, generation ` +
      `${V6.champion.gen}, chosen for its ${V6.champion.arrivals} arrivals on the ${rt.validation.n} ` +
      `validation routes — arrives on ${n0(s6(R6.champ).arrivals)} and drives ` +
      `${pct(s6(R6.champ).share.mean, 1)} of the route on average; ` +
      (champAllColl ? `the ${n0(s6(R6.champ).causes.collision)} routes it does not finish all end in a collision. ` : `${pct(s6(R6.champ).collisionRate)} of its runs end in a collision. `) +
      "Evolution stopped after " +
      `${V6.config.training.snapshotGeneration} generations arrives in ${gaArrived6} of ${gaRuns6.length} runs over ` +
      `${s6(R6.ga).seeds} seeds, ${gaArrSeeds6 === 1 ? "all from the same seed" : `from ${gaArrSeeds6} seeds`}, an average of ${n0(s6(R6.ga).arrivals)} ` +
      `route per seed, and drives ${pct(s6(R6.ga).share.mean, 1)} of the route.`
  );
  B.push(
    fig(
      "routes",
      "fig_v3_routes.svg",
      `Route following on ${nRoutes} held-out routes of ${V6.config.routes.minKm}–${V6.config.routes.maxKm} km (V6): (a) arrivals and (b) the mean share of the route driven, with a bootstrap 95% CI. The GA arm is the mean of its ${s6(R6.ga).seeds} training seeds.`
    )
  );
  B.push({
    t: "table",
    id: "routes",
    caption: "Route following on held-out routes (V6)",
    head: ["Controller", "Arrivals", "Route share", "95% CI", "Progress (m)", "Collisions", "km/h"],
    rows: [R6.ap, R6.champ, R6.ga, R6.shipped].map((a) => {
      const s = s6(a);
      return [
        a === R6.shipped ? "Shipped route champion" : a === R6.ga ? `GA after ${V6.config.training.snapshotGeneration} generations` : a,
        `${n0(s.arrivals)} / ${s.routes}`,
        n2(s.share.mean),
        `${n2(s.shareCI.lo)}–${n2(s.shareCI.hi)}`,
        n0(s.progress.mean),
        pct(s.collisionRate),
        n0(s.meanSpeedKmh),
      ];
    }),
    note: `${nRoutes} routes, ${routeCap} s cap. Arrivals are per seed for the GA arm (${gaArrived6} arrivals over ${gaRuns6.length} runs, ${s6(R6.ga).seeds} seeds). Route share is progress along the route over its length, capped at 1 and rounded to 0.01 per route.`,
    wide: true,
  });
  const chGa = c6(R6.champ, R6.ga);
  const apCh = c6(R6.champ, R6.ap);
  p(
    `The champion is clearly better than early evolution (Holm-adjusted p = ${fp(chGa.pHolm)}, ` +
      `Cliff's delta ${sg(chGa.d)}) and clearly short of the autopilot (Holm-adjusted ` +
      `p = ${fp(apCh.pHolm)}, delta ${sg(apCh.d)}). It drives faster than the autopilot, ` +
      `${n0(s6(R6.champ).meanSpeedKmh)} against ${n0(s6(R6.ap).meanSpeedKmh)} km/h on average, and its ` +
      "failures are collisions, which suggests that what it lacks is slowing down for bends — the " +
      "skill the autopilot's speed control supplies. The network shipped in `simulation/pretrained.js` " +
      `${sameShipped ? "is the same network as the champion trained here: it produces identical results on every route" : "differs from the champion trained here"}` +
      `${sameShipped ? ` (p = ${fp(c6(R6.champ, R6.shipped).p)})` : ""}, so the route-following behaviour a user ` +
      "sees in the application is the one measured here."
  );

  h2("V7: training for generalisation (GA-G)", "gag");
  const yn = (b) => (b ? "yes" : "no");
  p(
    `[[tab:gag]] follows GA-G and its ablation from the validation poses to the test poses, and ` +
      `[[fig:generalisation]] shows the same comparison for every controller. On the test poses GA-G ` +
      `drives ${m0(mu4(A.gag))} (95% CI ${n0(s4(A.gag).progressCI.lo)}–${n0(s4(A.gag).progressCI.hi)} m). ` +
      `Against the Milestone 1 GA the difference is ${pstat(gGa)}, a ${gGa.cliffsDelta.magnitude} effect. ` +
      `Against the tuned heuristic it is ${pstat(gFsm)}: the two cannot be told apart. GA-G also goes ` +
      `${m0(mdbf(A.gag))} between collisions, against ${m0(mdbf(A.rou))} for the Milestone 1 GA and ` +
      `${m0(mdbf(A.fsm))} for the heuristic.`
  );
  B.push({
    t: "table",
    id: "gag",
    caption: "GA-G and its ablation (V7), with the Milestone 1 GA for reference",
    head: ["Controller", "Random starts", "Starts per genome", "Validation selection", "Generations", "Validation (m)", "Test (m)", "Test 95% CI"],
    rows: [
      [LABEL[A.rou], "no", "1", "no", n0(V2.config.generations), n0(s2("roulette").valMean.mean), n0(mu4(A.rou)), `${n0(s4(A.rou).progressCI.lo)}–${n0(s4(A.rou).progressCI.hi)}`],
      ...ABL.map((arm) => {
        const a = arm7(arm);
        return [LABEL[arm], "yes", n0(a.k), yn(a.vs), n0(a.generations), n0(a.valMean.mean), n0(mu4(arm)), `${n0(s4(arm).progressCI.lo)}–${n0(s4(arm).progressCI.hi)}`];
      }),
    ],
    note: `Validation: the champions' mean progress on the ${nVal} validation poses, averaged over ${V7.config.seeds.length} seeds. With validation selection this is the score the champion was chosen on, so it flatters those arms; the test poses compare all of them without that bias. Test: mean over the ${nTest} test poses of the per-pose means over seeds, as in [[tab:final]].`,
    wide: true,
  });
  const drUp = mu4(A.dr) > 1.1 * mu4(A.rou);
  const c90 = c4(A.drvs90, A.gag);
  p(
    `The ablation shows where the gain comes from. Random starts alone ${drUp ? "help" : "do not help"}: ` +
      `${m0(mu4(A.dr))} against ${m0(mu4(A.rou))}. Without validation selection the champion is still ` +
      "the genome with the best fitness so far, and once every generation starts somewhere else that is " +
      "the genome that was handed the easiest start. Choosing the champion on the validation poses " +
      `instead lifts the same runs to ${m0(mu4(A.drvs))}; V7 checks that an arm with validation ` +
      "selection trains exactly as its twin without it, so this difference is due to the choice of " +
      `champion alone. Scoring each genome on three starts gets most of the way on its own ` +
      `(${m0(mu4(A.drk3))}), because averaging over starts makes the fitness, and with it the best ` +
      `fitness so far, less of a lottery. Together they give GA-G's ${m0(mu4(A.gag))}. Spending the ` +
      `compute of the three starts on ${a90.generations} generations with validation selection gives ` +
      `${m0(mu4(A.drvs90))}, the highest mean of any learned controller, but with ` +
      `${V7.config.seeds.length} seeds it is not distinguishable from GA-G (Mann–Whitney ` +
      `p = ${fp(c90.p)} before adjustment).`
  );
  B.push(
    fig(
      "generalisation",
      "fig_v3_generalisation.svg",
      "Validation and test progress per controller, with 95% bootstrap intervals on the test poses. The dashed line is how far the Milestone 1 GA's champions drive from their own training start; GA-G and the ablation arms close most of the gap between that line and the held-out results.",
      true
    )
  );

  h2("V9: transfer to a second city", "transfer");
  const ap9 = s9(A.ap).progress.mean;
  p(
    `V9 takes the Kadawatha controllers to Colombo Fort without retraining or retuning anything, and ` +
      `drives them from ${V9.config.testPoses.length} seeded poses with the same ${V9.config.maxSeconds} s ` +
      `cap. Colombo has more junctions per kilometre of road than Kadawatha (${n1(C8.junctions / C8.roadKm)} ` +
      `against ${n1(K8.junctions / K8.roadKm)}), about half the share of dead ends, and ` +
      `${pct(C8.oneWay.shareOfKm)} of its road length is one-way ([[sec:eda]]). ` +
      "The pattern of the Kadawatha results survives the move: GA-G and the heuristic stay level, well " +
      `ahead of the Milestone 1 GA. The tuned heuristic drives ${m0(s9(A.fsm).progress.mean)}, ` +
      `GA-G ${m0(s9(A.gag).progress.mean)} and the Milestone 1 GA ${m0(s9(A.rou).progress.mean)}; the ` +
      `autopilot reaches ${m0(ap9)}. GA-G against the Milestone 1 GA gives ${pstat(tGa)}, and against the ` +
      `heuristic ${pstat(tFsm)}. What GA-G learned is therefore not a property of the Kadawatha roads, ` +
      "although a second Sri Lankan town is a modest test of transfer: the road classes, the mapping " +
      "conventions and the driving side are the same."
  );

  h2("V10: where the controllers fail", "failures");
  const byClass10 = need(V10.arms[A.rou], "byClass", "V10 road classes");
  const overClass = Object.entries(byClass10).filter(([, c]) => c.collisions >= 10 && c.ratio > 1.3).map(([k]) => k);
  p(
    "Collisions end most held-out runs of every learned controller ([[fig:termination]]). V10 asks " +
      `where. It samples the network every 5 m and finds that ${pct(V10.baseRate.withinM[R10])} of the road ` +
      `lies within ${R10} m of a junction. Of the Milestone 1 GA's crashes, ${pct(jr(A.rou).share)} lie that ` +
      `close to one, a relative risk of ${n1(jr(A.rou).relativeRisk)} (95% CI ${n1(jr(A.rou).rrLo)}–` +
      `${n1(jr(A.rou).rrHi)}). GA-G's crashes are spread more like the heuristic's: ${pct(jr(A.gag).share)} ` +
      `lie within ${R10} m of a junction (relative risk ${n1(jr(A.gag).relativeRisk)}), against ` +
      `${pct(jr(A.fsm).share)} for the heuristic (${n1(jr(A.fsm).relativeRisk)}), which fits a controller ` +
      "that met many junctions in training rather than the few on one road. By road class, the Milestone 1 " +
      "GA crashes more often than the road length would suggest on " +
      `${overClass.length ? overClass.join(", ").replace(/, ([^,]*)$/, " and $1") : "no class in particular"} ` +
      "roads. These have the higher speed limits, so a car on them has less time between seeing a " +
      "junction and reaching it; that is a plausible reason, not one this analysis tests."
  );
  B.push(
    fig(
      "junctionrisk",
      "fig_v3_junction_risk.svg",
      `Where the held-out crashes lie: the share within ${R10} m of a junction per controller, against the share of the road that close to one (dashed), with 95% bootstrap intervals over the poses.`
    )
  );
  const rev4 = (arm) => s4(arm).steerReversalsPer1000.mean;
  p(
    "Smoothness separates the controllers differently from progress. Per 1,000 frames the tuned " +
      `heuristic switches between left and right ${n0(rev4(A.fsm))} times, the tuned proportional ` +
      `controller ${n0(rev4(A.pid))}, the Milestone 1 GA ${n0(rev4(A.rou))} and GA-G ${n0(rev4(A.gag))}. ` +
      "With on/off steering a correction is always a full turn, so frequent switching is cheap for the " +
      "car but uncomfortable for a passenger. It costs comfort rather than progress here: GA-G matches " +
      `the heuristic's progress while switching about ${n0(rev4(A.gag) / rev4(A.fsm))} times as often.`
  );

  h2("v2.1 history: the committed objective carried no selection signal", "v21");
  p(
    "This subsection is kept from the August 2026 edition of the report and describes " +
      "simulator v2.1, its map and its pixel units. The route-progress scorer of v2.1 keyed its " +
      "adjacency and distance maps on a node identifier, `GeoPoint.id`. The graph loader " +
      "reconstructed every node with `new GeoPoint(x, y)`, and that constructor assigned only the two " +
      "coordinates. Every identifier was therefore `undefined`, all " +
      `${n0(stats.counts.graphNodes)} nodes of the v2.1 map collapsed onto a single map entry, the ` +
      "relaxation loop never fired, and the interpolation in the scorer evaluated to zero everywhere " +
      "in the world."
  );
  p(
    "The consequences were measured directly (E1 in the v2.1 protocol). Across a population of " +
      `${e1row(0).populationSize} randomly initialised networks evaluated from the training pose, ` +
      `the as-committed objective produced **${e1row(0).distinctFitnessValues} distinct fitness ` +
      `value** — every individual scored identically — against ` +
      `${e1row(1).distinctFitnessValues} for Euclidean displacement and ` +
      `${e1row(2).distinctFitnessValues} for the corrected scorer ([[fig:signal]]). Selection over a ` +
      "constant objective is selection at random. In the v2.1 training runs the as-committed arm's " +
      `champions reached ${px(mean(runsA.map((r) => r.finalBestRouteProgress)))} of route progress at ` +
      `the last of ${manifest.config.generations} generations, the same as at the first ` +
      `(${px(mean(runsA.map((r) => r.history[0].bestRouteProgress)))}).`
  );
  p(
    "The damage was not confined to selection. Because the v2.1 stagnation rule required the fitness " +
      "value to increase by at least 15 units every 30 frames, a constant fitness of zero guaranteed " +
      "the rule fired as soon as it had enough history. Mean episode length collapsed from " +
      `${n1(e1row(2).framesSurvived.mean)} frames under the corrected objective to ` +
      `${n1(e1row(0).framesSurvived.mean)} frames — roughly ` +
      `${n1(e1row(0).framesSurvived.mean / 60)} seconds — under the committed one ` +
      "([[fig:signalframes]]). Agents were being executed for barely a second before being destroyed " +
      "for failing to make progress on a metric that could not move."
  );
  B.push(
    fig(
      "signal",
      "fig_signal.svg",
      "v2.1 history. Selection signal available to the genetic algorithm. The as-committed objective yields a single distinct fitness value across the whole population, so the champion is chosen arbitrarily.",
      true
    )
  );
  B.push(
    fig(
      "signalframes",
      "fig_signal_frames.svg",
      "v2.1 history. Mean episode length under each objective. The degenerate objective interacts with the stagnation rule to terminate agents almost immediately, compounding the loss of selection pressure with a loss of experience.",
      true
    )
  );
  B.push({
    t: "table",
    id: "signal",
    caption: "v2.1 fitness-signal diagnostic (E1)",
    head: ["Objective", "Distinct fitness", "Mean fitness", "Mean frames", "Route reached (px)"],
    rows: e1.rows.map((r) => [
      r.variant,
      `${r.distinctFitnessValues} / ${r.populationSize}`,
      n1(r.fitness.mean),
      n1(r.framesSurvived.mean),
      n0(r.routeProgressAchieved.mean),
    ]),
    note:
      "Simulator v2.1, randomly initialised networks, identical seeds across rows. Route reached is measured with the corrected scorer in every row, so the last column is comparable even though the fitness column is not. Source: `experiments/results/e1_fitness_signal.json`.",
  });
  p(
    "The defect was a contract mismatch between two modules that were individually reasonable. The " +
      "loader was not wrong to construct a point from coordinates; the scorer was not wrong to key on " +
      "an identifier that the serialised map file genuinely contained. The fault lay in the " +
      "undeclared dependency between them — exactly the category Sculley et al. describe as an " +
      "undeclared consumer [[ref:sculley]]. It produced no exception, no warning and no visible " +
      "change in the simulation. The same loader also discarded the map's one-way tags, so until the " +
      "repair the v2.1 route field treated every street as two-way."
  );
  B.push({
    t: "callout",
    title: "Repair (v2.1).",
    text:
      "Two changes were made. `NodeGraph.load` was changed to preserve the OpenStreetMap node " +
      "identifier and the one-way tag, and `RouteDiscovery` was changed to key its maps on node index, " +
      "which is always well defined regardless of what the loader supplies. After the repair the " +
      `v2.1 distance map contained one entry per node, ${n0(stats.reachabilityFromStart.reachable)} of ` +
      `${n0(stats.counts.graphNodes)} nodes were reachable, and the field spanned 0 to ` +
      `${px(stats.reachabilityFromStart.maxRouteDistancePx)}. The v3 route field (\`utils/pathfinder.js\`) ` +
      "was rewritten around node indices from the start, and the importer keeps every attribute the " +
      "task uses.",
  });

  /* ================================================================
   * X. DISCUSSION
   * ================================================================ */
  h1("Discussion and Interpretation", "discussion");

  const fsmFactor = mu4(A.fsm) / mu4(bestLearned);
  const sdOp = (op) => s2(op).valMean.sd;
  // v2.1: seed-to-seed spread of best fitness, clone-elite (NE-C) over tournament-crossover (NE-D)
  const fitSd21 = (arm) => sd(e3.runs.filter((r) => r.arm === arm).map((r) => r.bestFitness));
  const varianceRatio21 = fitSd21(ARM.C) / Math.max(1e-9, fitSd21(ARM.D));

  h2("The heuristic wins the original comparison, and generalisation was the gap");
  p(
    `On held-out poses the tuned three-parameter heuristic reaches ${m0(mu4(A.fsm))}, against ` +
      `${m0(mu4(bestLearned))} for the best learned controller of the original protocol — a factor of ${n1(fsmFactor)}. ` +
      "Reporting that plainly is more useful than burying it. It is not an embarrassment; it is " +
      "information about the task. The observation is five numbers, the action is four bits, and the " +
      "correct reactive behaviour on a road corridor — go forward, turn away from the near side — is " +
      "close to linearly separable in that space. There is very little for a nonlinear function " +
      "approximator to add, and the default threshold network has a hypothesis class barely richer " +
      "than the heuristic's."
  );
  p(
    "Three further factors work against the learned agents specifically, and each is a property of " +
      "the protocol rather than of the methods. First, every evolutionary run trained from a single " +
      "start, and the gap between the training start and the held-out poses is the largest effect in " +
      `the study: champions that drive ${m0(ceilLo)} or more from the start drive about ` +
      `${m0(sOf("roulette").mean)} from a validation pose. Second, the heuristic has three parameters and ` +
      `the network ${n0(nParams)}, so the experience needed to reach a comparable policy differs by ` +
      "orders of magnitude. Third, a reactive rule cannot overfit to one start. Notably, the heuristic's " +
      "advantage does not come from being tuned on poses like the test poses: with the settings it " +
      `inherited from v2.1, never tuned on this map, it still drives ${m0(mu4(A.fsm0))} on the test poses.`
  );
  p(
    "GA-G tested the first of these factors directly, and it was the decisive one. With the same " +
      "network and the same operators, training from many starts and choosing the champion on " +
      `validation poses lifts held-out progress from ${m0(mu4(A.rou))} to ${m0(mu4(A.gag))}, level with ` +
      "the heuristic, and the gain survives the move to Colombo. The ablation arm without three starts " +
      `per genome, which drives no more training runs than the Milestone 1 GA, already reaches ` +
      `${m0(mu4(A.drvs))}. The original learners were ` +
      "not short of capacity; they were trained to drive one road. The ablation adds a less obvious " +
      "lesson: varying the start did nothing on its own. The champion also had to be chosen by " +
      "something that does not hang on the luck of one start, the validation poses or the mean over " +
      "three starts, because a training signal that varies changes what \"best so far\" means."
  );
  p(
    "The honest conclusion is that, on this problem as posed in the Milestone 1 design, learning can " +
      "match a tuned rule but has not beaten it. With five numbers in and four bits out, a few " +
      "thresholds already capture most of what a good reactive policy needs. Learning should pull " +
      "ahead when the observation is richer than a hand-written rule can exploit, when the correct " +
      "behaviour depends on history rather than the current frame, or when the objective cannot be " +
      "broken into simple rules. The route-following result is the first sign of that in this project: " +
      "given route guidance, a network learns something three thresholds on the beams cannot express."
  );

  h2("More learning machinery did not help");
  p(
    "Version 3 delivered the operator Milestone 1 promised and added three gradient-based methods. " +
      "None of them moved the held-out result; what moved it was a change to how the GA is trained and " +
      "how its champion is chosen ([[sec:gag]]). The roulette, tournament and clone-and-mutate operators " +
      `are tied on the validation poses (every p ≥ ${fp(v2MinP)}) and on the test poses (Holm-adjusted ` +
      "p = 1). The v2.1 study had found that tournament selection with crossover reduced the " +
      `seed-to-seed spread of training fitness by ${n1(varianceRatio21)} times relative to clone-and-mutate; ` +
      "that finding does not carry over. In v3 the training fitness of every surviving run is pinned " +
      "at the same cap, and on the validation poses the tournament operator has the *largest* spread " +
      `(SD ${m0(sdOp("tournament"))}, against ${m0(sdOp("roulette"))} for roulette and ` +
      `${m0(sdOp("clone"))} for clone-and-mutate). With five seeds per operator, spreads are themselves ` +
      "poorly estimated, and the v2.1 result is best read as specific to the v2.1 plant."
  );
  p(
    "The gradient methods fail in instructive ways. DAgger reproduces its teacher's flags on most " +
      `samples but drives ${m0(mu4(A.dag))} on the test poses where the teacher drives ` +
      `${m0(mu4(A.fsm0))}: imitation keeps the common decisions and loses the rare ones, and on a road ` +
      "network the rare decisions — the turns at junctions — decide how far a car gets. The hybrid " +
      "inherits that student and gives evolution a much better population to start from, but the " +
      "champion it produces is no better on held-out poses, because evolution then optimises the " +
      "same single-start objective as before. Double DQN, with half its usual budget and a reward " +
      "under which stopping is cheaper than crashing, mostly learns to stop."
  );

  h2("A radial potential is not a route");
  p(
    "The Milestone 1 objective — distance along the road network from the start — works, but it is " +
      "not the objective one would design from scratch. It is a radial potential that increases in " +
      "every direction, so at a junction all outgoing branches look equally good and the agent has no " +
      "reason to prefer the one leading anywhere in particular. A reactive policy on five beams cannot " +
      "know which branch is longer; it can only avoid kerbs and keep moving, which is what the " +
      "heuristic does and what the learned agents approximate."
  );
  p(
    "The v2.1 report named a goal-directed task as the single change most likely to improve the " +
      "system. Version 3 has it: the destination task scores progress *towards* a target through " +
      "route fields with legs, and the route input tells the network where the best route goes. The " +
      `route-following result — ${n0(s6(R6.champ).arrivals)} arrivals in ${nRoutes} on routes it had ` +
      "never seen — is what that change buys. It also shows how much of the autopilot's advantage on " +
      "the Milestone 1 task is information rather than skill: the autopilot knows the route, and a " +
      "network given the same knowledge closes much of the gap."
  );

  h2("The ceiling is set by the policy, not the plant");
  p(
    "The v2.1 report concluded that its plant set the ceiling: the map-privileged reference collided " +
      `in ${pct(F21[ARM.PP].collided.mean)} of v2.1's held-out episodes, because a steering increment ` +
      "of 0.07 rad per frame and a ban on slow driving could not take some of that map's corners. " +
      "The v3 plant does not have that property. The autopilot drives the v3 car without a single " +
      `collision in ${n0(s1(A.ap).runs + s4(A.ap).runs)} validation and test runs and arrives on every ` +
      "held-out route. The gap between the learned controllers and the reference is therefore a gap " +
      "in the policy — what the controller knows and how it reacts — and not in what the vehicle can " +
      "physically do."
  );

  h2("Why the v2.1 defect survived a demonstration-driven workflow");
  p(
    "The v2.1 failure was live through the May 2026 submission (earlier offering). It survived because " +
      "every observable the development workflow produced was consistent with success: the " +
      "population spawned, cars drove, collisions rendered, generations advanced, the generation " +
      "counter incremented, the peak-fitness display showed a number, and the network visualiser " +
      "animated. The one observable that would have exposed it — the *dispersion* of fitness within a " +
      "generation — was never displayed, because a dashboard designed to show how well the best " +
      "agent is doing has no reason to show how different the agents are from one another."
  );
  p(
    "The general lesson is that for population-based optimisation the health metric is not the best " +
      "score but the spread. A single counter of distinct fitness values per generation would have " +
      "flagged the defect in seconds. The v3 harness records it for every generation of every run " +
      "([[fig:diversity]])."
  );

  h2("A transferable check for degenerate objectives");
  p(
    "The specific v2.1 bug is a JavaScript idiosyncrasy and generalises to nothing. The *class* of " +
      "failure generalises to every population-based method, and the diagnostic that found it costs " +
      "almost nothing to run. Stated as a checklist that any such system can adopt:"
  );
  li(
    [
      "**Count the distinct objective values in a generation.** If that count is one, selection is " +
        "random regardless of what the best-fitness plot shows. If it collapses toward one over " +
        "training, the population has converged and further generations are wasted compute.",
      "**Plot dispersion, not only the maximum.** A best-fitness curve is monotone by construction " +
        "under elitism and therefore cannot fall, which makes it the single least diagnostic " +
        "quantity available.",
      "**Evaluate the objective at known-different states before training.** Two poses far apart on " +
        "the map should score differently. One assertion at start-up would have caught the v2.1 " +
        "defect before a single generation ran.",
      "**Check that the termination rules and the objective are not circularly coupled.** In v2.1 " +
        "the stagnation rule read the objective, so a broken objective did not merely remove " +
        "selection pressure — it also truncated every episode to about a second, removing the " +
        "experience that might have exposed the problem behaviourally.",
      "**Separate the training signal from the reported metric.** If the only number you record is " +
        "the one you optimise, a degenerate objective is unobservable by construction.",
    ],
    true
  );
  p(
    "Of these, the third is the cheapest and would have been the most decisive. The pattern is " +
      "familiar from the wider machine-learning-systems literature as an undeclared dependency " +
      "between components that are each locally correct [[ref:sculley]]; what the v2.1 history adds " +
      "is a quantified account of what such a dependency costs when it lands on the objective " +
      "function rather than on a feature."
  );

  h2("Was building it from scratch worth it?");
  p(
    "The from-scratch constraint was the project's founding decision and it deserves an explicit " +
      "accounting rather than a rhetorical defence. Version 3 changed the cost side. Gradients are now " +
      "available: backpropagation and Adam are written by hand and checked against finite " +
      "differences, so imitation and Q-learning could be compared with evolution, which the v2.1 " +
      "report could not do. The price was writing and checking all of that by hand, and a " +
      "substantial fraction of the effort still went into geometry — envelopes, polygon union, levels, " +
      "near-miss repair, ray casting — that contributes nothing to the research question. The " +
      "remaining risk is the one a framework would have removed: when the hand-written Double DQN " +
      "underperforms, the gradient checks and tests show the pieces are right, but no reference " +
      "implementation was run on the same task to show the whole is."
  );
  p(
    "On the benefit side, the decisive item is unchanged. The v2.1 defect was found by reading the " +
      "objective's implementation, pinning a historical copy of the loader, and instrumenting the " +
      "dispersion of fitness inside the selection step. In a closed simulator with a supplied reward " +
      "none of those three operations is available. The same visibility made the v3 findings " +
      "trustworthy in a smaller way: the PID sign error, the stall rule that read fitness, and the " +
      "baseline defaults inherited from a broken controller were each found by reading code the " +
      "project owns."
  );
  p(
    "The balanced verdict is that the from-scratch constraint was correct for a project whose " +
      "subject is the learning process, and would be the wrong constraint for a project whose " +
      "subject is driving performance. \"Implemented from first principles\" is often presented as a " +
      "virtue in itself; it is not, it is a trade, and here it bought the capability the project needed."
  );

  /* ================================================================
   * XI. LIMITATIONS
   * ================================================================ */
  h1("Limitations, Trade-offs and Professional Judgment", "limitations");

  h2("Threats to validity");
  li([
    "**Two maps from one country.** Every result except the transfer test comes from the Kadawatha " +
      "extract. Colombo Fort (V9) tests transfer to a second network, but one with the same road " +
      "classes, mapping conventions and driving side, so it says nothing about other countries.",
    "**GA-G came after the first test results.** The original controllers had already driven the test " +
      "poses when GA-G was designed. Its design used training and validation evidence only, and its two " +
      "test comparisons were fixed before it drove the test poses, but the decision to build it was " +
      "prompted by those results. Its test result is best read as a second, smaller study on the same " +
      "poses, which is why the transfer test on poses nobody had seen matters.",
    `**Modest seed counts.** ${M3.config.ga.seeds.length} seeds for the GA operators, DAgger and the ` +
      `hybrid; ${M3.config.dqn.seeds.length} for Double DQN and the ablations; ` +
      `${V6.config.training.seeds.length} for the route champion. The ablation rankings in particular ` +
      "are indicative rather than settled.",
    `**The ${trainCap} s training cap.** It puts a ceiling on fitness at the training start, so ` +
      "best-ever fitness stops discriminating between runs; the comparisons rely on the validation " +
      "and test poses instead. The held-out cap also cuts off the autopilot and some of the " +
      "heuristic's runs, so their means are lower bounds.",
    "**Baseline settings changed during the study.** The application's baseline defaults were " +
      "replaced by the V1-tuned values once the protocol had run. The arms recorded as \"app defaults\" are the " +
      "v2.1-derived settings, and the DAgger teacher used them too; a DAgger run with the tuned " +
      "heuristic as teacher would be the fairer test of imitation.",
    `**A trimmed Q-learning budget.** ${n0(V3.config.dqn.frames)} frames per seed, half that of ` +
      "`tools/pretrain.js`.",
    "**Simplified world.** Buildings are not collidable, one-way streets are scored as two-way, " +
      "there is no lane discipline by default and there is no other traffic. No claim about " +
      "obstacle avoidance or multi-agent interaction is made anywhere in this report.",
    "**Termination rules shape the policy class.** Reversing out of a dead end and three-point turns " +
      "end a run, which forbids behaviours a competent driver needs. The recovery mode that relaxes " +
      "this was not evaluated.",
    "**The autopilot is not a true upper bound.** It is one map-privileged controller, capped by time; " +
      "a better privileged controller would raise the reference.",
    "**Imitation diagnostics are incomplete.** The share of the most common label was not recorded, " +
      "and the teacher's own progress during DAgger was mostly not recorded either, because with β " +
      "halving each iteration few runs are driven by the teacher alone; the teacher's performance " +
      "is taken from the heuristic's own arms instead.",
    `**The code state.** The results were produced from the working tree on top of commit ` +
      `\`${M3.gitHead.slice(0, 7)}\`, with uncommitted changes, and runtimes were measured on a shared ` +
      "laptop. The determinism check and the seeds make the numbers reproducible from the code; the " +
      "timings are indicative only.",
  ]);

  h2("Statistical power");
  p(
    `The held-out comparison is paired across ${nTest} test poses. For a rank-based test at the ` +
      "conventional 5% level and 80% power, that sample is adequate only for large effects — roughly " +
      `a Cliff's delta beyond 0.5 — and the Holm adjustment over ${nPairs4} pairs raises the bar further. ` +
      "The comparisons that survive it are exactly the large ones: the learned controllers against " +
      "the heuristic, Double DQN and the v2.1-settings proportional controller against everything " +
      "that drives, and every controller against the autopilot. The ties are ties at this sample " +
      "size, not proofs of equality."
  );
  p(
    `The operator comparison in V2 is weaker still: ${V2.config.seeds.length} values per arm, one per ` +
      `seed, and the smallest p-value among its comparisons is ${fp(v2MinP)}. With ` +
      `${V2.config.seeds.length} seeds per arm, even a complete separation of the two groups gives ` +
      `p = ${fp(pSeparated)} in the normal approximation used here, so only an operator that won on ` +
      "every seed could have shown up. The " +
      "remedy is more seeds for that question and more poses — or held-out maps — for the held-out " +
      "comparison; seeds averaged within a pose do not add paired units."
  );

  h2("Engineering trade-offs taken deliberately");
  li([
    "**From-scratch implementation over a framework.** Cost: backpropagation, Adam, the replay " +
      "buffer and the losses had to be written and checked by hand, and iteration was slower. " +
      "Benefit: total visibility, and an application that runs from a double-click with no " +
      "dependencies.",
    `**A committed extract for the experiments.** Cost: ${n1(D.bundleBytes / 1e6)} MB in the repository ` +
      "and a world that cannot change without regenerating it. Benefit: byte-identical " +
      "reproducibility. The application still downloads other places live; the measurements never do.",
    "**One spatial index for application and harness.** v2.1 accelerated the harness alone and had " +
      "to prove the two agreed. In v3 the uniform grid is part of the application, so there is one " +
      "code path and nothing to reconcile.",
    "**A fixed topology per run over NEAT.** Cost: architecture is chosen by ablation rather than " +
      "discovered. Benefit: a genome that is a flat vector, which makes uniform crossover trivial, and " +
      "a network editor that can reshape a trained network without losing what it learned.",
    "**Pose-level rather than episode-level statistics.** Cost: fewer effective samples and wider " +
      "intervals. Benefit: arms are paired on identical initial conditions, and an arm with more " +
      "seeds cannot buy spurious precision.",
    "**Keeping the old operator and settings as comparators.** Cost: more arms and more comparisons " +
      "to correct for. Benefit: the v2.1 choices are measured on the v3 world rather than asserted to " +
      "be worse.",
  ]);

  h2("What I would do differently");
  li(
    [
      "Tune the baselines before fixing the application's defaults and before training the imitation " +
        "learner, so that the teacher and the \"default\" arms are the tuned controllers.",
      "Train the genetic algorithm for generalisation from the start. The Milestone 1 design's single " +
        "training start was the main reason its champions did not transfer, and GA-G shows what fixing " +
        "it is worth; it would have been cheaper to design it in than to diagnose its absence.",
      "Lift the training cap, or measure fitness per second, so that best-ever fitness keeps " +
        "discriminating once runs are good.",
      "Record the label distribution of the imitation data and a per-flag confusion matrix, so that " +
        "the accuracy can be read against the majority share.",
      "Give Double DQN its full budget and a reward under which stopping is not cheaper than trying, " +
        "and compare it once against a reference implementation.",
      "Budget for more seeds and more poses before more variants.",
      "Keep the comfort metrics of v2.1 (jerk, steering reversals) in the v3 harness.",
    ],
    true
  );

  h2("Delivery against the Milestone 1 commitments", "delivery");
  const deliveryRows = [
    ["Transparent custom 2D simulator with OSM map generation", "Delivered", "Kadawatha and Colombo are bundled and any place can be loaded. Procedural generation was not implemented."],
    ["Neural network agent trained by a genetic algorithm", "Delivered", "Shown to have been non-functional in the May 2026 submission (v2.1) before repair."],
    ["Quantitative comparison against a rule-based heuristic baseline", "Delivered", "Two hand-written baselines tuned on validation poses, a random network and a privileged autopilot, on held-out poses ([[tab:final]])."],
    ["Roulette selection, uniform crossover, Gaussian mutation", "Delivered", "The v3 default operator, with elitism; v2.1 had clone-and-mutate with uniform-additive mutation. Its clone operator is kept as a comparator, with the v3 Gaussian mutation."],
    ["Metrics: collision rate, mean distance between failures, jerk", "Partly", "Collision rate and MDBF for v3 ([[tab:final]]); jerk was reported for v2.1 only and not recomputed."],
    ["Serialised champion genome as a deliverable artefact", "Delivered", "Networks are saved per mode, exported and imported as JSON, and shipped in `simulation/pretrained.js`; every experimental champion is in `experiments/results_v3/`."],
    ["Real-time visualisation of activations and sensor rays", "Delivered", "The Brain tab and the beams on the canvas ([[fig:neuro]], [[fig:lidar]])."],
    ["Curriculum learning as a convergence-failure mitigation", "Partly", "The route champion is trained on routes growing from 0.8 to 3 km; the Milestone 1 task has no curriculum."],
    ["Quadtree or spatial hashing for computational load", "Delivered", "A uniform grid, used by the application and the harness alike."],
    ["Graph preprocessing to repair disconnected OSM edges", "Delivered", "Near-miss junctions joined, close nodes fused, overlapping roads separated by level, and only the connected network kept."],
    ["Dynamic traffic with stochastic paths", "Not delivered", "No claim about multi-agent interaction is made anywhere in this report."],
  ];
  const delCount = (s) => deliveryRows.filter((r) => r[1] === s).length;
  p(
    "Professional judgment includes reporting what was promised and not delivered, not only what " +
      "was achieved. [[tab:delivery]] audits the project against the Milestone 1 definition. Of " +
      `${deliveryRows.length} commitments, ${delCount("Delivered")} were delivered, ${delCount("Partly")} ` +
      `in part and ${delCount("Not delivered")} not at all. Version 3 also delivered work that was ` +
      "never promised: imitation learning with DAgger, Double DQN, the hybrid, the destination task " +
      "with route guidance, and a world map with directions and place search."
  );
  B.push({
    t: "table",
    id: "delivery",
    prose: true,
    caption: "Audit against the Milestone 1 project definition",
    head: ["Commitment", "Status", "Detail"],
    rows: deliveryRows,
    wide: true,
  });

  h2("Responsible use");
  p(
    "This is a simulation study of learning methods, not an autonomous driving system. The vehicle " +
      "model omits tyre slip, mass, actuator latency and sensor noise; the sensor is a geometric " +
      "idealisation with no false returns; and there is no perception stack. Nothing in these " +
      "results transfers to a physical vehicle, and the gap for a model at this level of abstraction " +
      "is not a matter of domain randomisation [[ref:tobin]] but of category. The OpenStreetMap data " +
      "is openly licensed and contains no personal data, and the application credits it and the " +
      "base-map tiles on screen; the public tile, search and Overpass services it calls are used " +
      "within their fair-use terms, with searches debounced and failed downloads retried after a " +
      "delay. The one broader claim the report does make — that population-based optimisation can " +
      "fail silently while presenting every appearance of working — generalises well beyond this " +
      "project, and is why the v2.1 diagnostic is kept as a first-class result rather than an anecdote."
  );

  /* ================================================================
   * XII. CONCLUSION
   * ================================================================ */
  h1("Conclusion and Future Work", "conclusion");
  p(
    "This report presented a driving simulator and a set of learning methods built without " +
      "machine-learning frameworks, evaluated learned controllers against tuned rule-based baselines " +
      "and a map-privileged autopilot on held-out start poses and routes in a real road network, and " +
      "kept the history of the silent failure that had made the earlier version incapable of learning."
  );
  p("The research questions are answered as follows.");
  li([
    `**RQ1 (v2.1).** No. The as-committed objective produced ${e1row(0).distinctFitnessValues} ` +
      `distinct fitness value in a population of ${e1row(0).populationSize}; selection was random until ` +
      "the loader–scorer contract was repaired.",
    `**RQ2.** No. On the test poses the Milestone 1 operator reaches ${m0(mu4(A.rou))}, tournament ` +
      `selection ${m0(mu4(A.tou))} and clone-and-mutate ${m0(mu4(A.clo))}; no pair differs after Holm ` +
      `adjustment, and on the validation poses every p ≥ ${fp(v2MinP)}.`,
    `**RQ3.** No. DAgger (${m0(mu4(A.dag))}) and the hybrid (${m0(mu4(A.hyb))}) are tied with ` +
      `neuroevolution, and Double DQN (${m0(mu4(A.dqn))}) is far behind it (against the Milestone 1 ` +
      `operator, Holm-adjusted p = ${fp(rouDqn.pHolm)}, Cliff's delta ${sg(rouDqn.d)}).`,
    `**RQ4.** Every learned controller of the original protocol falls short of the tuned heuristic (${m0(mu4(A.fsm))} against ` +
      `at most ${m0(mu4(bestLearned))}; Holm-adjusted p < ${(Math.ceil(vsFsmHolmMax * 100) / 100).toFixed(2)}), and the five that drive ` +
      `cannot be distinguished from the tuned proportional controller (${m0(mu4(A.pid))}) after ` +
      "adjustment. The " +
      `autopilot drives ${m0(mu4(A.ap))} in the ${evalCap} s allowed, without a collision.`,
    `**RQ5.** Beams and mutation strength matter: three, five and nine beams give ${m0(v5m("b3"))}, ` +
      `${m0(v5m("default"))} and ${m0(v5m("b9"))}, and starting σ of 0.1, 0.3 and 0.6 give ` +
      `${m0(v5m("s01"))}, ${m0(v5m("default"))} and ${m0(v5m("s06"))}. Hidden layers and activation ` +
      "do not, at three seeds: their differences are smaller than the spread between seeds.",
    `**RQ6.** Partly. Given route and speed inputs, the evolved route champion arrives on ` +
      `${n0(s6(R6.champ).arrivals)} of ${nRoutes} held-out routes and drives ` +
      `${pct(s6(R6.champ).share.mean, 1)} of the route on average, against ${n0(s6(R6.ap).arrivals)} ` +
      `arrivals for the autopilot and ${gaArr6} for evolution stopped after ` +
      `${V6.config.training.snapshotGeneration} generations.`,
    `**RQ7.** Yes, as far as matching goes. GA-G drives ${m0(mu4(A.gag))} on the test poses, ` +
      `${sg(gGa.meanDiff.mean, 0)} m on the Milestone 1 GA (Holm-adjusted p = ${fp(gGa.wilcoxon.pHolm)}) ` +
      `and level with the heuristic (p = ${fp(gFsm.wilcoxon.pHolm)}); in Colombo it drives ` +
      `${m0(s9(A.gag).progress.mean)}, against ${m0(s9(A.rou).progress.mean)} for the Milestone 1 GA and ` +
      `${m0(s9(A.fsm).progress.mean)} for the heuristic. ` +
      "Random starts alone give nothing; choosing the champion on validation poses or scoring each " +
      "genome on three starts gives most of the gain on its own.",
  ]);
  p(
    "Taken together: on this task, at this budget, with these actuators, a hand-written rule is as " +
      "good a choice as the best learned controller for driving as far as possible, and simpler to " +
      "explain; the evidence for that is quantitative rather than rhetorical. Training the evolved " +
      "network for generalisation took it from half the heuristic's progress to level with it. " +
      "Learning starts to earn more than a tie once the controller is given information a rule on five " +
      "beams cannot use, as the route-following result shows."
  );
  p(
    "Future work follows directly from the limitations, ordered by expected value rather than by ease."
  );
  li(
    [
      "**Build on GA-G.** It matches the heuristic but does not beat it, and it still crashes near " +
        "junctions. A curriculum that raises junction density over the generations, more validation " +
        "poses for selection and more seeds are the next steps; the 90-generation arm suggests that " +
        "longer training with validation selection may pay more than extra starts per genome.",
      "**Close the route-following gap.** The champion's failures are collisions at speed; longer " +
        "training, the speed reward the application offers, or imitation of the autopilot with the " +
        "route and speed inputs are the obvious next steps.",
      "**Re-run imitation with the tuned teacher**, recording the label distribution, so that the " +
        "imitation result measures imitation rather than the teacher's settings.",
      "**Give Double DQN its full budget** and a reward that does not make stopping attractive.",
      "**Add dynamic traffic.** This is where a purely reactive heuristic would be expected to lose its " +
        "advantage, because the correct response to a moving obstacle depends on its velocity and " +
        "therefore on history.",
      "**More seeds and more poses before more variants**, so that ties can be distinguished from " +
        "small effects ([[tab:seeds]]).",
    ],
    true
  );
  p(
    "These describe a version of the project in which learning would be expected to earn its place " +
      "rather than merely be demonstrated. The present study establishes the measurement " +
      "infrastructure needed to tell the difference."
  );

  /* ================================================================
   * APPENDIX A — reproducibility checklist
   * ================================================================ */
  B.push({ t: "h1", text: "Reproducibility Checklist", id: "appA", appendix: true });
  p(
    "This appendix is the checklist required by the capstone guide. Each item states what was done " +
      "and where the evidence lives."
  );

  B.push({ t: "h2", text: "Code and environment" });
  B.push({
    t: "checklist",
    items: [
      {
        done: true,
        label: "Dependencies listed.",
        text:
          "There are none, and that absence is itself the dependency statement. The application uses " +
          "no libraries; the harness, the tests and the tools use only the Node.js standard library. " +
          "No `requirements.txt` or `environment.yml` is applicable. The results were produced with " +
          `Node.js ${M3.node}.`,
      },
      {
        done: true,
        label: "Hardware specified.",
        text:
          `${M3.host.cpuModel}, ${M3.host.cpus} cores, ${M3.host.memoryGB} GB RAM, ${M3.host.platform}. ` +
          `CPU only, ${M3.config.jobs} jobs at a time; no GPU is used anywhere in this project. The ` +
          `protocol used ${n1(cpuHours)} CPU-hours.`,
      },
      {
        done: true,
        label: "Random seeds.",
        text:
          `The master seed is ${M3.config.masterSeed}. Training seeds are ` +
          `${M3.config.ga.seeds.join(", ")} for the GA operators, DAgger and the hybrid; ` +
          `${M3.config.dqn.seeds.join(", ")} for Double DQN and the ablations; ` +
          `${M3.config.route.seeds.join(" and ")} for the route champion. Poses use seed ` +
          `${M3.config.poses.seed}, the test routes ${M3.config.route.test.seed} and the validation routes ` +
          `${M3.config.route.validation.seed}; bootstrap generators are seeded from the master seed. A ` +
          "mulberry32 generator (`tests/headless.js`) replaces `Math.random` inside the simulation " +
          "context, so initialisation, mutation, selection, exploration, spawning and sampling are " +
          "deterministic given the seed.",
      },
      {
        done: true,
        label: "Code available.",
        text:
          `\`${git.remote}\`, branch \`${git.branch}\`. The v3 results were produced from the working ` +
          `tree on top of commit \`${M3.gitHead.slice(0, 7)}\`, which had uncommitted changes when the ` +
          "protocol ran, as the run manifest records; this report was built " +
          `${git.clean ? `at commit \`${git.commit}\`` : `on ${git.date}`}. The v2.1 state analysed in ` +
          "[[sec:v21]] is preserved in `experiments/legacy_v2.1/`, and its pre-repair submission with " +
          "the May 2026 report draft was commit `43084e8`.",
      },
    ],
  });

  B.push({ t: "h2", text: "Data" });
  B.push({
    t: "checklist",
    items: [
      {
        done: true,
        label: "Data availability.",
        text:
          "The road network derives from OpenStreetMap, which is public and openly licensed (ODbL). " +
          `The exact extract used, downloaded on ${fetched}, is committed as ` +
          `\`maps/bundled/kadawatha.js\` (${n0(D.bundleBytes)} bytes), so no network access is required ` +
          "to reproduce any result. All sensor data is generated synthetically at run time.",
      },
      {
        done: true,
        label: "Splits defined.",
        text:
          `Training uses the application's default start (n = 1). Validation uses ${nVal} poses, for ` +
          `tuning and selection only; testing uses ${nTest} disjoint poses, once. Route following uses ` +
          `${V6.config.training.validation.n} validation and ${nRoutes} test routes. The rules and seeds ` +
          "are given in [[sec:splits]], so every split is reproducible from the code alone.",
      },
      {
        done: true,
        label: "Preprocessing described.",
        text:
          "Import, node fusion, simplification, near-miss repair, levels, overlap separation, envelope " +
          "union and border extraction are described in [[sec:data]]; the resulting counts are in " +
          "[[tab:data]]. Feature construction is a single step per input: each beam returns t and the " +
          "network receives 1 − t, a missing return encoded as 0, and the optional speed and route " +
          "inputs are scaled to [−1, 1].",
      },
    ],
  });

  B.push({ t: "h2", text: "Model and training" });
  B.push({
    t: "checklist",
    items: [
      {
        done: true,
        label: "Hyperparameters.",
        text:
          "Listed in [[tab:hyper]], with the baseline grids in [[sec:baselines]] and the ablation " +
          "variants in [[tab:ablation]]. Every value is the application default unless stated, and the " +
          "full configuration of the run is in `experiments/results_v3/run_manifest.json`.",
      },
      {
        done: true,
        label: "Architecture.",
        text:
          `The Milestone 1 network is ${sizes.join("–")} with step units, ${n0(nParams)} parameters; the ` +
          `Q-network is ${[cfg.sensors.rays, ...rl.hidden.split(",").map(Number), D.driveActions].join("–")} ` +
          `with ${rl.activation} units; the route champion is ${routeSizes.join("–")} with ` +
          `${V6.champion.network.hidden} units. All are implemented in \`simulation/brainModel.js\`; ` +
          "forward propagation is Equation (4).",
      },
      {
        done: true,
        label: "Determinism verified, not assumed.",
        text:
          `Each GA operator's run with seed ${V2.determinism[0].seed} was repeated, and both copies ` +
          `produced ${detOk ? "identical" : "different"} histories and champions. The test suite ` +
          "(`node tests/selfcheck.js`) includes gradient checks and checks that every learning mode " +
          "improves; it passes on the code this report describes.",
      },
      {
        done: true,
        label: "Results traceable.",
        text:
          "Every numeric value in this report is read programmatically by `report/build.js` from " +
          "the JSON in `experiments/results_v3/` (v3) and `experiments/results/` (v2.1 history), or " +
          "from the source code; none is transcribed by hand. Regenerating the results and rebuilding " +
          "the report updates the text.",
      },
    ],
  });

  /* ================================================================
   * APPENDIX B — how to reproduce
   * ================================================================ */
  B.push({ t: "h1", text: "How to Reproduce", id: "appB", appendix: true });
  p(
    "From a clean checkout, with Node.js installed and no other dependencies, the v3 pipeline is " +
      "four commands; the shipped networks are retrained with a fifth. One caveat: I changed the " +
      "application's baseline defaults to the tuned values after the protocol ran, so V1, V3 and V4 " +
      "reproduce the recorded \"app defaults\" arms and the DAgger teacher only once the v2.1 settings " +
      `(FSM ${V1.config.appDefaults.fsmBlock} / ${V1.config.appDefaults.fsmBrake} / ${V1.config.appDefaults.fsmAsymmetry}, ` +
      `PID ${V1.config.appDefaults.pidKp} / ${V1.config.appDefaults.pidDeadband} / ${V1.config.appDefaults.pidBrake}) are restored in \`core/config.js\`.`
  );
  B.push({
    t: "code",
    text: `# 1. Test suite (geometry, import, gradients,
#    routes, vehicle rules, learning)
node tests/selfcheck.js

# 2. Full v3 protocol (V0-V7, V9)
#    -> experiments/results_v3/
node experiments/v3/run.js

#    Exploratory analysis (V8) and
#    failure analysis (V10)
node experiments/v3/eda.js
node experiments/v3/failures.js

# 3. Every v3 figure from the results
#    -> experiments/figures_v3/
node experiments/v3/makeFigures.js

# 4. Rebuild this report (HTML, PDF, LaTeX)
node report/build.js

# Retrain simulation/pretrained.js
node tools/pretrain.js`,
  });
  p(
    "`--smoke` runs the protocol with tiny settings into the operating system's temporary directory " +
      "for a quick end-to-end check, `--only=V2,V5` restricts it to named experiments, `--jobs=4` sets " +
      "how many training processes run at once, and `--manifest` rebuilds only the run manifest. " +
      "`node tools/fetchOsm.js kadawatha` refreshes the bundled extract from Overpass, which needs " +
      "internet access and changes the world, so it is not part of reproducing these results. The " +
      "v2.1 history is reproduced with `node experiments/verifyHarness.js`, " +
      "`node experiments/runExperiments.js` and `node experiments/makeFigures.js`. The application " +
      "itself needs no build step: open `index.html`, or serve the repository root over HTTP."
  );
  B.push({
    t: "table",
    id: "manifest",
    prose: true,
    caption: "Artefact manifest",
    head: ["Path", "Role"],
    rows: [
      ["`index.html`, `main.js`, `core/`, `ui/`", "The application: engine, settings schema, panels, camera, base map, charts"],
      ["`simulation/`", "World, vehicle, sensor, driving task, autopilot, baselines, network, trainers"],
      ["`utils/`", "Geometry, spatial index, road graph, route fields, OpenStreetMap import, place search"],
      ["`maps/bundled/kadawatha.js`", `The committed Kadawatha extract (${n0(D.bundleBytes)} bytes)`],
      ["`simulation/pretrained.js`", "Networks shipped with the application, trained by `tools/pretrain.js`"],
      ["`tests/headless.js`", "Loads the application's sources into a seeded Node context"],
      ["`tests/selfcheck.js`, `tests/test_*.js`", "The test suite"],
      ["`experiments/v3/harness.js`", "World, poses, routes, drivers, episodes and summaries"],
      ["`experiments/v3/run.js`", "The V0–V6 protocol and the run manifest"],
      ["`experiments/v3/makeFigures.js`", "Every v3 figure in this report"],
      ["`experiments/harness/stats.js`", "Bootstrap, Mann–Whitney U, Cliff's delta"],
      ["`experiments/results_v3/*.json`", "All raw v3 results and the run manifest"],
      ["`experiments/results/`, `experiments/legacy_v2.1/`", "v2.1 results and sources, kept as history"],
      ["`report/content.js`", "This report's text and its data bindings"],
    ],
  });

  /* ================================================================
   * APPENDIX C — corrections
   * ================================================================ */
  B.push({ t: "h1", text: "Corrections to Earlier Submissions", id: "appC", appendix: true });
  p(
    "Academic honesty requires recording where earlier submissions were wrong. The following " +
      "statements in the April 2026 checkpoint (earlier offering), the May 2026 report draft and the " +
      "August 2026 (v2.1) edition of this report do not match the implementation they described, and " +
      "are corrected here."
  );
  B.push({
    t: "table",
    id: "corrections",
    prose: true,
    caption: "Corrections to earlier submissions",
    head: ["Earlier statement", "Correction"],
    rows: [
      ["\"Hidden Layer: 6 neurons\"; topology 5–6–4 (April–May 2026 submissions)", "The committed v2.1 network was 5–12–10–4, with two hidden layers."],
      ["Outputs mapped to Forward, Reverse, Left, Right (April–May 2026 submissions)", "The output order is Forward, Left, Right, Reverse."],
      [
        "\"A kinematic bicycle model was implemented\" (April–May 2026 submissions)",
        "The model is a unicycle with speed-coupled steering; there is no wheelbase or steering-angle state. This is still true in v3.",
      ],
      [
        "Activation described as a sigmoid (April–May 2026 submissions)",
        "The logistic function was applied and then thresholded at 0.5, making every unit a linear threshold unit.",
      ],
      [
        "Fitness F = α·d_forward − β·(collision penalty) (April–May 2026 submissions)",
        "No such penalty exists in the code. Fitness is route progress, and collision acts through episode termination rather than a penalty term.",
      ],
      [
        "Mutation described as Lerp(W_best, Random(−1,1), μ) (April–May 2026 submissions)",
        "The v2.1 operator perturbed each parameter with probability μ, re-randomising in [−2, 2] with probability 0.1 and otherwise adding U(−0.5, 0.5), with clipping. v3 uses Gaussian mutation.",
      ],
      [
        "\"Mutation rate of 10%\" (April–May 2026 submissions)",
        `The v2.1 code used ${n2(manifest.config.mutationRate)}, raised to ${n2(manifest.config.boostRate)} for every fifth individual.`,
      ],
      [
        "\"Agents consistently demonstrated the ability to execute high-speed manoeuvres\" after 50 generations (April–May 2026 submissions)",
        "Unsupported. Under the objective committed at that time no learning was possible; the observation was of a population that had not improved since generation 1.",
      ],
      [
        "\"The elite genome is mutated using a linear interpolation function\" (April–May 2026 submissions)",
        "Elitism was implemented by leaving index 0 unmutated; there was no interpolation toward a random genome.",
      ],
      [
        "The P-controller's 100% collision rate and zero steering reversals were caused by its dead-band suppressing steering (August 2026 report)",
        "The v2.1 controller's steering sign was inverted: it computed err = −Σ w·s and steered left when err > 0, towards the nearer obstacle. The sign, not the dead-band, caused the collisions; it is corrected in v3 ([[sec:pcontroller]]).",
      ],
    ],
    wide: true,
  });

  /* ================================================================
   * APPENDIX D — notation
   * ================================================================ */
  B.push({ t: "h1", text: "Notation", id: "appNotation", appendix: true });
  B.push({
    t: "table",
    id: "notation",
    prose: true,
    caption: "Symbols used in this report",
    head: ["Symbol", "Meaning", "Value or units"],
    rows: [
      { group: "Environment" },
      ["m", "Road-graph nodes", n0(W.nodes)],
      ["e", "Road-graph segments", n0(W.segments)],
      ["n", "Border segments used for sensing and collision", n0(W.borders.segments)],
      ["R(c)", "Route field evaluated at position c", "m"],
      { group: "Vehicle" },
      ["v_t", "Signed speed at frame t", `km/h, |v| ≤ ${cfg.vehicle.maxSpeedKmh} or the road's limit`],
      ["θ_t", "Heading at frame t; θ = 0 points along +x, y grows downwards", "rad"],
      ["δ", "Heading change per frame while moving", `${n1(cfg.vehicle.turnRateDegS / 60)}° (${cfg.vehicle.turnRateDegS}° per second)`],
      ["T", "Frames in an episode, at 60 per simulated second", "frames"],
      { group: "Sensing and policy" },
      ["b", "Beam count", String(cfg.sensors.rays)],
      ["s_i", "Feature from beam i, equal to 1 − t_i", "[0, 1]"],
      ["θ (weights)", "Genome: all network weights and biases", `${n0(nParams)} values (default network)`],
      ["1[z > 0]", "Step unit, the Milestone 1 thresholded logistic", "{0, 1}"],
      ["σ(z)", "Logistic function, used by the gradient trainers", "(0, 1)"],
      { group: "Learning" },
      ["P", "Population size", n0(evo.population)],
      ["G", "Generations", `${V2.config.generations} (V2)`],
      ["μ, σ_m", "Mutation rate and starting mutation strength", `${evo.mutationRate}, ${evo.mutationSigma}`],
      ["k", "Elites kept unchanged", n0(evo.eliteCount)],
      ["β", "DAgger: probability the teacher drives", `${il.betaStart}, × ${il.betaDecay} per iteration`],
      ["γ, ε", "DQN: discount and exploration rate", `${rl.gamma}; ${rl.epsStart} → ${rl.epsEnd}`],
      { group: "Statistics" },
      ["U, z, p", "Mann–Whitney statistic, normal deviate, two-sided p-value", "—"],
      ["Holm p", "p-value adjusted for all pairs of arms", "—"],
      ["δ", "Cliff's delta; |δ| ≥ 0.474 is large", "[−1, 1]"],
    ],
    wide: true,
  });

  /* ================================================================
   * APPENDIX E — per-seed detail
   * ================================================================ */
  B.push({ t: "h1", text: "Per-Seed Detail", id: "appSeeds", appendix: true });
  p(
    "The tables in [[sec:results]] report means over seeds. With three to five seeds a mean can be " +
      "dominated by one run, so the individual values are given here. Where the seeds of an arm " +
      "disagree by more than the gap between arms, the ranking between those arms should not be " +
      "trusted — which is the case for most of the learned arms on the test poses and for the " +
      "architecture variants of the ablation."
  );
  const seeds4 = [A.rou, A.tou, A.clo, A.dag, A.hyb, A.dqn, A.rnd];
  const seedIds4 = M3.config.ga.seeds;
  B.push({
    t: "table",
    id: "seeds4",
    caption: "Held-out progress (m) per training seed (V4)",
    head: ["Controller", ...seedIds4.map((s) => `seed ${s}`), "SD"],
    rows: seeds4.map((a) => {
      const ps4 = need(s4(a), "perSeedMeans", `per-seed means of ${a}`);
      const at = (seed) => ps4.find((x) => x.seed === seed);
      return [LABEL[a], ...seedIds4.map((sd0) => (at(sd0) ? n0(at(sd0).mean) : "—")), n0(sd(ps4.map((x) => x.mean)))];
    }),
    note: `Each cell is that seed's champion averaged over the ${nTest} test poses. Double DQN was trained with ${M3.config.dqn.seeds.length} seeds only.`,
    wide: true,
  });
  B.push({
    t: "table",
    id: "seeds",
    caption: "Validation progress (m) per seed for every ablation variant (V5)",
    head: ["Variant", ...V5.config.seeds.map((s) => `seed ${s}`), "SD"],
    rows: ablRows.map((r) => [r.name, ...V5.config.seeds.map((s0) => {
      const x = r.perSeed.find((q) => q.seed === s0);
      return x ? n0(x.valMean) : "—";
    }), n0(r.valMean.sd)]),
    note: "Each cell is the champion of that seed's run, evaluated on the validation poses. Test poses were not used.",
    wide: true,
  });

  /* ================================================================
   * APPENDIX F — metric definitions
   * ================================================================ */
  B.push({ t: "h1", text: "Metric Definitions", id: "appMetrics", appendix: true });
  p(
    "Every metric is computed per episode and then aggregated. Let c_t be the vehicle centre at frame " +
      "t, T the number of frames the episode lasted, and R(·) the route field rooted at that " +
      "episode's start pose (or, on the destination task, the route to the destination)."
  );
  li([
    "**Route progress** = max over t of R(c_t) − R(c_0), with each frame's increase limited to one " +
      "and a half times the distance driven in that frame plus half a metre, so that a projection " +
      "that slips to another road cannot count as progress. Taking the maximum rather than the final " +
      "value scores a car that reaches a far point and then turns back on the far point.",
    "**Distance driven** = Σ‖c_t − c_{t−1}‖, the odometer. It differs from route progress whenever " +
      "the car doubles back or circles.",
    "**Mean speed** = distance driven / (T / 60 s), in km/h; **run length** = T / 60 s.",
    "**Collision rate** = share of episodes whose termination cause was a collision, and **MDBF** = " +
      "(Σ over episodes of distance driven) / (number of collisions), which is undefined when no " +
      "collision occurred and is reported as such.",
    `**Arrival** = the episode ended with the car within ${cfg.world.goalRadiusM} m of the destination by road; ` +
      "**route share** = min(1, route progress / route length), rounded to 0.01 per route before " +
      "aggregation.",
    "**Distinct fitness values** = the number of different values among a generation's fitness " +
      "scores, each rounded to 0.01 m.",
  ]);
  p(
    "Aggregation across poses or routes uses the per-pose (per-route) mean as the unit, as described " +
      "in [[sec:protocol]]. Aggregation across seeds is a plain mean within a pose, performed before " +
      "the pose-level statistics so that seeds cannot inflate the effective sample size."
  );

  /* ================================================================
   * APPENDIX G — key source listings
   * ================================================================ */
  B.push({ t: "h1", text: "Key Source Listings", id: "appG", appendix: true });
  p(
    "The first two listings are the v2.1 code behind the history in [[sec:v21]]: the defect as " +
      "committed in May 2026, and its repair. The third is v3 code, from the working tree the " +
      "results were produced with. Elided code is marked with an ellipsis, most comments are removed " +
      "and long lines are wrapped."
  );

  B.push({ t: "h2", text: "The v2.1 defect, as committed" });
  p(
    "The two halves of the contract mismatch. The loader discards every attribute except the " +
      "coordinates; the scorer keys on one of the discarded attributes."
  );
  B.push({
    t: "code",
    wide: true,
    text: `// utils/nodeGraph.js  (v2.1, as committed in May 2026)
static load(info) {
   const points = info.points.map((i) => new GeoPoint(i.x, i.y));
   ...
}

// utils/geometry.js  (v2.1)
class GeoPoint {
   constructor(x, y) { this.x = x; this.y = y; }   // no id
}

// utils/pathfinder.js  (v2.1, as committed in May 2026)
buildAdjacency() {
    this.graph.points.forEach(p => this.adjacency.set(p.id, []));
    this.graph.segments.forEach(s => {
        this.adjacency.get(s.p1.id).push({ to: s.p2.id, ... });
        ...
    });
}`,
  });
  p(
    "Every `p.id` is `undefined`, so `adjacency` and `distances` each end up with exactly one entry " +
      "keyed `undefined`, the relaxation loop finds no edge whose tentative distance improves on " +
      "zero, and `getScoreAtLocation` interpolates between two zeros for every query in the world."
  );

  B.push({ t: "h2", text: "The v2.1 repair" });
  B.push({
    t: "code",
    wide: true,
    text: `// utils/nodeGraph.js  (v2.1, repaired)
static load(info) {
   const points = info.points.map((i) => {
      const p = new GeoPoint(i.x, i.y);
      if (i.id !== undefined) p.id = i.id;
      return p;
   });
   const segments = info.segments.map((i) => new LineSegment(
      points.find((p) => p.equals(i.p1)),
      points.find((p) => p.equals(i.p2)),
      i.oneWay
   ));
   return new NodeGraph(points, segments);
}

// utils/pathfinder.js  (v2.1, repaired)
constructor(graph) {
    this.graph = graph;
    this.index = new Map(graph.points.map((p, i) => [p, i]));
    this.distances = new Map();   // keyed by node INDEX
    this.adjacency = new Map();
    this.buildAdjacency();
}`,
  });
  p(
    "The loader was repaired so that the map file's node identifiers and one-way tags survive " +
      `deserialisation — which also restored ${n0(stats.counts.oneWaySegments)} one-way tags of the ` +
      "v2.1 map that had previously been silently dropped. The scorer was repaired so that it no " +
      "longer depends on the loader having done so. Either change alone fixes the immediate symptom; " +
      "both together remove the class of fault."
  );

  B.push({ t: "h2", text: "v3: the actuator head and the corrected proportional controller" });
  B.push({
    t: "code",
    wide: true,
    text: `// simulation/learning/common.js
function driveWithActuatorNet(vehicle, net, inputs) {
   const z = net.forward(inputs);
   vehicle.setControls(z[0] > 0, z[1] > 0, z[2] > 0, z[3] > 0);
   return z;
}

// simulation/baselines.js
act(s) {
   const { pidKp, pidDeadband, pidBrake } = this.cfg.baseline;
   const n = this.cfg.sensors.rays;
   const half = (n - 1) / 2;
   let imbalance = 0; // > 0 when obstacles are nearer on the right
   for (let i = 0; i < n; i++) imbalance += (half > 0 ? (i - half) / half : 0) * s[i];
   const u = (pidKp * imbalance) / n;
   const centre = s[Math.floor(half)];
   return { forward: centre <= pidBrake, left: u > pidDeadband,
            right: u < -pidDeadband, reverse: false };
}`,
  });
  p(
    "The first function is the Milestone 1 output rule: an actuator fires when its output is " +
      "positive, which for a logistic output is the threshold of 0.5. The second is the proportional " +
      "controller of [[sec:baselines]]: a positive imbalance means the right side is nearer, and the " +
      "controller steers left, away from it."
  );

  /* ================================================================
   * REFERENCES
   * ================================================================ */
  const references = [
    {
      key: "holland",
      text:
        "J. H. Holland, Adaptation in Natural and Artificial Systems. Ann Arbor, MI: University of Michigan Press, 1975.",
      tex:
        "J.~H. Holland, \\emph{Adaptation in Natural and Artificial Systems}. Ann Arbor, MI: University of Michigan Press, 1975.",
    },
    {
      key: "neat",
      text:
        "K. O. Stanley and R. Miikkulainen, \"Evolving neural networks through augmenting topologies,\" Evolutionary Computation, vol. 10, no. 2, pp. 99-127, 2002.",
      tex:
        "K.~O. Stanley and R.~Miikkulainen, ``Evolving neural networks through augmenting topologies,'' \\emph{Evolutionary Computation}, vol.~10, no.~2, pp. 99--127, 2002.",
    },
    {
      key: "novelty",
      text:
        "J. Lehman and K. O. Stanley, \"Abandoning objectives: evolution through the search for novelty alone,\" Evolutionary Computation, vol. 19, no. 2, pp. 189-223, 2011.",
      tex:
        "J.~Lehman and K.~O. Stanley, ``Abandoning objectives: evolution through the search for novelty alone,'' \\emph{Evolutionary Computation}, vol.~19, no.~2, pp. 189--223, 2011.",
    },
    {
      key: "es",
      text:
        "T. Salimans, J. Ho, X. Chen, S. Sidor, and I. Sutskever, \"Evolution strategies as a scalable alternative to reinforcement learning,\" arXiv:1703.03864, 2017.",
      tex:
        "T.~Salimans, J.~Ho, X.~Chen, S.~Sidor, and I.~Sutskever, ``Evolution strategies as a scalable alternative to reinforcement learning,'' arXiv:1703.03864, 2017.",
    },
    {
      key: "koutnik",
      text:
        "J. Koutnik, G. Cuccu, J. Schmidhuber, and F. Gomez, \"Evolving large-scale neural networks for vision-based reinforcement learning,\" in Proc. GECCO, 2013, pp. 1061-1068.",
      tex:
        "J.~Koutn\\'ik, G.~Cuccu, J.~Schmidhuber, and F.~Gomez, ``Evolving large-scale neural networks for vision-based reinforcement learning,'' in \\emph{Proc. GECCO}, 2013, pp. 1061--1068.",
    },
    {
      key: "carla",
      text:
        "A. Dosovitskiy, G. Ros, F. Codevilla, A. Lopez, and V. Koltun, \"CARLA: An open urban driving simulator,\" in Proc. 1st Conf. on Robot Learning (CoRL), PMLR vol. 78, 2017, pp. 1-16.",
      tex:
        "A.~Dosovitskiy, G.~Ros, F.~Codevilla, A.~L\\'opez, and V.~Koltun, ``CARLA: An open urban driving simulator,'' in \\emph{Proc. 1st Conf. on Robot Learning (CoRL)}, PMLR vol.~78, 2017, pp. 1--16.",
    },
    {
      key: "coulter",
      text:
        "R. C. Coulter, \"Implementation of the pure pursuit path tracking algorithm,\" Robotics Institute, Carnegie Mellon University, Tech. Rep. CMU-RI-TR-92-01, 1992.",
      tex:
        "R.~C. Coulter, ``Implementation of the pure pursuit path tracking algorithm,'' Robotics Institute, Carnegie Mellon University, Tech. Rep. CMU-RI-TR-92-01, 1992.",
    },
    {
      key: "dijkstra",
      text:
        "E. W. Dijkstra, \"A note on two problems in connexion with graphs,\" Numerische Mathematik, vol. 1, pp. 269-271, 1959.",
      tex:
        "E.~W. Dijkstra, ``A note on two problems in connexion with graphs,'' \\emph{Numerische Mathematik}, vol.~1, pp. 269--271, 1959.",
    },
    {
      key: "sculley",
      text:
        "D. Sculley et al., \"Hidden technical debt in machine learning systems,\" in Advances in Neural Information Processing Systems 28, 2015, pp. 2503-2511.",
      tex:
        "D.~Sculley \\emph{et al.}, ``Hidden technical debt in machine learning systems,'' in \\emph{Advances in Neural Information Processing Systems 28}, 2015, pp. 2503--2511.",
    },
    {
      key: "amodei",
      text:
        "D. Amodei, C. Olah, J. Steinhardt, P. Christiano, J. Schulman, and D. Mane, \"Concrete problems in AI safety,\" arXiv:1606.06565, 2016.",
      tex:
        "D.~Amodei, C.~Olah, J.~Steinhardt, P.~Christiano, J.~Schulman, and D.~Man\\'e, ``Concrete problems in AI safety,'' arXiv:1606.06565, 2016.",
    },
    {
      key: "tobin",
      text:
        "J. Tobin, R. Fong, A. Ray, J. Schneider, W. Zaremba, and P. Abbeel, \"Domain randomization for transferring deep neural networks from simulation to the real world,\" in Proc. IEEE/RSJ IROS, 2017, pp. 23-30.",
      tex:
        "J.~Tobin, R.~Fong, A.~Ray, J.~Schneider, W.~Zaremba, and P.~Abbeel, ``Domain randomization for transferring deep neural networks from simulation to the real world,'' in \\emph{Proc. IEEE/RSJ IROS}, 2017, pp. 23--30.",
    },
    {
      key: "bojarski",
      text: "M. Bojarski et al., \"End to end learning for self-driving cars,\" arXiv:1604.07316, 2016.",
      tex: "M.~Bojarski \\emph{et al.}, ``End to end learning for self-driving cars,'' arXiv:1604.07316, 2016.",
    },
    {
      key: "dagger",
      text:
        "S. Ross, G. J. Gordon, and J. A. Bagnell, \"A reduction of imitation learning and structured prediction to no-regret online learning,\" in Proc. 14th Int. Conf. on Artificial Intelligence and Statistics (AISTATS), PMLR vol. 15, 2011, pp. 627-635.",
      tex:
        "S.~Ross, G.~J. Gordon, and J.~A. Bagnell, ``A reduction of imitation learning and structured prediction to no-regret online learning,'' in \\emph{Proc. 14th Int. Conf. on Artificial Intelligence and Statistics (AISTATS)}, PMLR vol.~15, 2011, pp. 627--635.",
    },
    {
      key: "dqn",
      text:
        "V. Mnih et al., \"Human-level control through deep reinforcement learning,\" Nature, vol. 518, no. 7540, pp. 529-533, 2015.",
      tex:
        "V.~Mnih \\emph{et al.}, ``Human-level control through deep reinforcement learning,'' \\emph{Nature}, vol.~518, no.~7540, pp. 529--533, 2015.",
    },
    {
      key: "ddqn",
      text:
        "H. van Hasselt, A. Guez, and D. Silver, \"Deep reinforcement learning with double Q-learning,\" in Proc. 30th AAAI Conf. on Artificial Intelligence, 2016, pp. 2094-2100.",
      tex:
        "H.~van Hasselt, A.~Guez, and D.~Silver, ``Deep reinforcement learning with double Q-learning,'' in \\emph{Proc. 30th AAAI Conf. on Artificial Intelligence}, 2016, pp. 2094--2100.",
    },
    {
      key: "adam",
      text:
        "D. P. Kingma and J. Ba, \"Adam: A method for stochastic optimization,\" in Proc. 3rd Int. Conf. on Learning Representations (ICLR), 2015, arXiv:1412.6980.",
      tex:
        "D.~P. Kingma and J.~Ba, ``Adam: A method for stochastic optimization,'' in \\emph{Proc. 3rd Int. Conf. on Learning Representations (ICLR)}, 2015, arXiv:1412.6980.",
    },
    {
      key: "glorot",
      text:
        "X. Glorot and Y. Bengio, \"Understanding the difficulty of training deep feedforward neural networks,\" in Proc. 13th Int. Conf. on Artificial Intelligence and Statistics (AISTATS), PMLR vol. 9, 2010, pp. 249-256.",
      tex:
        "X.~Glorot and Y.~Bengio, ``Understanding the difficulty of training deep feedforward neural networks,'' in \\emph{Proc. 13th Int. Conf. on Artificial Intelligence and Statistics (AISTATS)}, PMLR vol.~9, 2010, pp. 249--256.",
    },
    {
      key: "mannwhitney",
      text:
        "H. B. Mann and D. R. Whitney, \"On a test of whether one of two random variables is stochastically larger than the other,\" Annals of Mathematical Statistics, vol. 18, no. 1, pp. 50-60, 1947.",
      tex:
        "H.~B. Mann and D.~R. Whitney, ``On a test of whether one of two random variables is stochastically larger than the other,'' \\emph{Annals of Mathematical Statistics}, vol.~18, no.~1, pp. 50--60, 1947.",
    },
    {
      key: "cliff",
      text:
        "N. Cliff, \"Dominance statistics: ordinal analyses to answer ordinal questions,\" Psychological Bulletin, vol. 114, no. 3, pp. 494-509, 1993.",
      tex:
        "N.~Cliff, ``Dominance statistics: ordinal analyses to answer ordinal questions,'' \\emph{Psychological Bulletin}, vol.~114, no.~3, pp. 494--509, 1993.",
    },
    {
      key: "efron",
      text: "B. Efron and R. J. Tibshirani, An Introduction to the Bootstrap. New York: Chapman & Hall, 1993.",
      tex: "B.~Efron and R.~J. Tibshirani, \\emph{An Introduction to the Bootstrap}. New York: Chapman \\& Hall, 1993.",
    },
    {
      key: "wilcoxon",
      text: "F. Wilcoxon, \"Individual comparisons by ranking methods,\" Biometrics Bulletin, vol. 1, no. 6, pp. 80-83, 1945.",
      tex: "F.~Wilcoxon, ``Individual comparisons by ranking methods,'' \\emph{Biometrics Bulletin}, vol.~1, no.~6, pp. 80--83, 1945.",
    },
    {
      key: "holm",
      text: "S. Holm, \"A simple sequentially rejective multiple test procedure,\" Scandinavian Journal of Statistics, vol. 6, no. 2, pp. 65-70, 1979.",
      tex: "S.~Holm, ``A simple sequentially rejective multiple test procedure,'' \\emph{Scandinavian Journal of Statistics}, vol.~6, no.~2, pp. 65--70, 1979.",
    },
    {
      key: "spearman",
      text: "C. Spearman, \"The proof and measurement of association between two things,\" The American Journal of Psychology, vol. 15, no. 1, pp. 72-101, 1904.",
      tex: "C.~Spearman, ``The proof and measurement of association between two things,'' \\emph{The American Journal of Psychology}, vol.~15, no.~1, pp. 72--101, 1904.",
    },
    {
      key: "tobin",
      text:
        "J. Tobin, R. Fong, A. Ray, J. Schneider, W. Zaremba and P. Abbeel, \"Domain randomization for transferring deep neural networks from simulation to the real world,\" in Proc. IEEE/RSJ Int. Conf. on Intelligent Robots and Systems (IROS), 2017, pp. 23-30.",
      tex:
        "J.~Tobin, R.~Fong, A.~Ray, J.~Schneider, W.~Zaremba and P.~Abbeel, ``Domain randomization for transferring deep neural networks from simulation to the real world,'' in \\emph{Proc. IEEE/RSJ Int. Conf. on Intelligent Robots and Systems (IROS)}, 2017, pp. 23--30.",
    },
    {
      key: "osm",
      text:
        "OpenStreetMap contributors, \"Planet dump retrieved from planet.openstreetmap.org.\" [Online]. Available: https://www.openstreetmap.org",
      tex:
        "OpenStreetMap contributors, ``Planet dump retrieved from planet.openstreetmap.org.'' [Online]. Available: \\url{https://www.openstreetmap.org}",
    },
  ];

  return {
    title:
      "End-to-End Implementation of a Neuro-Evolutionary Autonomous Navigational System: A Capstone Project in Applied AI",
    subtitle: "Final report (draft)",
    author: "Adhikari A.M.N.D.S. (Deeghayu Suwahas Adhikari), 258722D",
    affiliation: "Master of Data Science & Artificial Intelligence, University of Moratuwa",
    footer: "Adhikari A.M.N.D.S. (258722D) · CS5998 Final report (draft)",
    runningHead: "Capstone Project Final Report: IN26-S3-CS5998, November 2026",
    runningRight: git.stamp,
    keywords:
      "Neuroevolution, genetic algorithms, imitation learning, deep reinforcement learning, autonomous vehicles, OpenStreetMap, silent failure, reproducibility, comparative evaluation",
    abstract:
      "This report presents the design, implementation and evaluation of a browser-based autonomous " +
      "driving simulator built entirely from first principles — kinematics, ray-cast range sensing, a " +
      "multilayer perceptron with hand-written backpropagation and Adam, a genetic algorithm, DAgger " +
      "imitation learning and Double DQN, with no machine-learning framework — and uses it to compare " +
      "learned and hand-written controllers on a real road network: the OpenStreetMap roads of " +
      `Kadawatha, Sri Lanka, ${n0(W.nodes)} nodes and ${n1(W.roadKm)} km of road, with bridges on ` +
      "separate levels and speed limits enforced. A seeded headless harness that runs the " +
      "application's own sources trains every controller from scratch and evaluates it on " +
      `${nTest} held-out start poses. A tuned three-parameter reactive heuristic drives ` +
      `${m0(mu4(A.fsm))} along the road network, against at most ${m0(mu4(bestLearned))} for the ` +
      "learned controllers of the original protocol; for the Milestone 1 genetic algorithm against the heuristic, the " +
      `Holm-adjusted p is ${fp(rouFsm.pHolm)} and Cliff's delta ${sg(rouFsm.d)}. ` +
      (V4.summary["GA-G (improved)"]
        ? `A generalisation-aware variant added at the technical checkpoint (random training starts kept away from the held-out poses, three starts per genome and a champion chosen on validation poses) reaches ${m0(V4.summary["GA-G (improved)"].progress.mean)}, level with the heuristic, and stays level with it in a second city it never saw (${m0(s9(A.gag).progress.mean)} against ${m0(s9(A.fsm).progress.mean)}). `
        : "") +
      "The genetic algorithm " +
      "with roulette selection, uniform crossover and Gaussian mutation, two alternative operators, " +
      "DAgger and a DAgger-then-evolution hybrid are statistically indistinguishable " +
      `(${m0(tiedLo)} to ${m0(tiedHi)}), while Double DQN reaches ${m0(mu4(A.dqn))} and stops in ` +
      `${pct(dqnStall4)} of its runs. Given route and speed inputs, an evolved network reaches the ` +
      `destination on ${n0(s6(R6.champ).arrivals)} of ${nRoutes} held-out routes of ` +
      `${V6.config.routes.minKm}–${V6.config.routes.maxKm} km, against ${n0(s6(R6.ap).arrivals)} for a ` +
      `map-aware autopilot and ${gaArr6} for evolution stopped after ` +
      `${V6.config.training.snapshotGeneration} generations. Ablations show that more range beams and ` +
      "a smaller mutation step help, while network architecture makes no difference beyond " +
      "seed-to-seed noise. The report also keeps the history of the earlier version 2.1, whose " +
      `route-progress objective was silently constant — ${e1row(0).distinctFitnessValues} distinct ` +
      `fitness value across a population of ${e1row(0).populationSize} — while the running system ` +
      "showed every appearance of learning.",
    blocks: B,
    references,
  };
}

module.exports = { buildContent };
