/**
 * content.js — the text of the Milestone 2 Technical Checkpoint (at most four
 * pages), one section per item the Student Guide lists for Milestone 2:
 * data preprocessing, exploratory data analysis, baseline and improved method,
 * system architecture, and the code and system links.
 *
 * buildBody(data, { figure, pending }) returns the HTML body. Every number is
 * read from `data` (result files, defaults and source tree; see build.js);
 * nothing numeric is typed here except what Milestone 1 itself said.
 */

/* ---------------- Formatting ---------------- */
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const int = (v) => (Number.isFinite(v) ? Math.round(v).toLocaleString("en-GB") : "–");
const fix = (v, d = 1) => (Number.isFinite(v) ? v.toLocaleString("en-GB", { minimumFractionDigits: d, maximumFractionDigits: d }) : "–");
const pct = (v, d = 0) => (Number.isFinite(v) ? `${(100 * v).toFixed(d)}%` : "–");
const ci = (c, f = int) => (c && Number.isFinite(c.lo) ? `[${f(c.lo)}, ${f(c.hi)}]` : "");
const pv = (p) => (!Number.isFinite(p) ? "–" : p < 0.001 ? "&lt; 0.001" : p.toFixed(3));
const signed = (v, f = int) => (Number.isFinite(v) ? `${v > 0 ? "+" : v < 0 ? "−" : ""}${f(Math.abs(v))}` : "–");
const delta = (d) => (Number.isFinite(d) ? `${d < 0 ? "−" : ""}${Math.abs(d).toFixed(2)}` : "–");
const rho = (c) => `${c.rho < 0 ? "−" : ""}${Math.abs(c.rho).toFixed(2)}`;
const host = (u) => u.replace(/^https?:\/\//, "").replace(/\/$/, "");
const link = (u, text = host(u)) => `<a href="${u}">${esc(text)}</a>`;

/** A data table: head = [label | {label, num}], rows = [[cell…] | {cells, hl}]. */
function table(caption, head, rows) {
  const th = head.map((h) => (typeof h === "string" ? `<th>${h}</th>` : `<th class="${h.num ? "num" : ""}">${h.label}</th>`)).join("");
  const numCols = head.map((h) => typeof h !== "string" && h.num);
  const body = rows
    .map((r) => {
      const cells = Array.isArray(r) ? r : r.cells;
      const cls = !Array.isArray(r) && r.hl ? ` class="hl"` : "";
      return `<tr${cls}>${cells.map((c, i) => `<td${numCols[i] ? ' class="num"' : ""}>${c}</td>`).join("")}</tr>`;
    })
    .join("");
  return `<table class="data"><caption>${caption}</caption><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table>`;
}

/* ---------------- Controllers (V4 labels) ---------------- */
const ARM = {
  ga: "GA roulette (Milestone 1)",
  dagger: "DAgger (FSM teacher)",
  dqn: "Double DQN",
  fsm: "FSM (tuned)",
  pid: "PID (tuned)",
  random: "Random network",
  auto: "Autopilot (privileged)",
};
/** The improved method's label in a summary, whatever its exact wording. */
const findImproved = (summary) => Object.keys(summary || {}).find((k) => /GA-G/i.test(k)) || null;
/** A pre-registered comparison of V4 or V9. */
const primaryRow = (v, a, b) => (v?.primary || []).find((r) => r.a === a && r.b === b) || null;

/** The statistics of a paired comparison, and whether it is significant after Holm. */
const stats = (row) => `${signed(row.meanDiff.mean)} m ${ci(row.meanDiff, (x) => signed(x))}, Wilcoxon p ${pv(row.wilcoxon.pHolm)} after Holm, Cliff's δ ${delta(row.cliffsDelta.delta)}`;
const significant = (row) => row.wilcoxon.pHolm < 0.05;

/* ---------------- The document ---------------- */
function buildBody(d, { figure, pending }) {
  const { meta, cfg, v0, v1, v2, v3, v4, v7, v8, v9, v10, manifest, checks } = d;
  for (const [name, v] of Object.entries({ v7, v8, v9, v10 })) if (!v) return `<p>${pending(`${name} results`)}</p>`;
  let figN = 0, tabN = 0;
  const fig = (name, caption, width = 100) => {
    const svg = figure(name);
    return `<figure style="width:${width}%;margin-left:auto;margin-right:auto">${svg || pending(`figure ${name}`)}<figcaption><b>Figure ${++figN}.</b> ${caption}</figcaption></figure>`;
  };
  const cap = (text) => `<b>Table ${++tabN}.</b> ${text}`;

  const S = v4.summary, T = v9.summary;
  const improved = findImproved(S);
  const P = v8.preprocessing, imp = P.imported, f = P.funnel, par = P.parameters;
  const K = v8.network.kadawatha, Co = v8.network.colombo;
  const fsmS = v8.sensors.arms["FSM (tuned)"];
  const steer = fsmS.actionShare.left + fsmS.actionShare.right;
  const cor = v8.poses.correlations;
  const nVal = v0.poses.val.length, nTest = v0.poses.test.length;
  const hidden = String(cfg.net.hidden).replace(/,\s*/g, "-");
  const sizes = [cfg.sensors.rays, ...String(cfg.net.hidden).split(",").map(Number), 4];
  const params = sizes.slice(1).reduce((n, s, i) => n + (sizes[i] + 1) * s, 0);
  const evo = v2.config.evo;
  const vsEvery = +(v7.config.validationSelection.match(/every (\d+) generations/) || [])[1];
  const vsTop = +(v7.config.validationSelection.match(/the (\d+) genomes/) || [])[1];
  const vsGa = primaryRow(v4, improved, ARM.ga), vsFsm = primaryRow(v4, improved, ARM.fsm);
  const tGa = primaryRow(v9, improved, ARM.ga), tFsm = primaryRow(v9, improved, ARM.fsm);
  if (!improved || !vsGa || !vsFsm) return `<p>${pending("V4 primary comparisons")}</p>`;
  const fetched = new Date(v0.fetchedAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

  let html = `<h1>${esc(meta.title)}</h1>
<p class="subtitle">${esc(meta.project)}</p>
<table class="meta">
<tr><th>Name</th><td>${esc(meta.name)}</td><th>Student number</th><td>${esc(meta.id)}</td></tr>
<tr><th>Programme</th><td colspan="3">${esc(meta.programme)}</td></tr>
<tr><th>Module</th><td>${esc(meta.module)}</td><th>Date</th><td>${esc(meta.date)}</td></tr>
<tr><th>Code</th><td colspan="3">${link(meta.code)}${d.commit ? ` (commit <code>${d.commit}</code>)` : ""}</td></tr>
<tr><th>System</th><td colspan="3">${link(meta.system)} (the repository also runs offline from <code>index.html</code>)</td></tr>
</table>
<hr class="rule">`;

  /* ---------------- 1. Data preprocessing ---------------- */
  html += `<h2>1. Data preprocessing (completed)</h2>
<p>The road network is an OpenStreetMap (OSM) extract of ${esc(v0.name)} within ${fix(v0.radiusM / 1000)} km of the town centre, fetched through the Overpass API on ${fetched} and bundled with the simulator (©&nbsp;OpenStreetMap contributors, ODbL). A Colombo Fort extract is held back for a transfer test. The second source is synthetic: the ${cfg.sensors.rays} range readings each car's LiDAR produces every frame. My importer runs the steps in Table 1 every time a map loads, and a separate script repeats the import with counters attached and checks each total against the app (all ${v8.checks.v0World.length} checks ${v8.checks.allOk ? "pass" : "do not pass"}).</p>`;
  html += table(cap(`Preprocessing of the ${esc(v0.name)} extract (nodes and segments of the road graph).`), ["Step", "Parameter", { label: "Nodes", num: true }, { label: "Segments", num: true }, { label: "km", num: true }, "Effect"], [
    ["Road ways in the extract", `${int(P.raw.roadWays)} ways`, int(f[0].nodes), "", fix(f[0].km, 1), `of ${int(P.raw.ways)} OSM ways`],
    ["Clip to the area", `${par.clipFactor.value} × radius`, int(f[1].nodes), "", "", `${int(f[1].removed)} nodes removed`],
    ["Fuse close nodes", `${par.nodeMergeM.value} m, same level`, int(f[2].nodes), "", "", `${int(f[2].removed)} fused`],
    ["Split and simplify", `Douglas–Peucker, ${par.simplifyM.value} m`, int(f[3].nodes), int(f[3].segments), "", `${int(f[3].removed)} vertices removed`],
    ["Repair near-miss junctions", `dead end within ${par.nearMissSnapM.value} m`, int(f[4].nodes), int(f[4].segments), "", `${int(f[4].joins)} junctions joined`],
    ["Keep the largest component", "by node count", int(f[5].nodes), int(f[5].segments), fix(f[5].km, 2), `${imp.components.dropped.components} fragments (${fix(imp.components.dropped.km, 1)} km) dropped`],
    ["Build the collision world", `${par.roadWidthM.value} m envelopes, ${par.geometryCellM.value} m cells`, "", int(P.borders.asBuilt), fix(P.borders.km, 1), "border segments (km of border)"],
  ]);
  html += `<p>Attributes are normalised along the way: one-way tags (${int(imp.oneWay.segments)} segments), bridge and tunnel levels, and speed limits, which OSM gives for ${pct(K.speedTaggedShare)} of the road length; the rest take a Sri Lankan default for their road class. Roads that overlap without meeting, such as the two halves of a dual carriageway, are lifted onto surfaces of their own (${int(imp.liftedSegments)} segments). Milestone 1 reported ${int(P.borders.milestone1Reported)} border segments. The graph has not changed since then; the difference comes from that lifting and from building the borders per ${par.geometryCellM.value} m cell, and the total border length is the same. The data is split by start pose, drawn with fixed seeds: one training start (Milestone 1), a training pool for the improved method that keeps every node at least ${v7.pool.excludeM} m from the held-out poses (${int(v7.pool.after)} of ${int(v7.pool.before)} nodes), ${nVal} validation poses for tuning and model selection, ${nTest} test poses that each controller drives once, and ${v9.poses.test.length} poses in Colombo.</p>`;

  /* ---------------- 2. EDA ---------------- */
  const jj = K.junctionToJunctionM;
  html += `<h2>2. Exploratory data analysis</h2>`;
  html += fig("fig_v3_eda_network.svg", `The training network (${esc(v0.name)}) and the transfer network (Colombo Fort): road length by class, distance between junctions, and the bend at nodes between junctions.`, 94);
  html += `<p>Junctions dominate the task. The median link between two junctions is ${fix(jj.median, 0)} m (interquartile range ${fix(jj.q1, 0)} to ${fix(jj.q3, 0)} m), so a car at 40 km/h reaches a junction about every ${fix(jj.median / (40 / 3.6), 0)} s, and ${pct(K.deadEndShare.ofNodes)} of the nodes are dead ends. This is the reason fitness counts progress along the network rather than distance driven: a wrong turn into a dead end ends the run. Start difficulty also matters, and differently for each controller. Over the ${nTest} test poses, the progress of the tuned FSM falls with the number of junctions near the start (Spearman ρ ${rho(cor["FSM (tuned)"].junctionsWithin500m)}, Holm p ${pv(cor["FSM (tuned)"].junctionsWithin500m.pHolm)}), while that of the Milestone 1 GA falls with how much the road bends in its first 300 m (ρ ${rho(cor[ARM.ga].turningWithin300mDeg)}, Holm p ${pv(cor[ARM.ga].turningWithin300mDeg.pHolm)}).</p>
<p>The sensor and action data recorded on the validation poses are redundant and imbalanced. Neighbouring side beams are correlated (about ${fix(fsmS.beamCorrelation[0][1], 1)}), the centre beam sees nothing within ${cfg.sensors.rangeM} m in ${pct(fsmS.beams[2].zeroShare)} of the frames, and the tuned FSM steers in only ${pct(steer, 1)} of them. A learner that never steered would therefore agree with the FSM ${pct(1 - steer)} of the time, so the ${pct(v3.summary.dagger.valAccuracy.mean, 1)} accuracy of the imitation-learning extension says little by itself. Colombo differs in kind as well as in place: ${pct(Co.oneWay.shareOfKm)} of its road length is one-way against ${pct(K.oneWay.shareOfKm)} in ${esc(v0.name)}, ${pct(Co.deadEndShare.ofNodes)} of its nodes are dead ends against ${pct(K.deadEndShare.ofNodes)}, and its roads are straighter.</p>`;

  /* ---------------- 3. Baseline and improved method ---------------- */
  const tf = v1.tuned.fsm.params, tp = v1.tuned.pid.params;
  html += `<h2>3. Baseline and improved method</h2>
<p>Each car reads ${cfg.sensors.rays} beams fanned over ${cfg.sensors.spreadDeg}° and ${cfg.sensors.rangeM} m long, and drives with four on/off actuators (forward, left, right and reverse); the speed limit of the road caps its speed. The baselines use the same inputs and actuators. An untrained network gives a lower bound, and a finite-state machine (FSM) and a PID-style steerer were grid-tuned on the validation poses (${v1.fsmGrid.length} and ${v1.pidGrid.length} settings; the FSM uses block ${tf.fsmBlock}, brake ${tf.fsmBrake} and asymmetry ${tf.fsmAsymmetry}, the PID K<sub>p</sub> ${tp.pidKp} and dead-band ${tp.pidDeadband}). An autopilot that reads the map is kept only as a privileged upper reference. The core method from Milestone 1 is a ${cfg.sensors.rays}-${hidden}-4 multilayer perceptron (${params} parameters, logistic units thresholded at 0.5) evolved by a genetic algorithm (GA) with roulette selection, uniform crossover (${evo.crossoverRate}), Gaussian mutation (rate ${evo.mutationRate}, σ ${evo.mutationSigma}) and ${evo.eliteCount} elites, over ${evo.population} cars and ${v2.config.generations} generations of ${v2.config.trainingSeconds} s. Fitness is the furthest progress along the road network, taken from the Dijkstra distances from the start and interpolated on the nearest road segment.</p>
<p><i>Diagnosis.</i> The GA champions reach ${int(v2.summary.roulette.bestEver.mean)} m from the training start within a few generations, but the same networks average ${int(v2.summary.roulette.valMean.mean)} m on the validation poses. They have learned one road, which is the overfitting risk named in Milestone 1. <i>Improved method.</i> The improved GA (GA-G) makes three changes aimed at this gap. Every generation starts from a new pose drawn from the training pool that excludes the held-out poses (the closest start used lay ${fix(v7.audit.nearestTestM, 0)} m from a test pose); each genome is scored on three such starts per generation; and every ${vsEvery} generations the ${vsTop} fittest genomes drive the validation poses, with the best becoming the champion, because "best fitness so far" means little once every generation starts somewhere else. <i>Evaluation.</i> Every controller drives the same ${nTest} test poses for ${v4.config.maxSeconds} s. Learned controllers are trained with seeds ${manifest.config.ga.seeds.join(", ")} and averaged at each pose, and intervals are 95% bootstrap intervals over the poses. The two comparisons fixed in advance, GA-G against the Milestone 1 GA and against the tuned FSM, use the paired Wilcoxon signed-rank test with Holm's correction, with Cliff's δ as the effect size. Table 2 also reports the other Milestone 1 metrics.</p>`;
  const row = (arm, label, hl) => {
    const s = S[arm], t = T[arm];
    return { hl, cells: [label, `${int(s.progress.mean)} <span class="note">${ci(s.progressCI)}</span>`, pct(s.collisionRate), int(s.mdbf.metres), fix(s.rmsJerk.mean, 0), fix(s.steerReversalsPer1000.mean, 0), fix(s.meanAbsLateralM.mean, 2), t ? int(t.progress.mean) : "–"] };
  };
  const long = v7.config.arms.find((a) => a.generations > v7.config.arms[0].generations && a.vs && a.k === 1);
  html += table(
    cap(`Held-out results on the ${nTest} test poses in ${esc(v0.name)}, with progress on the unseen Colombo poses. Progress in m [95% CI]; MDBF, mean distance between failures (m); jerk, RMS jerk (m/s³); reversals, left–right steering switches per 1,000 frames; lateral, mean distance from the road centreline (m).`),
    ["Controller", { label: "Progress", num: true }, { label: "Collisions", num: true }, { label: "MDBF", num: true }, { label: "Jerk", num: true }, { label: "Reversals", num: true }, { label: "Lateral", num: true }, { label: "Colombo", num: true }],
    [
      row(ARM.auto, "Autopilot (privileged)"),
      row(ARM.fsm, "FSM, tuned"),
      row(ARM.pid, "PID, tuned"),
      row(ARM.ga, "GA, Milestone 1"),
      row(improved, "<b>GA-G (improved)</b>", true),
      ...(long ? [row(long.name, `GA-G without K = 3, ${long.generations} generations`)] : []),
      row(ARM.dagger, "DAgger (extension)"),
      row(ARM.dqn, "Double DQN (extension)"),
      row(ARM.random, "Untrained network"),
    ]
  );
  const t = (id) => S[v7.config.arms.find((a) => a.id === id)?.name]?.progress?.mean;
  const [dr, vs, k3] = ["DR", "DR+VS", "DR+K3"].map(t);
  const gaP = S[ARM.ga].progress.mean;
  const R = v10.radiiM[0], R15 = v10.arms[ARM.ga].junction.within[R];
  const gaRev = S[ARM.ga].steerReversalsPer1000.mean, fsmRev = S[ARM.fsm].steerReversalsPer1000.mean;
  const compare = (row, a, b) =>
    significant(row) ? `${a} drives ${row.meanDiff.mean > 0 ? "further" : "less far"} than ${b} (${stats(row)})` : `${a} and ${b} do not differ significantly (${stats(row)})`;
  html += `<p><i>Results.</i> On the test poses ${compare(vsGa, "GA-G", "the Milestone 1 GA")}, and ${compare(vsFsm, "GA-G", "the tuned FSM")}. ${
    tGa && tFsm ? `The result holds in the unseen city: in Colombo ${compare(tGa, "GA-G", "the Milestone 1 GA")}, and ${compare(tFsm, "GA-G", "the FSM")}. ` : ""
  }The ablation shows where the gain comes from. Random starts alone ${dr > 1.1 * gaP ? "helped" : "did not help"} (${int(dr)} m), but choosing the champion on validation poses (${int(vs)} m) or scoring each genome on three starts (${int(k3)} m) each roughly doubled the progress of the Milestone 1 GA${
    long ? `, and spending the compute of the three starts on ${long.generations} generations with validation selection gave ${int(S[long.name].progress.mean)} m` : ""
  }. <i>Failure modes.</i> Collisions end most learned runs, and they cluster at junctions: ${pct(R15.share)} of the Milestone 1 GA's crashes lie within ${R} m of a junction, where only ${pct(v10.baseRate.withinM[R])} of the road is (relative risk ${fix(R15.relativeRisk, 1)} ${ci({ lo: R15.rrLo, hi: R15.rrHi }, (x) => fix(x, 1))}). The learned controllers also steer in a bang-bang way, with ${fix(gaRev, 0)} left–right switches per 1,000 frames for the Milestone 1 GA against ${fix(fsmRev, 0)} for the FSM; this costs smoothness more than progress.</p>`;
  html += fig("fig_v3_generalisation.svg", `Validation and test progress per controller. The dashed line marks the progress of the Milestone 1 GA from its own training start; GA-G closes most of the gap between that line and the held-out results.`, 86);

  /* ---------------- 4. System architecture ---------------- */
  html += `<h2>4. System architecture</h2>`;
  html += fig("fig_v3_system.svg", "System architecture. The same JavaScript sources run in the browser and, unchanged, in a seeded headless Node runner, so every number in this document comes from the code that the demonstration shows. No machine-learning framework or game engine is used: the network, the GA, the baselines, the extensions (DAgger with backpropagation and Adam, and a Double DQN) and the OSM importer were written for this project.", 96);

  /* ---------------- 5. Code and system ---------------- */
  const h = manifest.host || {};
  html += `<h2>5. Code and system</h2>
<p>The code is public at ${link(meta.code)} and the simulator runs at ${link(meta.system)}; the repository also runs offline by opening <code>index.html</code>, since both maps are bundled. <code>node experiments/v3/run.js</code> regenerates every result from fixed seeds (experiments V0 to V9 took ${fix(manifest.totalCpuSeconds / 3600, 1)} CPU-hours on ${esc(h.cpuModel || "a laptop")}, CPU only, with Node.js and no packages), <code>node experiments/v3/eda.js</code> repeats the exploratory analysis, and <code>node report/checkpoint/build.js</code> rebuilds this document. Re-running the held-out evaluation reproduced ${
    v4.reproduction.records.identical === v4.reproduction.records.compared ? `all ${int(v4.reproduction.records.compared)}` : `${int(v4.reproduction.records.identical)} of ${int(v4.reproduction.records.compared)}`
  } earlier episodes exactly.${
    checks ? ` The test suite (<code>node tests/selfcheck.js</code>), which covers the geometry, the OSM import, gradient checks of the network, routing, the vehicle rules and every learning mode, ${checks.failed ? `passed ${int(checks.passed)} of ${int(checks.passed + checks.failed)} checks` : `passes all ${int(checks.passed)} checks`}.` : ""
  }</p>
<p>A few settings changed after Milestone 1. Episodes are capped at ${manifest.caps.trainingSeconds} s in training and ${manifest.caps.evalSeconds} s in evaluation instead of 20 s, because at 20 s most runs would end on the clock (the tuned FSM's validation runs last ${int(v1.summary[ARM.fsm].meanSeconds)} s on average). There are ${nVal} validation and ${nTest} test poses instead of 10 and 20, Holm's correction is applied, and a further rule ends a run after 20 s without new ground. The remaining weeks go to the beam-range ablation, seeded dynamic traffic that is the same for every controller, and the final report.</p>`;
  return html;
}

module.exports = { buildBody };
