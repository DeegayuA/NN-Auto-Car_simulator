/**
 * content.js — the text of the Milestone 2 Technical Checkpoint.
 *
 * buildBody(data, { figure, pending }) returns the HTML body. Every number is
 * read from `data` (the result files, the defaults and the source tree, see
 * build.js); nothing numeric is typed here except what Milestone 1 itself
 * said, which is quoted as such.
 */

/* ------------------------------------------------------------------ *
 * Formatting
 * ------------------------------------------------------------------ */
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const int = (v) => (Number.isFinite(v) ? Math.round(v).toLocaleString("en-GB") : "–");
const fix = (v, d = 1) => (Number.isFinite(v) ? v.toLocaleString("en-GB", { minimumFractionDigits: d, maximumFractionDigits: d }) : "–");
const pct = (v, d = 0) => (Number.isFinite(v) ? `${(100 * v).toFixed(d)}%` : "–");
const ci = (c, f = int) => (c && Number.isFinite(c.lo) ? `[${f(c.lo)}, ${f(c.hi)}]` : "");
const pv = (p) => (!Number.isFinite(p) ? "–" : p < 0.001 ? "&lt; 0.001" : p.toFixed(3));
const signed = (v, f = int) => (Number.isFinite(v) ? `${v > 0 ? "+" : v < 0 ? "−" : ""}${f(Math.abs(v))}` : "–");
const delta = (d) => (Number.isFinite(d) ? `${d < 0 ? "−" : ""}${Math.abs(d).toFixed(2)}` : "–");
const host = (u) => u.replace(/^https?:\/\//, "").replace(/\/$/, "");
const link = (u, text = host(u)) => `<a href="${u}">${esc(text)}</a>`;

/** A data table: head = [label | {label, num}], rows = [[cell…] | {group} | {cells, hl}]. */
function table(caption, head, rows) {
  const th = head.map((h) => (typeof h === "string" ? `<th>${h}</th>` : `<th class="${h.num ? "num" : ""}">${h.label}</th>`)).join("");
  const numCols = head.map((h) => typeof h !== "string" && h.num);
  const body = rows
    .map((r) => {
      if (r && r.group) return `<tr class="group"><td colspan="${head.length}">${r.group}</td></tr>`;
      const cells = Array.isArray(r) ? r : r.cells;
      const cls = !Array.isArray(r) && r.hl ? ` class="hl"` : "";
      return `<tr${cls}>${cells.map((c, i) => `<td${numCols[i] ? ' class="num"' : ""}>${c}</td>`).join("")}</tr>`;
    })
    .join("");
  return `<table class="data">${caption ? `<caption>${caption}</caption>` : ""}<thead><tr>${th}</tr></thead><tbody>${body}</tbody></table>`;
}

/* ------------------------------------------------------------------ *
 * Arms (V4 labels) and their short names
 * ------------------------------------------------------------------ */
const ARM = {
  ga: "GA roulette (Milestone 1)",
  tournament: "GA tournament",
  clone: "GA clone-and-mutate (v2.1)",
  dagger: "DAgger (FSM teacher)",
  hybrid: "Hybrid (DAgger → GA)",
  dqn: "Double DQN",
  fsm: "FSM (tuned)",
  pid: "PID (tuned)",
  fsm21: "FSM (app defaults)",
  pid21: "PID (app defaults)",
  random: "Random network",
  auto: "Autopilot (privileged)",
};
const SHORT = {
  [ARM.ga]: "GA, Milestone 1 (roulette)",
  [ARM.tournament]: "GA, tournament selection",
  [ARM.clone]: "GA, clone-and-mutate (v2.1)",
  [ARM.dagger]: "DAgger (FSM teacher)",
  [ARM.hybrid]: "Hybrid DAgger → GA",
  [ARM.dqn]: "Double DQN",
  [ARM.fsm]: "FSM, tuned",
  [ARM.pid]: "PID, tuned",
  [ARM.fsm21]: "FSM, v2.1 settings",
  [ARM.pid21]: "PID, v2.1 settings",
  [ARM.random]: "Random network",
  [ARM.auto]: "Autopilot (privileged)",
};

/** The improved method's key in a summary object, whatever the exact label. */
const findImproved = (summary) => Object.keys(summary || {}).find((k) => /GA-G|K3\+VS/i.test(k)) || null;

/* ------------------------------------------------------------------ *
 * The document
 * ------------------------------------------------------------------ */
function buildBody(d, { figure, pending }) {
  const { meta, cfg, v0, v1, v2, v3, v4, v5, v7, v8, v9, manifest, loc, checks } = d;
  let figN = 0;
  let tabN = 0;
  const fig = (name, caption, cls = "") => {
    const svg = figure(name);
    figN++;
    return `<figure class="${cls}">${svg || pending(`figure ${name}`)}<figcaption><b>Figure ${figN}.</b> ${caption}</figcaption></figure>`;
  };
  const cap = (text) => `<b>Table ${++tabN}.</b> ${text}`;
  const nextTab = (k = 1) => tabN + k; // number of the k-th table from here
  const nextFig = (k = 1) => figN + k;

  // Frequently used numbers
  const S4 = v4.summary;
  const prog = (arm) => S4[arm]?.progress?.mean;
  const progCI = (arm) => S4[arm]?.progressCI;
  const cmp = (a, b) => v4.comparisons.find((c) => (c.a === a && c.b === b) || (c.a === b && c.b === a));
  const gaFsm = cmp(ARM.ga, ARM.fsm);
  const trainBest = v2.summary.roulette.bestEver.mean;
  const gaVal = v2.summary.roulette.valMean.mean;
  const rows5 = Object.fromEntries(v5.rows.map((r) => [r.id, r]));
  const hidden = String(cfg.net.hidden).replace(/,\s*/g, "-");
  const netSizes = [cfg.sensors.rays, ...String(cfg.net.hidden).split(",").map(Number), 4];
  const params = netSizes.slice(1).reduce((n, size, i) => n + (netSizes[i] + 1) * size, 0);
  const nVal = v0.poses.val.length;
  const nTest = v0.poses.test.length;
  const improved = findImproved(S4);

  let html = "";

  /* ---------------- Title block ---------------- */
  html += `<h1>${esc(meta.title)}</h1>
<p class="subtitle">${esc(meta.project)}</p>
<table class="meta">
<tr><th>Name</th><td>${esc(meta.name)}</td><th>Student number</th><td>${esc(meta.id)}</td></tr>
<tr><th>Programme</th><td colspan="3">${esc(meta.programme)}</td></tr>
<tr><th>Module</th><td>${esc(meta.module)}</td><th>Date</th><td>${esc(meta.date)}</td></tr>
<tr><th>Code</th><td colspan="3">${link(meta.code)}${d.commit ? ` (commit <code>${d.commit}</code>)` : ""}</td></tr>
<tr><th>System</th><td colspan="3">${link(meta.system)}: runs in any modern browser; the repository also runs offline by opening <code>index.html</code></td></tr>
<tr><th>Demo video</th><td colspan="3">${meta.video ? link(meta.video) : `<i style="color:#666">[link to be added]</i>`} (6 minutes at most)</td></tr>
</table>
<hr class="rule">`;

  /* ---------------- At a glance ---------------- */
  const glance = [];
  glance.push(
    `<b>Data preprocessing is complete.</b> The OpenStreetMap extract of ${esc(v0.name)} (${fix(v0.radiusM / 1000)} km radius) becomes a repaired road graph of ${int(v0.nodes)} nodes and ${fix(v0.roadKm)} km, and a collision world of ${int(v0.borders.segments)} road-border segments (§2).`
  );
  glance.push(
    v8
      ? `<b>Exploratory analysis</b> of the network, the evaluation poses and the sensor and action data shaped several design choices (§3).`
      : `<b>Exploratory analysis</b>: ${pending("EDA results (v8_eda.json)")}`
  );
  glance.push(
    `<b>Baselines and the core method run on ${nTest} held-out test poses.</b> The tuned finite-state machine (FSM) drives ${int(prog(ARM.fsm))} m on average ${ci(progCI(ARM.fsm))}; the Milestone 1 genetic algorithm (GA) ${int(prog(ARM.ga))} m ${ci(progCI(ARM.ga))} (Cliff's δ ${delta(gaFsm.cliffsDelta.delta)}, Holm p ${pv(gaFsm.pHolm)}), although its champions reach ${int(trainBest)} m from the training start: they memorise one road (§5.4).`
  );
  glance.push(improvedGlance(d, improved, pending));
  glance.push(
    `<b>All six Milestone 1 metrics</b> are recorded for every controller (route progress, collision rate, distance between failures, RMS jerk, steering reversals and lateral deviation), and a transfer test drives every controller in Colombo without retraining (§6, §7).`
  );
  glance.push(junctionGlance(d, pending));
  glance.push(
    `<b>Reproducible:</b> one seeded command regenerates every table and figure${checks ? `, and ${int(checks.passed)} automated checks pass` : ""} (§9).`
  );
  html += `<div class="glance"><h2>At a glance</h2><ul>${glance.map((g) => `<li>${g}</li>`).join("")}</ul></div>`;

  /* ---------------- 1. Progress against the plan ---------------- */
  html += `<h2>1. Progress against the Milestone 1 plan</h2>
<p>Milestone 1 set weeks 4 to 8 for the core of the project: preprocessing, the GA operators, the headless runner, the baselines, the metrics and the held-out evaluation. These are all done (Table 1). The beam-range ablation has not been run yet, and dynamic traffic stays planned for weeks 9 and 10. The first held-out results also showed a problem that Milestone 1 had listed as a risk, overfitting to the training start, so I added an improved training method aimed at it (§5.4).</p>`;
  const done = "Done";
  html += table(cap("Milestone 1 commitments and their status."), ["Milestone 1 item", "Status", "Evidence"], [
    ["OSM acquisition, cleaning and repair; road-graph analysis", done, "§2, §3; <code>utils/osmImporter.js</code>, <code>tests/test_osm.js</code>"],
    [`Seeded headless runner (${manifest.config.ga.seeds.length} seeds for main runs, ${manifest.config.ablation.seeds.length} for ablations)`, done, "<code>experiments/v3/run.js</code>; repeat runs give identical histories and champions"],
    ["GA: roulette, uniform crossover, Gaussian mutation, elitism; clone-and-mutate comparator", `${done}, plus tournament selection`, `V2: ${v2.config.operators.length} operators × ${v2.config.seeds.length} seeds`],
    ["FSM and PID baselines, grid-tuned on validation poses; random network as lower bound", done, `V1: ${v1.fsmGrid.length} FSM and ${v1.pidGrid.length} PID settings`],
    ["Six metrics; bootstrap CIs, Mann–Whitney U, Cliff's δ", `${done}, plus paired tests and Holm`, "§6, §7"],
    ["Ablations: network size, mutation rate, beam count", done, `V5: ${v5.rows.length} variants × ${v5.config.seeds.length} seeds`],
    ["Ablation: beam range", "Not yet", "Planned for week 9 (§10)"],
    ["Extensions: DAgger, Double DQN, imitate-then-evolve hybrid", done, "V3"],
    ["Procedural curriculum, only if the GA plateaus", "Not needed", "The GA converges within a few generations; its problem is generalisation (§5.4)"],
    ["Dynamic traffic (weeks 9–10)", "Planned", "§10"],
    ["<i>New:</i> generalisation-aware GA (GA-G) and a cross-city transfer test", v7 ? done : "Running", "V7, V9"],
  ]);
  const fsmValSec = v1.summary[ARM.fsm].meanSeconds;
  html += `<p>Some settings changed after Milestone 1. Each change is deliberate and applies to every controller alike (Table 2).</p>`;
  html += table(cap("Changes since Milestone 1."), ["Setting", "Milestone 1", "Now", "Reason"], [
    ["Episode length", "1,200 frames (20 s)", `${manifest.caps.trainingSeconds} s training, ${manifest.caps.evalSeconds} s evaluation`, `At 20 s most runs would end on the clock, not on a driving error: the tuned FSM's validation runs last ${int(fsmValSec)} s on average.`],
    ["Validation / test poses", "10 / 20", `${nVal} / ${nTest}`, "Narrower intervals; same seeded drawing rule."],
    ["Multiple comparisons", "No correction", "Holm, over all pairs and over two primary comparisons", "Twelve or more controllers are compared."],
    ["Road-border segments", "33,487", int(v0.borders.segments), `Same road graph; bridges now get their own level and borders are cut into 500 m cells for incremental loading. Total border length is unchanged (${fix(v0.borders.km, 2)} km).`],
    ["Termination rules", "Collision, stall, reversing, oscillation", "The same, plus <i>lost</i> (no new ground for 20 s)", "Stops cars that circle; the 20 s cap did this before."],
    ["Lateral deviation", "Mean distance and share outside the corridor", "Mean distance only", "Leaving the corridor is a collision, so the share outside is zero by construction (it is still recorded)."],
  ]);

  /* ---------------- 2. Data and preprocessing ---------------- */
  html += `<h2>2. Data and preprocessing (complete)</h2>
<h3>2.1 Sources</h3>
<p>The road network is an OpenStreetMap (OSM) extract of ${esc(v0.name)}, Gampaha District, within ${fix(v0.radiusM / 1000)} km of the town centre, fetched once through the Overpass API on ${new Date(v0.fetchedAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })} and bundled as a script, so the simulator works from a double-clicked <code>index.html</code>. A Colombo Fort extract is bundled for the transfer test, and any other place can be loaded live. The data is © OpenStreetMap contributors under the Open Database Licence. The second source is synthetic: each car's ${cfg.sensors.rays} range readings, generated by ray casting against the road borders at every frame.</p>`;
  html += `<h3>2.2 Pipeline</h3>`;
  html += preprocessingSection(d, { cap, fig, pending, nextTab, nextFig });
  html += `<h3>2.3 Splits</h3>
<p>Training, validation and test data are start poses on the road network, drawn with fixed seeds and kept apart (Table ${tabN + 1}). Held-out poses sit on two-way through roads with at least 2 km of drivable road ahead, at least 250 m from the training start and 150 m from each other (${int(v0.poses.candidates)} candidate nodes).</p>`;
  const v7pool = v7 && v7.pool;
  html += table(cap("Data splits."), ["Split", "Size", "Used for"], [
    ["Training start", "1 pose", `Milestone 1 training: every generation starts on ${esc(v0.trainingStart.name)} (${esc(v0.trainingStart.highway)})`],
    ["Training pool (GA-G)", v7pool ? `${int(v7pool.after)} nodes` : pending("training pool size"), "GA-G training starts: pool nodes at least 250 m from every validation and test pose"],
    ["Validation", `${nVal} poses`, "Tuning the FSM and PID grids; choosing GA-G champions"],
    ["Test", `${nTest} poses`, "The held-out comparison, run once per controller"],
    ["Transfer (Colombo)", v9 ? `${v9.poses?.length ?? v9.config?.testPoses?.length ?? nTest} poses` : pending("Colombo poses"), "Driving in a city none of the controllers has seen"],
  ]);

  /* ---------------- 3. EDA ---------------- */
  html += `<h2>3. Exploratory data analysis</h2>`;
  html += edaSection(d, { cap, fig, pending, nextTab, nextFig });

  /* ---------------- 4. Architecture ---------------- */
  html += `<h2>4. System architecture</h2>
<p>Figure ${figN + 1} shows the system. The same JavaScript sources run in the browser app and, unchanged, in a headless Node runner (<code>tests/headless.js</code> loads them into a sandbox with a seeded random generator), so every number in this document comes from the code the demo shows. There is no build step and no machine-learning framework: the network, the GA, DAgger (backpropagation with Adam), the Double DQN, the geometry and the renderer are all written for this project.</p>`;
  html += fig("fig_v3_system.svg", "System architecture. The data pipeline builds the world once per load; every frame, each car senses, decides, moves and is scored; learners turn the scores into new controllers; the headless runner evaluates them on held-out poses. Counts and sizes are read from the code and V0.");
  html += table(cap("Size of each part, in lines of source (counted by the build)."), ["Part", "Main files", { label: "Lines", num: true }], [
    ["Data pipeline", "<code>utils/</code> (OSM import, geometry, spatial index, Dijkstra), <code>tools/</code>", int(loc.data)],
    ["Simulation", "<code>simulation/</code> world, vehicle, LiDAR, driving task", int(loc.simulation)],
    ["Learning and baselines", "<code>simulation/brainModel.js</code>, <code>simulation/learning/</code>, baselines, autopilot", int(loc.learning)],
    ["Evaluation", "<code>experiments/v3/</code>, statistics, figures, headless loader", int(loc.evaluation)],
    ["Browser app", "<code>index.html</code>, <code>core/</code>, <code>ui/</code>, <code>style.css</code>", int(loc.app)],
    ["Tests", "<code>tests/</code>", int(loc.tests)],
  ]);

  /* ---------------- 5. Methods ---------------- */
  html += `<h2>5. Methods implemented: baselines and improved method</h2>
<h3>5.1 Sensing, control and the vehicle</h3>
<p>Each car reads ${cfg.sensors.rays} beams fanned over ${cfg.sensors.spreadDeg}° and ${cfg.sensors.rangeM} m long; a beam returns 1 − <i>t</i> for the nearest border hit at fraction <i>t</i> of its length, or 0. The controller is a fully connected ${cfg.sensors.rays}-${hidden}-4 multilayer perceptron (${params} weights and biases) of logistic units thresholded at 0.5, so each output is on or off: forward, left, right, reverse. Left and right together cancel and forward overrides reverse. The kinematic car turns 2.5° per frame while moving, and each road's speed limit (the OSM <code>maxspeed</code> tag, otherwise a Sri Lankan default for the road class) caps its speed. A run ends on a collision, a stall, sustained reversing, speed oscillation, 20 s without new ground, or the time cap.</p>
<h3>5.2 Baselines</h3>
<p>All baselines use the same five readings and the same four actuators, except the autopilot, which is a privileged reference with access to the map.</p>`;
  const tf = v1.tuned.fsm.params;
  const tp = v1.tuned.pid.params;
  html += table(cap(`Baselines. FSM and PID were tuned by grid search on the ${nVal} validation poses (highest mean progress).`), ["Baseline", "Rule", "Setting chosen", { label: "Validation (m)", num: true }], [
    ["Random network", "Untrained network of the same shape (5 seeds)", "–", int(v1.summary[ARM.random].progress.mean)],
    ["Finite-state machine (FSM)", "Steer toward the freer side; brake when the front beams are blocked", `${v1.fsmGrid.length} settings → block ${tf.fsmBlock}, brake ${tf.fsmBrake}, asymmetry ${tf.fsmAsymmetry}`, int(v1.tuned.fsm.valMean)],
    ["PID-style steering", "Steer on the left–right imbalance through a dead-band", `${v1.pidGrid.length} settings → K<sub>p</sub> ${tp.pidKp}, dead-band ${tp.pidDeadband}, brake ${tp.pidBrake}`, int(v1.tuned.pid.valMean)],
    ["Autopilot (privileged)", "Pure pursuit along the shortest route; reads the map", "–", int(v1.summary[ARM.auto].progress.mean)],
  ]);
  const evo = v2.config.evo;
  html += `<h3>5.3 Core method: the Milestone 1 genetic algorithm</h3>
<p>Each generation, ${evo.population} cars start from the training pose. Fitness is the furthest progress along the road network in metres: the car is projected onto the nearest centreline segment and scored by interpolating the Dijkstra distances of that segment's ends from the start node. The GA keeps ${evo.eliteCount} elites, chooses parents by roulette wheel, applies uniform crossover with probability ${evo.crossoverRate} and Gaussian mutation to each weight with probability ${evo.mutationRate} (σ = ${evo.mutationSigma}, raised when progress stalls). Tournament selection (size ${evo.tournamentSize}) and the earlier clone-and-mutate scheme are comparators. Each run lasts ${v2.config.generations} generations with ${v2.config.trainingSeconds} s per car (V2).</p>`;
  html += `<h3>5.4 Diagnosis and the improved method (GA-G)</h3>
<p><b>Diagnosis.</b> The GA converges fast, but to the wrong thing. Across the five seeds the champions reach ${int(trainBest)} m from the training start, close to the most a car can drive in ${v2.config.trainingSeconds} s under the speed limits, yet the same champions average ${int(gaVal)} m on the validation poses. They have learned one road rather than how to drive. The ablations agree: a network with no hidden layer (${rows5.h0.parameters} parameters) reaches ${int(rows5.h0.valMean.mean)} m on validation against ${int(rows5.default.valMean.mean)} m for the ${rows5.default.parameters}-parameter default, and a smaller mutation step (σ 0.1) ${int(rows5.s01.valMean.mean)} m: less capacity to memorise, better transfer (V5). Milestone 1 listed this risk and planned to expose it with held-out poses; it now needs a fix.</p>`;
  html += improvedMethodText(d, { cap, fig, pending, nextTab, nextFig });
  html += `<h3>5.5 Extensions</h3>
<p>Three further learners are implemented without any framework. DAgger imitates the tuned FSM with backpropagation, Adam and binary cross-entropy (validation accuracy ${pct(v3.summary.dagger.valAccuracy.mean, 1)} on the teacher's actions). The hybrid starts the GA from the DAgger student. A Double DQN with experience replay learns online; in ${int(v3.config.dqn.frames)} frames its mean progress per run rose from ${fix(v3.summary.dqn.first100Metres.mean)} m (first 100 runs) to ${fix(v3.summary.dqn.last100Metres.mean)} m (last 100). These stay comparators, not the core.</p>`;

  /* ---------------- 6. Protocol ---------------- */
  html += `<h2>6. Evaluation protocol</h2>
<p>Every controller drives the same ${nTest} test poses for at most ${manifest.caps.evalSeconds} s. Learned controllers are trained with seeds ${manifest.config.ga.seeds.join(", ")} (Double DQN ${manifest.config.dqn.seeds.join(", ")}); for each pose I average over the seeds, so a controller contributes one number per pose. Intervals are 95% bootstrap intervals over poses (${int(manifest.config.bootstrapIterations)} resamples). Because all controllers drive the same poses, the primary comparisons are paired: the Wilcoxon signed-rank test on per-pose differences, a paired bootstrap interval for the mean difference, and Cliff's δ as the effect size, with Holm's correction over the two primary comparisons (GA-G against the Milestone 1 GA and against the tuned FSM), fixed before GA-G was run on the test poses. Mann–Whitney U tests with Holm's correction over all pairs are reported as well. The test poses were used once per controller; GA-G was designed and selected on training and validation evidence only.</p>`;
  html += table(cap("Metrics (Milestone 1), per episode, then averaged over seeds and poses."), ["Metric", "Definition", "Unit"], [
    ["Route progress (primary)", "Furthest distance along the road network from the start", "m"],
    ["Collision rate", "Share of episodes that end in border contact", "%"],
    ["Mean distance between failures", "Distance driven per collision (total distance ÷ collisions)", "m"],
    ["RMS jerk", "Root mean square of the per-frame change in acceleration", "m/s³"],
    ["Steering reversal rate", "Left–right switches of the steering command per 1,000 frames", "1/1,000 frames"],
    ["Lateral deviation", "Mean distance of the car's centre from the road centreline", "m"],
  ]);

  /* ---------------- 7. Results ---------------- */
  html += `<h2>7. Results to date</h2>`;
  html += resultsSection(d, { cap, fig, pending, prog, progCI, improved, nextTab, nextFig });

  /* ---------------- 8. Failure modes ---------------- */
  html += `<h2>8. Failure modes</h2>`;
  html += failureSection(d, { cap, fig, pending, improved, nextTab, nextFig });

  /* ---------------- 9. Reproducibility ---------------- */
  html += `<h2>9. Reproducibility and engineering quality</h2>
<p>One command runs the whole protocol from fixed seeds and rewrites every result file; the figures and this document are rebuilt from those files. Training jobs run in separate processes seeded by the job alone, so the results do not depend on the number of parallel jobs. Re-running a GA seed reproduces its fitness history and champion exactly, and the headless runner executes the browser's own sources.</p>`;
  html += table(cap("Reproducing the results."), ["Step", "Command"], [
    ["Tests", "<code>node tests/selfcheck.js</code>"],
    ["All experiments (V0–V9)", "<code>node experiments/v3/run.js</code> (add <code>--smoke</code> for a quick check)"],
    ["Exploratory analysis", "<code>node experiments/v3/eda.js</code>"],
    ["Figures", "<code>node experiments/v3/makeFigures.js</code>"],
    ["This document", "<code>node report/checkpoint/build.js</code>"],
  ]);
  const h = manifest.host || {};
  html += `<p>Environment: Node.js ${esc(manifest.node)} with no packages installed; ${esc(h.cpuModel || "CPU")} with ${h.cpus || "?"} cores and ${h.memoryGB || "?"} GB of memory, CPU only. The main protocol (V0–V6) took ${fix(manifest.totalCpuSeconds / 3600, 1)} CPU-hours${v7?.meta?.cpuSeconds ? `, and GA-G with its ablation ${fix(v7.meta.cpuSeconds / 3600, 1)} more` : ""}.${checks ? ` The test suite (${int(checks.passed + checks.failed)} checks: geometry, OSM import, network gradients, routing, vehicle rules and every learning mode) passed ${int(checks.passed)} of them on ${esc(checks.date)}${checks.failed ? `; the ${checks.failed === 1 ? "failure was" : "failures were"} ${esc(checks.note || "")}` : ""}.` : ""}</p>`;

  /* ---------------- 10. Risks and next steps ---------------- */
  html += `<h2>10. Risks, limitations and next steps</h2>`;
  html += table(cap("Milestone 1 risks, revisited."), ["Risk", "What happened", "Status"], [
    ["GA fails to converge", `It converges within a few generations (champions reach ${int(trainBest)} m in training)`, "Retired"],
    ["Defects in the OSM graph", "Near-miss joins repaired, small components dropped, poses only on reachable two-way roads (§2)", "Retired"],
    ["Computational load", `Spatial grids for borders and segments; the full protocol needs ${fix(manifest.totalCpuSeconds / 3600, 1)} CPU-hours on a laptop`, "Retired"],
    ["Overfitting to the training start", "Confirmed (§5.4); GA-G addresses it", v7 ? "Mitigated, see §7" : "Being mitigated"],
    ["Dynamic traffic overruns the schedule", "Not started, as planned", "Open"],
  ]);
  html += `<p><b>Limitations.</b> Actuation is binary, so jerk comes in spikes when the pedals switch and is comparable only between controllers of this simulator. The road is a uniform 10 m corridor without lanes, signals or other vehicles, and the sensor is noise-free. Training uses one city. Results hold for this simulator only.</p>
<p><b>Plan to the final submission (weeks 9 to 12).</b> Week 9: the beam-range ablation and a seed-sensitivity check for GA-G. Weeks 9 and 10: dynamic traffic (seeded dummy vehicles, identical for every controller), descoped to a single-lane version if time is short, with no multi-agent claims otherwise. Weeks 11 and 12: the final report (with the reproducibility checklist) and the demonstration video.</p>`;

  /* ---------------- References ---------------- */
  html += `<h2>References</h2><ol class="note">
<li>M. Haklay and P. Weber, "OpenStreetMap: User-generated street maps," <i>IEEE Pervasive Computing</i>, vol. 7, no. 4, pp. 12–18, 2008.</li>
<li>J. H. Holland, <i>Adaptation in Natural and Artificial Systems</i>. University of Michigan Press, 1975.</li>
<li>K. O. Stanley, J. Clune, J. Lehman and R. Miikkulainen, "Designing neural networks through neuroevolution," <i>Nature Machine Intelligence</i>, vol. 1, pp. 24–35, 2019.</li>
<li>J. Tobin et al., "Domain randomization for transferring deep neural networks from simulation to the real world," in <i>Proc. IEEE/RSJ IROS</i>, 2017.</li>
<li>K. Cobbe, O. Klimov, C. Hesse, T. Kim and J. Schulman, "Quantifying generalization in reinforcement learning," in <i>Proc. ICML</i>, 2019.</li>
<li>S. Ross, G. Gordon and D. Bagnell, "A reduction of imitation learning and structured prediction to no-regret online learning," in <i>Proc. AISTATS</i>, 2011.</li>
<li>H. van Hasselt, A. Guez and D. Silver, "Deep reinforcement learning with double Q-learning," in <i>Proc. AAAI</i>, 2016.</li>
<li>E. W. Dijkstra, "A note on two problems in connexion with graphs," <i>Numerische Mathematik</i>, vol. 1, pp. 269–271, 1959.</li>
<li>D. H. Douglas and T. K. Peucker, "Algorithms for the reduction of the number of points required to represent a digitized line or its caricature," <i>Cartographica</i>, vol. 10, no. 2, pp. 112–122, 1973.</li>
<li>B. Efron and R. J. Tibshirani, <i>An Introduction to the Bootstrap</i>. Chapman &amp; Hall, 1993.</li>
<li>F. Wilcoxon, "Individual comparisons by ranking methods," <i>Biometrics Bulletin</i>, vol. 1, no. 6, pp. 80–83, 1945.</li>
<li>S. Holm, "A simple sequentially rejective multiple test procedure," <i>Scandinavian Journal of Statistics</i>, vol. 6, no. 2, pp. 65–70, 1979.</li>
<li>N. Cliff, "Dominance statistics: Ordinal analyses to answer ordinal questions," <i>Psychological Bulletin</i>, vol. 114, no. 3, pp. 494–509, 1993.</li>
</ol>`;
  return html;
}

/* ------------------------------------------------------------------ *
 * Sections that depend on the newer result files (filled in once the
 * V7 to V9 runs and the EDA have written their JSON)
 * ------------------------------------------------------------------ */
/** A primary comparison row of V4 or V9: { a, b, meanDiff:{mean,lo,hi}, wilcoxon:{p,pHolm}, cliffsDelta:{delta} }. */
const primaryRow = (v, a, b) => (v?.primary || []).find((r) => r.a === a && r.b === b) || null;

/** One sentence on a paired comparison, worded from the numbers. */
function verdict(row, nameA, nameB) {
  if (!row) return "";
  const d = row.meanDiff.mean, p = row.wilcoxon.pHolm;
  const stats = `mean difference ${signed(d)} m ${ci(row.meanDiff, (x) => signed(x))}, Wilcoxon p ${pv(p)} after Holm, Cliff's δ ${delta(row.cliffsDelta.delta)}`;
  if (p < 0.05) return `${nameA} drives ${d > 0 ? "further" : "less far"} than ${nameB} (${stats})`;
  return `the difference between ${nameA} and ${nameB} is not significant (${stats})`;
}

function improvedGlance(d, improved, pending) {
  if (!d.v7 || !improved) return `<b>Improved method (GA-G):</b> ${pending("GA-G held-out result (V7, V4)")}`;
  const s = d.v4.summary[improved];
  const vsGa = primaryRow(d.v4, improved, ARM.ga), vsFsm = primaryRow(d.v4, improved, ARM.fsm);
  if (!vsGa || !vsFsm) return `<b>Improved method (GA-G):</b> ${pending("V4 primary comparisons")}`;
  return `<b>Improved method (GA-G).</b> Training starts are drawn each generation from a pool kept at least ${d.v7.config.excludeM ?? 250} m from every held-out pose, each genome is scored on three starts, and the champion is picked on validation poses. On the test poses GA-G drives ${int(s.progress.mean)} m ${ci(s.progressCI)}: ${verdict(vsGa, "GA-G", "the Milestone 1 GA")}; against the tuned FSM, ${verdict(vsFsm, "GA-G", "the FSM")} (§7).`;
}

function junctionGlance(d, pending) {
  const v10 = d.v10;
  if (!v10) return `<b>Failure analysis:</b> ${pending("junction analysis (v10_failures.json)")}`;
  const R = v10.radiiM[0];
  const ga = v10.arms[ARM.ga]?.junction?.within?.[R];
  const fsm = v10.arms[ARM.fsm]?.junction?.within?.[R];
  if (!ga || !fsm) return `<b>Failure analysis:</b> ${pending("junction shares")}`;
  return `<b>Failure analysis:</b> ${pct(ga.share)} of the Milestone 1 GA's crashes happen within ${R} m of a junction, where only ${pct(v10.baseRate.withinM[R])} of the road is (relative risk ${fix(ga.relativeRisk, 1)} ${ci({ lo: ga.rrLo, hi: ga.rrHi }, (x) => fix(x, 1))}); for the tuned FSM the share is ${pct(fsm.share)}. The GA also steers in bursts of left–right switching (§8).`;
}

function preprocessingSection(d, { cap, pending, nextTab }) {
  if (!d.v8) return `<p>${pending("preprocessing funnel (v8_eda.json)")}</p>`;
  const P = d.v8.preprocessing;
  const par = P.parameters;
  const imp = P.imported;
  const f = P.funnel;
  const raw = P.raw;
  const b = P.borders;
  const net = d.v8.network.kadawatha;
  let html = `<p>Preprocessing runs in my importer (<code>utils/osmImporter.js</code>) every time a map loads, so the bundled extract and a place downloaded live go through the same steps. Table ${nextTab()} follows the ${esc(d.v0.name)} extract through them. A separate script re-runs the import with counters attached and checks that its totals equal the app's (<code>experiments/v3/eda.js</code>; all ${d.v8.checks.v0World.length} checks ${d.v8.checks.allOk ? "pass" : "do not all pass"}).</p>`;
  const row = (stage, param, nodes, segs, km, note) => [stage, param, nodes, segs, km, note];
  const m1 = (x) => (Number.isFinite(x) ? int(x) : "");
  html += table(
    cap(`Preprocessing of the ${esc(d.v0.name)} extract, step by step (nodes are road-graph nodes).`),
    ["Step", "Parameter", { label: "Nodes", num: true }, { label: "Segments", num: true }, { label: "km", num: true }, "Effect"],
    [
      row("Road ways in the extract", `${int(raw.roadWays)} ways`, m1(f[0].nodes), "", fix(f[0].km, 1), `of ${int(raw.ways)} ways (${int(raw.buildingWays)} buildings)`),
      row("Clip to the area", `${par.clipFactor.value} × ${fix(d.v0.radiusM / 1000)} km radius`, m1(f[1].nodes), "", "", `−${int(f[1].removed)} nodes outside`),
      row("Fuse close nodes", `${par.nodeMergeM.value} m, same level only`, m1(f[2].nodes), "", "", `${int(f[2].removed)} fused`),
      row("Split and simplify", `Douglas–Peucker ${par.simplifyM.value} m`, m1(f[3].nodes), m1(f[3].segments), "", `−${int(f[3].removed)} vertices (${pct(f[3].removed / f[2].nodes)})`),
      row("Repair near-miss junctions", `dead end within ${par.nearMissSnapM.value} m`, m1(f[4].nodes), m1(f[4].segments), "", `${int(f[4].joins)} joins (${imp.nearMissJoins.splittingTheOtherRoad} splits, ${imp.nearMissJoins.atAnExistingNode} at a node)`),
      row("Keep the largest component", "by node count", m1(f[5].nodes), m1(f[5].segments), fix(f[5].km, 2), `${imp.components.dropped.components} fragments dropped (${fix(imp.components.dropped.km, 2)} km)`),
      row("Build the collision world", `${par.roadWidthM.value} m envelopes, ${par.geometryCellM.value} m cells`, "", int(b.asBuilt), fix(b.km, 2), "border segments (km of border)"),
    ]
  );
  html += `<p>Attributes are normalised on the way: one-way tags (${int(imp.oneWay.segments)} segments, ${fix(imp.oneWay.km, 1)} km), road class, names and levels (${int(imp.levelsAsMapped["1"]?.segments || 0)} bridge segments). OSM gives a speed limit for ${pct(raw.tagCoverage.maxspeed.share)} of road ways (${pct(net.speedTaggedShare)} of road length); the rest get a Sri Lankan default for their class. Overlapping roads that do not meet, such as the two halves of a dual carriageway, are lifted onto surfaces of their own (${int(imp.liftedSegments)} segments), so a car cannot slip from one to the other. Border segments then sit in a ${fix(par.borderGridPx.value / d.v0.pixelsPerMeter, 1)} m spatial grid, which the LiDAR and the collision test query.</p>`;
  const st = b.steps;
  html += `<p><b>Reconciliation with Milestone 1.</b> Milestone 1 reported ${int(b.milestone1Reported)} border segments. The same envelope union taken once per mapped level gives ${int(st[0].segments)}, so the map and the envelopes are unchanged. Two later changes to the world builder give today's ${int(b.asBuilt)}: lifting overlapping roads adds ${int(st[1].added)}, and building the union per ${par.geometryCellM.value} m cell (so that loading more map only redoes the cells it touches) adds ${int(st[2].added)} cuts. The total border length stays ${fix(b.km, 2)} km.</p>`;
  return html;
}

function edaSection(d, { cap, fig, pending, nextTab, nextFig }) {
  if (!d.v8) return `<p>${pending("EDA (v8_eda.json)")}</p>`;
  const K = d.v8.network.kadawatha;
  const Co = d.v8.network.colombo;
  const kmShare = (net, classes) => classes.reduce((a, c) => a + (net.kmByClass[c]?.km || 0), 0) / Object.values(net.kmByClass).reduce((a, x) => a + x.km, 0);
  const jj = K.junctionToJunctionM;
  const speedMs = 40 / 3.6;
  let html = `<h3>3.1 The road network</h3>
<p>Figure ${nextFig()} compares the training city with the transfer city. ${esc(K.name)} is a residential network: residential roads and lanes make up ${pct(kmShare(K, ["residential", "living_street"]))} of its ${fix(K.roadKm, 1)} km, and ${pct(kmShare(K, ["motorway", "trunk", "primary"]))} is expressway, trunk or primary road. Junctions are close together: the median link between two junctions is ${fix(jj.median, 0)} m (interquartile range ${fix(jj.q1, 0)}–${fix(jj.q3, 0)} m), so at 40 km/h a car reaches a junction about every ${fix(jj.median / speedMs, 0)} s. Roads bend often: at ${pct(K.turnAtDegree2Deg.shareOver15)} of the nodes between junctions the road turns by more than 15°, and at ${pct(K.turnAtDegree2Deg.shareOver45)} by more than 45°. ${pct(K.deadEndShare.ofNodes)} of nodes are dead ends. Three design consequences follow. Junction handling, not straight-line speed, decides how far a controller gets. A wrong turn into one of the many dead ends ends a run, which is why fitness counts progress along the network rather than distance driven. Finally, a controller that sees only 22 m ahead must react to a bend or a junction within about 2 s at 40 km/h.</p>`;
  html += fig(
    "fig_v3_eda_network.svg",
    `The two road networks (V8). ${esc(Co.name)} has more primary and secondary road, ${pct(Co.oneWay.shareOfKm)} of its length one-way (against ${pct(K.oneWay.shareOfKm)}), half the share of dead ends and straighter roads: a real change of road layout for the transfer test.`
  );
  html += `<h3>3.2 The evaluation poses</h3>`;
  const V = d.v8.poses.validation, T = d.v8.poses.test;
  const cor = d.v8.poses.correlations;
  const fsmC = cor["FSM (tuned)"], gaC = cor["GA roulette (Milestone 1)"];
  const feat = [
    ["distToJunctionM", "Road distance to the first junction ahead (m)", (x) => fix(x, 0)],
    ["junctionsWithin500m", "Junctions within 500 m of road distance", (x) => fix(x, 0)],
    ["turningWithin300mDeg", "Total turning in the first 300 m (°)", (x) => fix(x, 0)],
    ["speedLimitKmh", "Speed limit at the start (km/h)", (x) => fix(x, 0)],
    ["roadRank", "Road class rank (0 expressway … 6 lane)", (x) => fix(x, 1)],
  ];
  const rho = (c) => `${c.rho < 0 ? "−" : ""}${Math.abs(c.rho).toFixed(2)}${c.pHolm < 0.05 ? "*" : ""}`;
  html += `<p>Most poses start on residential roads (${T.highway.residential} of ${T.poses} test poses). Table ${nextTab()} describes how difficult each start is and how much that matters. Progress of the tuned FSM falls where junctions are dense; progress of the GA falls on winding roads. The two controllers therefore fail in different places, which a single mean hides and §8 follows up.</p>`;
  html += table(
    cap(`Difficulty of the start poses (medians) and its Spearman correlation with test progress over the ${T.poses} test poses (* Holm-adjusted p &lt; 0.05 over the five features).`),
    ["Feature", { label: "Validation", num: true }, { label: "Test", num: true }, { label: "ρ FSM", num: true }, { label: "ρ GA", num: true }],
    feat.map(([k, label, fm]) => [label, fm(V[k].median), fm(T[k].median), rho(fsmC[k]), rho(gaC[k])])
  );
  const S = d.v8.sensors.arms;
  const fsm = S["FSM (tuned)"], ap = S["Autopilot (privileged)"];
  const steer = fsm.actionShare.left + fsm.actionShare.right;
  html += `<h3>3.3 Sensor and action data</h3>
<p>The five readings are the only input, so I logged them, with the actuators the drivers chose, on the validation poses (every ${d.v8.sensors.sampleEvery}rd frame; Figure ${nextFig()}). The centre beam sees nothing within ${d.cfg.sensors.rangeM} m in ${pct(fsm.beams[2].zeroShare)} of the samples, while the 45° beams almost always see the road edge (mean reading ${fix(fsm.beams[0].mean, 2)} and ${fix(fsm.beams[4].mean, 2)}). Neighbouring side beams are correlated (about ${fix(fsm.beamCorrelation[0][1], 1)}), so the five inputs carry less than five independent signals. The tuned FSM steers in only ${pct(steer, 1)} of the samples, left and right about equally (${pct(fsm.actionShare.left, 1)} and ${pct(fsm.actionShare.right, 1)}). The privileged autopilot coasts with no actuator on in ${pct(ap.combinations.none?.share ?? 0)} of the samples and presses forward in ${pct(ap.actionShare.forward)}.</p>
<p>Two consequences matter for the methods. First, the steering labels are heavily imbalanced: an imitation learner that never steers already agrees with the FSM in about ${pct(1 - steer)} of frames, so the DAgger accuracy in §5.5 has to be read against that, and the final report will add per-class recall. Second, the useful steering signal comes from the side beams, where readings and actions co-vary (point-biserial correlation of steering left with the centre beam ${fix(fsm.pointBiserial.left[2], 2)}, with the right-forward beam ${fix(fsm.pointBiserial.left[3], 2)}), which is consistent with the FSM's rule of turning away from the nearer edge.</p>`;
  html += fig(
    "fig_v3_eda_sensors.svg",
    "Sensor and action data on the validation poses (V8). Left: distribution of each beam's reading (darker is more frequent). Centre: correlation between beams. Right: how often each actuator is on for the tuned FSM, the privileged autopilot and an untrained network."
  );
  return html;
}

/** V7 runs of one arm (by id), and the arm's settings. */
const v7Arm = (v7, id) => ({ cfg: v7.config.arms.find((a) => a.id === id), runs: v7.runs.filter((r) => r.arm === id) });
/** A run's exported champion's mean progress on the validation poses. */
const champVal = (r) => r.valMean ?? r.champion?.valMean ?? r.selected?.valMean ?? null;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

function improvedMethodText(d, { cap, pending, nextTab }) {
  const v7 = d.v7;
  if (!v7) return `<p><b>GA-G.</b> ${pending("GA-G design (V7)")}</p>`;
  const c = v7.config;
  const pool = v7.runs[0]?.pool;
  const audit = v7.runs.map((r) => r.audit?.nearestTestM).filter(Number.isFinite);
  const auditVal = v7.runs.map((r) => r.audit?.nearestValM).filter(Number.isFinite);
  let html = `<p><b>GA-G.</b> The improved method changes three things, each aimed at the diagnosis; everything else is the Milestone 1 GA.</p>
<ol>
<li><b>Random training starts, kept away from the held-out poses.</b> Every generation starts from a new pose drawn from a training pool: the app's start candidates minus every node within ${c.excludeM ?? 250} m of a validation or test pose (${pool ? `${int(pool.after)} of ${int(pool.before)} nodes remain` : pending("pool size")}). The app's own "new start each generation" option could not be used as it was, because its pool contains most of the held-out poses: training there would have leaked test data into training. Over all GA-G training runs the closest training start lay ${audit.length ? fix(Math.min(...audit), 0) : "–"} m from a test pose and ${auditVal.length ? fix(Math.min(...auditVal), 0) : "–"} m from a validation pose.</li>
<li><b>Several starts per genome.</b> Each genome also drives K − 1 further starts per generation, drawn from the same pool and shared by the whole generation; its fitness is the mean progress. With K = 3 one lucky or unlucky start no longer decides selection.</li>
<li><b>Champion chosen on validation.</b> Every ${c.vsEvery ?? 5} generations, and at the last, the ${c.vsTop ?? 5} genomes with the highest training fitness drive the ${d.v0.poses.val.length} validation poses, and the best on validation becomes the champion. The Milestone 1 rule ("replace the champion when a generation beats it by 1%") compares fitness across generations, which means nothing once every generation starts somewhere else; for the same reason σ stays fixed.</li>
</ol>`;
  const rows = c.arms.map((a) => {
    const { runs } = v7Arm(v7, a.id);
    return [a.id === "DR+K3+VS" ? `<b>${esc(a.name)}</b>` : esc(a.name), a.k > 1 ? `K = ${a.k}` : "1", a.vs ? "yes" : "no", String(a.generations ?? c.generations), int(mean(runs.map(champVal).filter(Number.isFinite)))];
  });
  html += `<p>To see which change matters, each was also run on its own (Table ${nextTab()}); a 90-generation arm without K = 3 drives as many car-episodes as K = 3 in 30 generations, so it separates the effect of K from the effect of compute. Every arm uses seeds ${c.seeds.join(", ")}, ${c.population} cars and ${c.trainingSeconds ?? d.v2.config.trainingSeconds} s per car.</p>`;
  html += table(cap("GA-G and its components (V7). Validation is the mean over seeds of each exported champion's progress on the validation poses."), ["Arm", "Starts per genome", "Champion on validation", "Generations", { label: "Validation (m)", num: true }], [
    ["GA, Milestone 1 (fixed start)", "1 (same start)", "no", String(d.v2.config.generations), int(d.v2.summary.roulette.valMean.mean)],
    ...rows,
  ]);
  return html;
}

function resultsSection(d, { cap, fig, pending, nextTab, nextFig, improved }) {
  const v4 = d.v4;
  const S = v4.summary;
  let html = `<h3>7.1 Held-out test, ${esc(d.v0.name)}</h3>`;
  const m = (s, k, f = (x) => fix(x, 1)) => (s?.[k] && Number.isFinite(s[k].mean) ? f(s[k].mean) : "–");
  const row = (arm, label, hl) => {
    const s = S[arm];
    if (!s) return null;
    return {
      hl,
      cells: [label, `${int(s.progress.mean)} <span class="note">${ci(s.progressCI)}</span>`, pct(s.collisionRate), s.mdbf ? int(s.mdbf.metres) : "–", m(s, "rmsJerk", (x) => fix(x, 0)), m(s, "steerReversalsPer1000", (x) => fix(x, 0)), m(s, "meanAbsLateralM", (x) => fix(x, 2)), fix(s.meanSpeedKmh, 1)],
    };
  };
  const v7names = d.v7 ? d.v7.config.arms.map((a) => a.name) : [];
  const groups = [
    ["Reference (reads the map)", [[ARM.auto, "Autopilot (privileged)"]]],
    ["Rule-based baselines", [[ARM.fsm, "FSM, tuned"], [ARM.pid, "PID, tuned"], [ARM.fsm21, "FSM, v2.1 settings"], [ARM.pid21, "PID, v2.1 settings"]]],
    ["Milestone 1 core: genetic algorithm", [[ARM.ga, "GA, roulette (Milestone 1)"], [ARM.tournament, "GA, tournament"], [ARM.clone, "GA, clone-and-mutate (v2.1)"]]],
    ["Improved method and its components (V7)", v7names.map((n) => [n, n])],
    ["Extensions", [[ARM.dagger, "DAgger (FSM teacher)"], [ARM.hybrid, "Hybrid DAgger → GA"], [ARM.dqn, "Double DQN"]]],
    ["Lower bound", [[ARM.random, "Random network"]]],
  ];
  const rows = [];
  for (const [g, arms] of groups) {
    const rs = arms.map(([a, l]) => row(a, l, a === improved)).filter(Boolean);
    if (rs.length) rows.push({ group: g }, ...rs);
  }
  html += `<p>Table ${nextTab()} gives every controller's result on the ${d.v0.poses.test.length} test poses: route progress with its 95% interval and the other five Milestone 1 metrics. ${
    v4.reproduction ? `Re-running the evaluation reproduced all ${int(v4.reproduction.records.compared)} stored episodes of the earlier run exactly (${int(v4.reproduction.records.identical)} identical), so the older rows did not move.` : ""
  }</p>`;
  html += table(
    cap(`Held-out test results (${d.v0.poses.test.length} poses, ${v4.config.maxSeconds} s each; learned controllers averaged over their seeds at each pose). Progress in m [95% CI]; MDBF = mean distance between failures (m); jerk in m/s³; steering reversals per 1,000 frames; lateral = mean distance from the centreline (m).`),
    ["Controller", { label: "Progress", num: true }, { label: "Collisions", num: true }, { label: "MDBF", num: true }, { label: "Jerk", num: true }, { label: "Reversals", num: true }, { label: "Lateral", num: true }, { label: "km/h", num: true }],
    rows
  );
  // Primary comparisons
  const vsGa = improved && primaryRow(v4, improved, ARM.ga);
  const vsFsm = improved && primaryRow(v4, improved, ARM.fsm);
  html += `<h3>7.2 Primary comparisons</h3>`;
  if (!vsGa || !vsFsm) {
    html += `<p>${pending("V4 primary comparisons")}</p>`;
  } else {
    html += `<p>The two comparisons fixed in advance answer the project's question directly. Against the Milestone 1 GA, ${verdict(vsGa, "GA-G", "the Milestone 1 GA")}. Against the tuned FSM, ${verdict(vsFsm, "GA-G", "the FSM")}.</p>`;
    html += table(cap("Pre-registered comparisons on the test poses (paired by pose; Holm over the two)."), ["Comparison", { label: "Mean difference (m)", num: true }, { label: "Wilcoxon p (Holm)", num: true }, { label: "Cliff's δ", num: true }], [
      ["GA-G − GA (Milestone 1)", `${signed(vsGa.meanDiff.mean)} ${ci(vsGa.meanDiff, (x) => signed(x))}`, pv(vsGa.wilcoxon.pHolm), delta(vsGa.cliffsDelta.delta)],
      ["GA-G − FSM (tuned)", `${signed(vsFsm.meanDiff.mean)} ${ci(vsFsm.meanDiff, (x) => signed(x))}`, pv(vsFsm.wilcoxon.pHolm), delta(vsFsm.cliffsDelta.delta)],
    ]);
  }
  html += fig("fig_v3_generalisation.svg", "Validation and test progress per controller. The dashed line is what the Milestone 1 GA reaches from its own training start: the gap between that line and its held-out results is the overfitting GA-G targets.");
  // Transfer
  html += `<h3>7.3 Transfer to Colombo Fort</h3>`;
  const v9 = d.v9;
  if (!v9) {
    html += `<p>${pending("transfer results (v9_transfer.json)")}</p>`;
  } else {
    const T = v9.summary;
    const arms = [[ARM.auto, "Autopilot (privileged)"], [ARM.fsm, "FSM, tuned"], [ARM.pid, "PID, tuned"], [ARM.ga, "GA (Milestone 1)"], [improved, "GA-G (improved)"], [ARM.dagger, "DAgger"], [ARM.hybrid, "Hybrid"], [ARM.random, "Random network"]].filter(([a]) => a && T[a] && S[a]);
    const tGa = primaryRow(v9, improved, ARM.ga), tFsm = primaryRow(v9, improved, ARM.fsm);
    html += `<p>None of the controllers was trained or tuned in Colombo. Table ${nextTab()} sets each controller's Colombo result next to its ${esc(d.v0.name)} result. ${tGa ? `In Colombo, ${verdict(tGa, "GA-G", "the Milestone 1 GA")}${tFsm ? `; against the FSM, ${verdict(tFsm, "GA-G", "the FSM")}` : ""}.` : ""}</p>`;
    html += table(cap(`Transfer test: the same controllers on ${v9.poses?.length ?? 40} seeded poses in Colombo Fort, ${v9.config?.maxSeconds ?? 180} s each. Progress in m [95% CI].`), ["Controller", { label: esc(d.v0.name), num: true }, { label: "Colombo Fort", num: true }, { label: "Collisions (Colombo)", num: true }], arms.map(([a, l]) => ({ hl: a === improved, cells: [l, int(S[a].progress.mean), `${int(T[a].progress.mean)} <span class="note">${ci(T[a].progressCI)}</span>`, pct(T[a].collisionRate)] })));
  }
  return html;
}

function failureSection(d, { cap, fig, pending, nextTab, nextFig, improved }) {
  const v10 = d.v10;
  if (!v10) return `<p>${pending("failure analysis (v10_failures.json)")}</p>`;
  const S = d.v4.summary;
  const R = v10.radiiM[0], R2 = v10.radiiM[1];
  const base = v10.baseRate.withinM;
  const ga = v10.arms[ARM.ga], fsm = v10.arms[ARM.fsm], gg = improved && v10.arms[improved];
  let html = `<p>Milestone 1 promised failure modes by termination cause, with examples at junctions. Collisions dominate for every learned controller (Table ${nextTab()}), so the question is where they happen. I measured the distance from each crash to the nearest junction and compared it with the same distance for points every 5 m along every road (${int(v10.baseRate.points)} points): ${pct(base[R])} of the road length lies within ${R} m of a junction and ${pct(base[R2])} within ${R2} m. If crashes were spread like road, those would also be the shares of crashes near junctions.</p>`;
  const armsOrder = [[ARM.ga, "GA (Milestone 1)"], [improved, "GA-G (improved)"], [ARM.tournament, "GA, tournament"], [ARM.dagger, "DAgger"], [ARM.hybrid, "Hybrid"], [ARM.fsm, "FSM, tuned"], [ARM.pid, "PID, tuned"], [ARM.dqn, "Double DQN"]].filter(([a]) => a && v10.arms[a]);
  html += table(
    cap(`How held-out runs end and where they crash (V10). Near a junction = within ${R} m; relative risk = that share ÷ the share of road length within ${R} m (${pct(base[R])}); 95% intervals resample test poses.`),
    ["Controller", { label: "Episodes", num: true }, { label: "Collision", num: true }, { label: "Stall / reverse", num: true }, { label: `Crashes near a junction`, num: true }, { label: "Relative risk", num: true }, { label: "Reversals /1,000", num: true }],
    armsOrder.map(([a, l]) => {
      const e = v10.arms[a];
      const w = e.junction?.within?.[R];
      const n = e.episodes;
      const stuck = ["stall", "reverse", "oscillation", "lost"].reduce((t, k) => t + (e.causes[k] || 0), 0);
      return {
        hl: a === improved,
        cells: [l, int(n), pct((e.causes.collision || 0) / n), pct(stuck / n), w ? `${pct(w.share)} <span class="note">${ci({ lo: w.lo * 100, hi: w.hi * 100 }, (x) => fix(x, 0))}</span>` : "–", w ? `${fix(w.relativeRisk, 1)} <span class="note">${ci({ lo: w.rrLo, hi: w.rrHi }, (x) => fix(x, 1))}</span>` : "–", S[a]?.steerReversalsPer1000 ? fix(S[a].steerReversalsPer1000.mean, 0) : "–"],
      };
    })
  );
  const gaW = ga?.junction?.within?.[R], fsmW = fsm?.junction?.within?.[R], ggW = gg?.junction?.within?.[R];
  html += `<p>${gaW ? `The Milestone 1 GA crashes near junctions ${fix(gaW.relativeRisk, 1)} times as often as road length alone would predict` : ""}${fsmW ? `, the tuned FSM ${fix(fsmW.relativeRisk, 1)} times` : ""}${ggW ? ` and GA-G ${fix(ggW.relativeRisk, 1)} times` : ""}. Junctions are where the road geometry the five beams see changes abruptly: a side beam suddenly reads nothing, and a controller that steers away from the nearer edge turns into the gap or hits the corner. The steering-reversal rate shows the second failure mode: the GA flips between left and right ${S[ARM.ga]?.steerReversalsPer1000 ? fix(S[ARM.ga].steerReversalsPer1000.mean, 0) : "many"} times per 1,000 frames against ${S[ARM.fsm]?.steerReversalsPer1000 ? fix(S[ARM.fsm].steerReversalsPer1000.mean, 0) : "few"} for the FSM. It keeps the car between the edges by oscillating, which works on the straight road it was trained on and fails when a bend or a junction needs a sustained turn. Figure ${nextFig()} shows where the crashes fall.</p>`;
  html += fig("fig_v3_crashes.svg", `Crash locations on the ${esc(d.v0.name)} network for the Milestone 1 GA, GA-G and the tuned FSM (all seeds and test poses).`);
  return html;
}

module.exports = { buildBody, ARM, SHORT, findImproved, table, esc, int, fix, pct, ci, pv, signed, delta };
