/**
 * makeFigures.js — Figures for the v3 evaluation (experiments/results_v3).
 *
 * Same palette, font and mark specs as experiments/makeFigures.js (v2.1),
 * through experiments/harness/svg.js, with larger type so every figure stays
 * readable when printed small:
 *   - column figures are 340 units wide, wide figures 700, both at most
 *     300 tall; no text is smaller than 11.5 units, which prints at >= 8 pt in
 *     an IEEE column (87 mm), across the page, and in the single-column report
 *     (natural size, or the 46 % float for column figures).
 * The map and the architecture figure read the world and the defaults from
 * the simulator itself (tests/headless.js), everything else from the JSON.
 *
 * Usage:  node experiments/v3/makeFigures.js
 */
const fs = require("fs");
const path = require("path");
const S = require("../harness/svg");
const H = require("./harness");

// RESULTS_V3 / FIGURES_V3 read and write other folders (e.g. a smoke run).
const RESULTS = process.env.RESULTS_V3 || path.join(__dirname, "..", "results_v3");
const FIGS = process.env.FIGURES_V3 || path.join(__dirname, "..", "figures_v3");
const C = S.C;

const COL = 340; // column figure width
const WIDE = 700; // page-wide figure width
const FT = 13.5; // title
const F = 11.5; // every other text: the smallest size anywhere

const read = (n) => JSON.parse(fs.readFileSync(path.join(RESULTS, n), "utf8"));
const write = (n, svg) => {
  fs.writeFileSync(path.join(FIGS, n), svg);
  const h = +svg.match(/viewBox="0 0 [\d.]+ ([\d.]+)"/)[1];
  console.log(`  ${n.padEnd(28)} ${(svg.length / 1024).toFixed(0).padStart(4)} KB  height ${h}`);
  if (h > 300) console.warn(`  ! ${n} is taller than 300: the single-column report will shrink it`);
};

const r1 = (v) => Math.round(v * 10) / 10;
const int = (v) => Math.round(v).toLocaleString("en-US");
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
/** Rough text width in units for the system sans at `size` (layout only). */
const textW = (s, size = F) => String(s).length * size * 0.56;

const ARM = {
  "GA roulette (Milestone 1)": "GA roulette (M1)",
  "GA tournament": "GA tournament",
  "GA clone-and-mutate (v2.1)": "GA clone (v2.1)",
  "DAgger (FSM teacher)": "DAgger",
  "Hybrid (DAgger → GA)": "Hybrid DAgger→GA",
  "Double DQN": "Double DQN",
  "FSM (tuned)": "FSM tuned",
  "PID (tuned)": "PID tuned",
  // After V1 the app's baseline defaults became the tuned values, so the
  // "app defaults" arms of V1/V4 are the settings carried over from v2.1.
  "FSM (app defaults)": "FSM v2.1 settings",
  "PID (app defaults)": "PID v2.1 settings",
  "Random network": "Random network",
  "Autopilot (privileged)": "Autopilot (priv.)",
};
const OPS = [
  ["roulette", "Roulette (M1)"],
  ["tournament", "Tournament"],
  ["clone", "Clone (v2.1)"],
];

/* ------------------------------------------------------------------ *
 * Building blocks (svg.js primitives at the v3 type size)
 * ------------------------------------------------------------------ */
function frame(w, h, title, subtitle) {
  let s = S.svgOpen(w, h, title);
  s += S.text(12, 20, title, { size: FT, fill: C.ink, weight: 700 });
  if (subtitle) s += S.text(12, 37, subtitle, { size: F, fill: C.muted });
  return s;
}

/** A horizontal legend; items: { label, color, kind: box | line | dot }. Wraps at maxX. */
function legend(x0, y, items, maxX) {
  let s = "";
  let x = x0;
  for (const it of items) {
    const w = 18 + textW(it.label) + 12;
    if (x > x0 && x + w > maxX) {
      x = x0;
      y += 16;
    }
    const cy = y - 4;
    if (it.kind === "line") {
      s += `<line x1="${x}" y1="${cy}" x2="${x + 13}" y2="${cy}" stroke="${it.color}" stroke-width="2.4" stroke-linecap="round"/>`;
    } else if (it.kind === "dot") {
      s += `<circle cx="${x + 6}" cy="${cy}" r="4.5" fill="${it.color}" stroke="#fff" stroke-width="1.2"/>`;
    } else {
      s += `<rect x="${x}" y="${cy - 5}" width="11" height="11" rx="2" fill="${it.color}"/>`;
    }
    s += S.text(x + 17, y, it.label, { size: F, fill: C.ink2 });
    x += w;
  }
  return { svg: s, bottom: y };
}

/**
 * A line panel at (x, y) of size w x h (plot box), with y gridlines, x ticks
 * and optional bands. series: { color, points: [[x, y]], band: [[x, lo, hi]],
 * width, opacity }.
 */
function linePanel({ x, y, w, h, series, xMin, xMax, yMin = 0, yMax, yTicks, xTicks, yFmt = S.fmt, xLabel, vlines = [] }) {
  const sx = (v) => x + ((v - xMin) / (xMax - xMin)) * w;
  const sy = (v) => y + h - ((v - yMin) / (yMax - yMin)) * h;
  let s = "";
  for (const t of yTicks) {
    s += `<line x1="${x}" y1="${sy(t)}" x2="${x + w}" y2="${sy(t)}" stroke="${C.grid}" stroke-width="1"/>`;
    s += S.text(x - 5, sy(t), yFmt(t), { size: F, fill: C.muted, anchor: "end", baseline: "middle" });
  }
  for (const v of vlines) {
    s += `<line x1="${sx(v)}" y1="${y}" x2="${sx(v)}" y2="${y + h}" stroke="${C.grid}" stroke-width="1" stroke-dasharray="2 3"/>`;
  }
  for (const t of xTicks) s += S.text(sx(t), y + h + 15, S.fmt(t), { size: F, fill: C.muted, anchor: "middle" });
  s += `<line x1="${x}" y1="${y + h}" x2="${x + w}" y2="${y + h}" stroke="${C.axis}" stroke-width="1"/>`;
  for (const ser of series) {
    if (!ser.band) continue;
    const up = ser.band.map((b) => `${r1(sx(b[0]))},${r1(sy(b[2]))}`).join(" ");
    const dn = [...ser.band].reverse().map((b) => `${r1(sx(b[0]))},${r1(sy(b[1]))}`).join(" ");
    s += `<polygon points="${up} ${dn}" fill="${ser.color}" opacity="0.13"/>`;
  }
  for (const ser of series) {
    const d = ser.points.map((p, j) => `${j ? "L" : "M"}${r1(sx(p[0]))} ${r1(sy(p[1]))}`).join("");
    s += `<path d="${d}" fill="none" stroke="${ser.color}" stroke-width="${ser.width || 2}" stroke-linejoin="round" stroke-linecap="round"${
      ser.opacity ? ` opacity="${ser.opacity}"` : ""
    }/>`;
  }
  if (xLabel) s += S.text(x + w, y + h + 30, xLabel, { size: F, fill: C.muted, anchor: "end" });
  return s;
}

/** Mean and min-max band over seeds, per index; rows: arrays of equal length. */
function meanBand(rows, xOf = (i) => i + 1) {
  const n = rows[0].length;
  const points = [];
  const band = [];
  for (let i = 0; i < n; i++) {
    const v = rows.map((r) => r[i]);
    points.push([xOf(i), mean(v)]);
    band.push([xOf(i), Math.min(...v), Math.max(...v)]);
  }
  return { points, band };
}

/** A rounded bar from the baseline (left or bottom), as svg.js draws them. */
const hbar = (x, y, w, h, color) =>
  `<path d="M${x} ${y} H${r1(x + Math.max(w, 4) - 4)} a4 4 0 0 1 4 4 V${r1(y + h - 4)} a4 4 0 0 1 -4 4 H${x} Z" fill="${color}"/>`;
const vbar = (cx, base, top, bw, color) =>
  `<path d="M${r1(cx - bw / 2)} ${base} V${r1(Math.min(top, base - 4) + 4)} a4 4 0 0 1 4 -4 H${r1(cx + bw / 2 - 4)} a4 4 0 0 1 4 4 V${base} Z" fill="${color}"/>`;
const whisker = (x1, x2, cy) =>
  `<path d="M${r1(x1)} ${cy}H${r1(x2)}M${r1(x1)} ${cy - 3.5}v7M${r1(x2)} ${cy - 3.5}v7" stroke="${C.ink}" stroke-width="1.4" opacity="0.75" fill="none"/>`;

/* ------------------------------------------------------------------ *
 * fig_v3_map — the world, the poses and the V6 routes
 * ------------------------------------------------------------------ */
function figMap(env, v0, v6) {
  const { world, task } = env;
  const ppm = v0.pixelsPerMeter;
  const pts = world.graph.points;
  const minX = Math.min(...pts.map((p) => p.x));
  const maxX = Math.max(...pts.map((p) => p.x));
  const minY = Math.min(...pts.map((p) => p.y));
  const maxY = Math.max(...pts.map((p) => p.y));
  const W = COL;
  const top = 66; // title and a two-row legend above the map, so no pose sits under a label
  const Hh = 300;
  const sc = Math.min((W - 16) / (maxX - minX), (Hh - top - 6) / (maxY - minY));
  const ox = (W - (maxX - minX) * sc) / 2;
  const tx = (x) => r1(ox + (x - minX) * sc);
  const ty = (y) => r1(top + (y - minY) * sc);

  let s = frame(W, Hh, `${v0.name} road network`);
  const MAJOR = new Set(["motorway", "trunk", "primary", "secondary"]);
  const MINOR = new Set(["living_street", "service"]);
  const paths = { major: "", road: "", minor: "" };
  for (const seg of world.graph.segments) {
    const k = MAJOR.has(seg.highway) ? "major" : MINOR.has(seg.highway) ? "minor" : "road";
    paths[k] += `M${tx(seg.p1.x)} ${ty(seg.p1.y)}L${tx(seg.p2.x)} ${ty(seg.p2.y)}`;
  }
  s += `<path d="${paths.minor}" stroke="${C.grid}" stroke-width="0.6" fill="none" stroke-linecap="round"/>`;
  s += `<path d="${paths.road}" stroke="${C.axis}" stroke-width="0.7" fill="none" stroke-linecap="round"/>`;
  s += `<path d="${paths.major}" stroke="${C.muted}" stroke-width="1.3" fill="none" stroke-linecap="round"/>`;

  // V6 test routes, faint: the shortest path the task computes for each (V6 drove
  // shortest routes; the app now defaults to the fastest, see run.js routeConfig).
  env.cfg.world.routeBy = "distance";
  const routeColor = C.series[5];
  let rd = "";
  for (const r of v6.routes) {
    task.setStart(r.start);
    task.setGoal(r.goal);
    const path = task.legs[0].field.pathFrom(task.startPose);
    rd += path.map((p, j) => `${j ? "L" : "M"}${tx(p.x)} ${ty(p.y)}`).join("");
  }
  s += `<path d="${rd}" stroke="${routeColor}" stroke-width="1.5" opacity="0.32" fill="none" stroke-linejoin="round" stroke-linecap="round"/>`;

  // Legend above the map; scale bar and north arrow in the empty bottom-right corner.
  const items = [
    ["training start", C.series[0], "dot"],
    [`${v0.poses.val.length} validation poses`, C.series[2], "dot"],
    [`${v0.poses.test.length} test poses`, C.series[1], "dot"],
    [`${v6.routes.length} V6 routes`, "#a59dd3", "line"],
  ];
  items.forEach(([label, color, kind], i) => {
    s += legend(i % 2 ? 160 : 12, 40 + (i >> 1) * 16, [{ label, color, kind }], W).svg;
  });
  const dot = (p, r, color) => `<circle cx="${tx(p.x)}" cy="${ty(p.y)}" r="${r}" fill="${color}" stroke="#fff" stroke-width="1.1"/>`;
  for (const p of v0.poses.val) s += dot(p, 3.4, C.series[2]);
  for (const p of v0.poses.test) s += dot(p, 3.4, C.series[1]);
  s += `<circle cx="${tx(v0.trainingStart.x)}" cy="${ty(v0.trainingStart.y)}" r="6" fill="${C.series[0]}" stroke="#fff" stroke-width="2"/>`;

  const km = 1000 * ppm * sc;
  const bx = W - 12 - km;
  const by = Hh - 14;
  s += `<path d="M${r1(bx)} ${by - 4}v4H${r1(bx + km)}v-4" stroke="${C.ink2}" stroke-width="1.4" fill="none"/>`;
  s += S.text(bx + km / 2, by - 8, "1 km", { size: F, fill: C.ink2, anchor: "middle" });
  s += S.text(W - 12, by - 34, "N", { size: F, fill: C.ink2, anchor: "middle", weight: 700 });
  s += `<path d="M${W - 12} ${by - 29}l-4 9h8z" fill="${C.ink2}"/>`;
  H.resetStart(env);
  return s + S.svgClose();
}

/* ------------------------------------------------------------------ *
 * fig_v3_degree — node degree histogram (V0)
 * ------------------------------------------------------------------ */
function figDegree(v0) {
  const hist = v0.degreeHistogram;
  const maxDeg = Math.max(...Object.keys(hist).map(Number));
  const groups = [];
  for (let d = 1; d <= maxDeg; d++) groups.push({ d, v: hist[d] || 0 });
  const W = COL;
  const Hh = 230;
  const x0 = 46;
  const x1 = W - 10;
  const y0 = 76;
  const y1 = Hh - 44;
  const yMax = Math.max(...groups.map((g) => g.v));
  const tk = S.ticks(yMax, 4);
  const yEnd = Math.max(tk[tk.length - 1], yMax);
  const sy = (v) => y1 - (v / yEnd) * (y1 - y0);
  let s = frame(W, Hh, "Road-graph node degree", `${int(v0.nodes)} nodes; 1 = dead end, ≥ 3 = junction`);
  for (const t of tk) {
    s += `<line x1="${x0}" y1="${sy(t)}" x2="${x1}" y2="${sy(t)}" stroke="${C.grid}"/>`;
    s += S.text(x0 - 5, sy(t), S.fmt(t), { size: F, fill: C.muted, anchor: "end", baseline: "middle" });
  }
  const slot = (x1 - x0) / groups.length;
  groups.forEach((g, i) => {
    const cx = x0 + slot * (i + 0.5);
    const bw = Math.min(40, slot - 12);
    if (y1 - sy(g.v) >= 4) s += vbar(cx, y1, sy(g.v), bw, C.series[0]);
    else if (g.v > 0) s += `<rect x="${r1(cx - bw / 2)}" y="${y1 - 1.5}" width="${bw}" height="1.5" fill="${C.series[0]}"/>`; // too few to draw a rounded bar
    s += S.text(cx, sy(g.v) - 6, int(g.v), { size: F, fill: C.ink2, anchor: "middle", weight: 600 });
    s += S.text(cx, y1 + 16, String(g.d), { size: F, fill: C.ink2, anchor: "middle" });
  });
  s += `<line x1="${x0}" y1="${y1}" x2="${x1}" y2="${y1}" stroke="${C.axis}"/>`;
  s += S.text((x0 + x1) / 2, Hh - 8, "edges at the node (degree)", { size: F, fill: C.muted, anchor: "middle" });
  s += S.text(x0 - 5, y0 - 12, "nodes", { size: F, fill: C.muted });
  return s + S.svgClose();
}

/* ------------------------------------------------------------------ *
 * fig_v3_learning — V2 best and mean fitness per generation
 * ------------------------------------------------------------------ */
function figLearning(v2) {
  const W = WIDE;
  const Hh = 290;
  const n = v2.config.seeds.length;
  let s = frame(
    W,
    Hh,
    "GA operators: fitness per generation (V2)",
    `Population ${v2.config.population}, ${n} seeds each; line = mean, band = min–max over seeds; runs capped at ${v2.config.trainingSeconds} s`
  );
  const lg = legend(64, 62, OPS.map(([, label], i) => ({ label, color: C.series[i], kind: "line" })), W);
  s += lg.svg;
  const gens = v2.runs[0].history.length;
  const top = lg.bottom + 34;
  const panelH = Hh - top - 40;
  const panels = [
    { key: "best", title: "(a) Best of generation (m)", x: 64, w: 270 },
    { key: "mean", title: "(b) Population mean (m)", x: 64 + 270 + 76, w: 270 },
  ];
  for (const p of panels) {
    const series = OPS.map(([op], i) => ({
      color: C.series[i],
      ...meanBand(v2.runs.filter((r) => r.selection === op).map((r) => r.history.map((h) => h[p.key]))),
    }));
    const yMaxRaw = Math.max(...series.flatMap((x) => x.band.map((b) => b[2])));
    const yTicks = S.ticks(yMaxRaw, 4);
    s += S.text(p.x - 40, top - 12, p.title, { size: F, fill: C.ink, weight: 700 });
    s += linePanel({
      x: p.x, y: top, w: p.w, h: panelH, series, xMin: 1, xMax: gens,
      yMax: Math.max(yTicks[yTicks.length - 1], yMaxRaw), yTicks,
      xTicks: [1, 10, 20, 30].filter((t) => t <= gens), xLabel: "generation",
    });
  }
  return s + S.svgClose();
}

/* ------------------------------------------------------------------ *
 * fig_v3_diversity — distinct fitness values per generation (V2)
 * ------------------------------------------------------------------ */
function figDiversity(v2) {
  const W = COL;
  const Hh = 260;
  const pop = v2.config.population;
  let s = frame(W, Hh, "Selection signal (V2)", `Distinct fitness values (0.01 m) of ${pop}`);
  const lg = legend(46, 60, OPS.map(([, label], i) => ({ label, color: C.series[i], kind: "line" })), W - 8);
  s += lg.svg;
  const gens = v2.runs[0].history.length;
  const series = OPS.map(([op], i) => ({
    color: C.series[i],
    ...meanBand(v2.runs.filter((r) => r.selection === op).map((r) => r.history.map((h) => h.distinct))),
  }));
  const top = lg.bottom + 22;
  s += linePanel({
    x: 46, y: top, w: W - 46 - 12, h: Hh - top - 40, series, xMin: 1, xMax: gens,
    yMax: pop, yTicks: S.ticks(pop, 4), xTicks: [1, 10, 20, 30].filter((t) => t <= gens), xLabel: "generation",
  });
  return s + S.svgClose();
}

/* ------------------------------------------------------------------ *
 * fig_v3_extensions — DAgger, Double DQN and hybrid training curves (V3)
 * ------------------------------------------------------------------ */
function figExtensions(v3) {
  const W = WIDE;
  const Hh = 280;
  const il = v3.config.dagger.il;
  let s = frame(
    W,
    Hh,
    "Extensions: imitation, deep RL and hybrid training (V3)",
    `Mean (band = min–max) over ${v3.dagger.length} seeds; DQN: ${v3.dqn.length} seeds, one line each; dotted: new DAgger iteration`
  );
  const top = 92;
  const ph = Hh - top - 40;
  const pw = 116;
  const xs = [46, 46 + 176, 46 + 2 * 176, 46 + 3 * 176];
  const epochs = v3.dagger[0].lossHistory.length;
  const iterLines = [];
  for (let e = il.epochs; e < epochs; e += il.epochs) iterLines.push(e + 0.5);

  // (a) DAgger loss
  const loss = (k) => meanBand(v3.dagger.map((r) => r.lossHistory.map((h) => h[k])));
  const lA = [
    { color: C.series[0], ...loss("val") },
    { color: C.series[1], points: loss("train").points },
  ];
  const lMax = Math.max(...lA.flatMap((x) => (x.band || x.points.map((p) => [0, 0, p[1]])).map((b) => b[2])));
  const lT = S.ticks(lMax, 3);
  s += S.text(xs[0] - 36, top - 32, "(a) DAgger loss (BCE)", { size: F, fill: C.ink, weight: 700 });
  s += legend(xs[0] - 36, top - 14, [{ label: "val", color: C.series[0], kind: "line" }, { label: "train", color: C.series[1], kind: "line" }], xs[1]).svg;
  s += linePanel({ x: xs[0], y: top, w: pw, h: ph, series: lA, xMin: 1, xMax: epochs, yMax: Math.max(lT[lT.length - 1], lMax), yTicks: lT, xTicks: [1, 10, 20].filter((t) => t <= epochs), xLabel: "epoch", vlines: iterLines });

  // (b) DAgger accuracy
  const acc = (k) => meanBand(v3.dagger.map((r) => r.lossHistory.map((h) => 100 * h[k])));
  const aA = [
    { color: C.series[0], ...acc("acc") },
    { color: C.series[2], points: acc("actAcc").points },
  ];
  s += S.text(xs[1] - 36, top - 32, "(b) DAgger accuracy (%)", { size: F, fill: C.ink, weight: 700 });
  s += legend(xs[1] - 36, top - 14, [{ label: "all 4 flags", color: C.series[0], kind: "line" }, { label: "per flag", color: C.series[2], kind: "line" }], xs[2] + 20).svg;
  s += linePanel({ x: xs[1], y: top, w: pw, h: ph, series: aA, xMin: 1, xMax: epochs, yMax: 100, yTicks: [0, 50, 100], xTicks: [1, 10, 20].filter((t) => t <= epochs), xLabel: "epoch", vlines: iterLines });

  // (c) Double DQN: 100-episode moving average of the metres driven per episode
  const maxEp = Math.max(...v3.dqn.map((r) => r.episodes));
  const dSeries = v3.dqn.map((r) => {
    const m = r.progressMA100.length;
    return { color: C.series[5], width: 1.6, opacity: 0.85, points: r.progressMA100.map((v, i) => [1 + (i * (r.episodes - 1)) / (m - 1), v]) };
  });
  const dMax = Math.max(...v3.dqn.flatMap((r) => r.progressMA100));
  const dT = S.ticks(dMax, 3);
  s += S.text(xs[2] - 36, top - 32, "(c) Double DQN (m)", { size: F, fill: C.ink, weight: 700 });
  s += legend(xs[2] - 36, top - 14, [{ label: `${v3.dqn.length} seeds, MA 100`, color: C.series[5], kind: "line" }], xs[3]).svg;
  s += linePanel({ x: xs[2], y: top, w: pw, h: ph, series: dSeries, xMin: 1, xMax: maxEp, yMax: Math.max(dT[dT.length - 1], dMax), yTicks: dT, xTicks: S.ticks(maxEp, 2).filter((t) => t <= maxEp), xLabel: "episode" });

  // (d) Hybrid: evolution seeded with the DAgger student
  const hy = (k) => meanBand(v3.hybrid.map((r) => r.history.map((h) => h[k])));
  const hS = [
    { color: C.series[0], ...hy("best") },
    { color: C.series[1], ...hy("mean") },
  ];
  const hMax = Math.max(...hS.flatMap((x) => x.band.map((b) => b[2])));
  const hT = S.ticks(hMax, 3);
  const gens = v3.hybrid[0].history.length;
  s += S.text(xs[3] - 36, top - 32, "(d) Hybrid GA (m)", { size: F, fill: C.ink, weight: 700 });
  s += legend(xs[3] - 36, top - 14, [{ label: "best", color: C.series[0], kind: "line" }, { label: "mean", color: C.series[1], kind: "line" }], W).svg;
  s += linePanel({ x: xs[3], y: top, w: pw, h: ph, series: hS, xMin: 1, xMax: gens, yMax: Math.max(hT[hT.length - 1], hMax), yTicks: hT, xTicks: [1, 5, 10, 15].filter((t) => t <= gens), xLabel: "generation" });
  return s + S.svgClose();
}

/* ------------------------------------------------------------------ *
 * fig_v3_heldout — V4 progress per arm with bootstrap CIs
 * ------------------------------------------------------------------ */
const LEARNED = new Set(["GA roulette (Milestone 1)", "GA tournament", "GA clone-and-mutate (v2.1)", "DAgger (FSM teacher)", "Hybrid (DAgger → GA)", "Double DQN"]);
const armColor = (a) => (LEARNED.has(a) ? C.series[0] : a === "Random network" ? C.muted : C.series[1]);

function figHeldout(v4) {
  const W = COL;
  const ref = "Autopilot (privileged)";
  const arms = Object.keys(v4.summary)
    .filter((a) => a !== ref)
    .sort((a, b) => v4.summary[b].progress.mean - v4.summary[a].progress.mean);
  const auto = v4.summary[ref].progress.mean;
  const labelW = 112;
  const x0 = labelW + 8;
  const x1 = W - 14;
  const barH = 12;
  const gap = 4;
  const top = 72;
  const Hh = top + arms.length * (barH + gap) - gap + 44;
  const maxV = Math.max(auto, ...arms.map((a) => v4.summary[a].progressCI.hi));
  const tk = S.ticks(maxV, 4);
  const xEnd = Math.max(tk[tk.length - 1], maxV);
  const sx = (v) => x0 + (v / xEnd) * (x1 - x0);
  let s = frame(W, Hh, `Held-out progress (${v4.config.testPoses.length} test poses)`, "Route progress (m): mean of pose means, 95% CI");
  const yEndBars = top + arms.length * (barH + gap) - gap;
  for (const t of tk) {
    s += `<line x1="${r1(sx(t))}" y1="${top - 6}" x2="${r1(sx(t))}" y2="${yEndBars + 4}" stroke="${C.grid}"/>`;
    s += S.text(sx(t), yEndBars + 19, S.fmt(t), { size: F, fill: C.muted, anchor: "middle" });
  }
  arms.forEach((a, i) => {
    const sm = v4.summary[a];
    const y = top + i * (barH + gap);
    const cy = y + barH / 2;
    s += hbar(x0, y, sx(sm.progress.mean) - x0, barH, armColor(a));
    s += whisker(sx(sm.progressCI.lo), sx(sm.progressCI.hi), cy);
    s += S.text(x0 - 6, cy, ARM[a] || a, { size: F, fill: C.ink, anchor: "end", baseline: "middle" });
    s += S.text(Math.max(sx(sm.progress.mean), sx(sm.progressCI.hi)) + 5, cy, int(sm.progress.mean), { size: F, fill: C.ink2, baseline: "middle", weight: 600 });
  });
  s += `<line x1="${x0}" y1="${top - 6}" x2="${x0}" y2="${yEndBars + 4}" stroke="${C.axis}"/>`;
  const ax = r1(sx(auto));
  s += `<line x1="${ax}" y1="${top - 10}" x2="${ax}" y2="${yEndBars + 4}" stroke="${C.ink2}" stroke-width="1.5" stroke-dasharray="4 3"/>`;
  s += S.text(ax, top - 14, `autopilot ${int(auto)}`, { size: F, fill: C.ink2, anchor: "end", weight: 600 });
  s += legend(12, Hh - 8, [
    { label: "learned", color: C.series[0], kind: "box" },
    { label: "hand-designed", color: C.series[1], kind: "box" },
    { label: "random", color: C.muted, kind: "box" },
  ], W).svg;
  return s + S.svgClose();
}

/* ------------------------------------------------------------------ *
 * fig_v3_termination — how V4 runs end, per arm
 * ------------------------------------------------------------------ */
function figTermination(v4) {
  const W = COL;
  const parts = [
    { label: "collision", keys: ["collision"], color: C.critical },
    { label: "stall / reverse / oscillation", keys: ["stall", "reverse", "oscillation"], color: C.warning },
    { label: "lost (no progress 20 s)", keys: ["lost"], color: C.serious },
    { label: `still driving at ${v4.config.maxSeconds} s`, keys: ["timeout"], color: C.good },
  ];
  const known = new Set(parts.flatMap((p) => p.keys));
  for (const sm of Object.values(v4.summary)) {
    for (const k of Object.keys(sm.causes)) if (!known.has(k)) throw new Error(`unplotted cause ${k}`);
  }
  const arms = Object.keys(v4.summary).sort((a, b) => (v4.summary[b].causes.collision || 0) / v4.summary[b].runs - (v4.summary[a].causes.collision || 0) / v4.summary[a].runs);
  const labelW = 112;
  const x0 = labelW + 8;
  const x1 = W - 10;
  const barH = 12;
  const gap = 4;
  const lg = legend(12, 42, parts.map((p) => ({ label: p.label, color: p.color, kind: "box" })), W - 8);
  const top = lg.bottom + 14;
  const Hh = top + arms.length * (barH + gap) + 6;
  let s = frame(W, Hh, "How held-out runs end (V4)") + lg.svg;
  arms.forEach((a, i) => {
    const sm = v4.summary[a];
    const y = top + i * (barH + gap);
    let x = x0;
    for (const p of parts) {
      const v = p.keys.reduce((t, k) => t + (sm.causes[k] || 0), 0) / sm.runs;
      const w = v * (x1 - x0);
      if (w > 0.5) {
        s += `<rect x="${r1(x)}" y="${y}" width="${r1(Math.max(0, w - 2))}" height="${barH}" rx="2" fill="${p.color}"/>`;
        if (w > 32) s += S.text(x + w / 2 - 1, y + barH / 2 + 0.5, Math.round(v * 100) + "%", { size: F, fill: p.color === C.warning ? C.ink : "#ffffff", anchor: "middle", baseline: "middle", weight: 700 });
      }
      x += w;
    }
    s += S.text(x0 - 6, y + barH / 2, ARM[a] || a, { size: F, fill: C.ink, anchor: "end", baseline: "middle" });
  });
  return s + S.svgClose();
}

/* ------------------------------------------------------------------ *
 * fig_v3_ablation_* — V5, validation progress per variant with seed dots
 * ------------------------------------------------------------------ */
function figAblation(v5, ids, title, labelRows) {
  const W = COL;
  const rowsUnder = [...labelRows.filter((r) => !r.after), { name: "mean", value: (r) => int(r.valMean.mean), strong: true }, ...labelRows.filter((r) => r.after)];
  const Hh = 206 + rowsUnder.length * 15;
  const rows = ids.map((id) => v5.rows.find((r) => r.id === id));
  const x0 = 54;
  const x1 = W - 10;
  const y0 = 80;
  const y1 = Hh - 12 - rowsUnder.length * 15;
  const maxV = Math.max(...rows.flatMap((r) => r.perSeed.map((p) => p.valMean)));
  const tk = S.ticks(maxV, 4);
  const yEnd = Math.max(tk[tk.length - 1], maxV);
  const sy = (v) => y1 - (v / yEnd) * (y1 - y0);
  const n = v5.config.seeds.length;
  let s = frame(W, Hh, title, `Validation progress (m), ${n} seeds × ${v5.config.generations} gens`);
  for (const t of tk) {
    s += `<line x1="${x0}" y1="${r1(sy(t))}" x2="${x1}" y2="${r1(sy(t))}" stroke="${C.grid}"/>`;
    s += S.text(x0 - 5, sy(t), S.fmt(t), { size: F, fill: C.muted, anchor: "end", baseline: "middle" });
  }
  const slot = (x1 - x0) / rows.length;
  const bw = Math.min(42, slot - 18);
  rows.forEach((r, i) => {
    const cx = x0 + slot * (i + 0.5);
    const isDefault = r.id === "default";
    s += vbar(cx, y1, sy(r.valMean.mean), bw, isDefault ? C.series[0] : C.series[2]);
    r.perSeed.forEach((p, k) => {
      s += `<circle cx="${r1(cx + (k - (n - 1) / 2) * 8)}" cy="${r1(sy(p.valMean))}" r="3.2" fill="${C.ink}" stroke="#fff" stroke-width="1.2"/>`;
    });
    rowsUnder.forEach((row, k) => {
      s += S.text(cx, y1 + 16 + k * 15, row.value(r), { size: F, fill: row.strong ? C.ink : k ? C.muted : C.ink2, anchor: "middle", weight: row.strong ? 700 : 400 });
    });
  });
  rowsUnder.forEach((row, k) => {
    if (row.name) s += S.text(x0 - 5, y1 + 16 + k * 15, row.name, { size: F, fill: C.muted, anchor: "end" });
  });
  s += `<line x1="${x0}" y1="${y1}" x2="${x1}" y2="${y1}" stroke="${C.axis}"/>`;
  s += legend(12, 58, [{ label: "seed", color: C.ink, kind: "dot" }, { label: "mean", color: C.series[2], kind: "box" }, { label: "M1 default", color: C.series[0], kind: "box" }], W).svg;
  return s + S.svgClose();
}


/* ------------------------------------------------------------------ *
 * fig_v3_routes — V6 arrivals and route share
 * ------------------------------------------------------------------ */
function figRoutes(v6) {
  const W = COL;
  const arms = [
    ["Autopilot (privileged)", "Autopilot (priv.)", C.series[1]],
    ["Route champion (trained here)", "Route champion", C.series[0]],
    [Object.keys(v6.summary).find((a) => a.startsWith("GA from scratch")), `GA after ${v6.config.training.snapshotGeneration} gens`, C.series[2]],
  ];
  const n = v6.routes.length;
  const kmLo = v6.config.routes.minKm;
  const kmHi = v6.config.routes.maxKm;
  const labelW = 104;
  const x0 = labelW + 8;
  const x1 = W - 44;
  const barH = 14;
  const gap = 6;
  const panel = (y, title, value, max, fmtV, ci) => {
    let o = S.text(12, y, title, { size: F, fill: C.ink, weight: 700 });
    const sx = (v) => x0 + (v / max) * (x1 - x0);
    arms.forEach(([key, label, color], i) => {
      const sm = v6.summary[key];
      const by = y + 10 + i * (barH + gap);
      const cy = by + barH / 2;
      o += hbar(x0, by, sx(value(sm)) - x0, barH, color);
      let end = sx(value(sm));
      if (ci) {
        const [lo, hi] = ci(sm);
        o += whisker(sx(lo), sx(hi), cy);
        end = Math.max(end, sx(hi));
      }
      o += S.text(x0 - 6, cy, label, { size: F, fill: C.ink, anchor: "end", baseline: "middle" });
      o += S.text(end + 5, cy, fmtV(value(sm)), { size: F, fill: C.ink2, baseline: "middle", weight: 600 });
    });
    const yb = y + 10 + arms.length * (barH + gap) - gap + 3;
    o += `<line x1="${x0}" y1="${y + 6}" x2="${x0}" y2="${yb}" stroke="${C.axis}"/>`;
    return o;
  };
  const Hh = 236;
  let s = frame(W, Hh, "Route following (V6)", `${n} test routes of ${kmLo}–${kmHi} km by road, ${v6.config.maxSeconds} s cap`);
  s += panel(64, `(a) Arrivals, of ${n} routes`, (sm) => sm.arrivals, n, (v) => (Number.isInteger(v) ? v : v.toFixed(1)) + "");
  s += panel(150, "(b) Share of route driven, 95% CI", (sm) => sm.share.mean * 100, 100, (v) => Math.round(v) + "%", (sm) => [sm.shareCI.lo * 100, sm.shareCI.hi * 100]);
  const ga = v6.summary[arms[2][0]];
  s += S.text(12, Hh - 8, `GA: mean of ${ga.seeds} training seeds`, { size: F, fill: C.muted });
  return s + S.svgClose();
}

/* ------------------------------------------------------------------ *
 * fig_v3_architecture — the v3 pipeline
 * ------------------------------------------------------------------ */
function figArchitecture(cfg) {
  const W = WIDE;
  const Hh = 284;
  let s = frame(W, Hh, "Simulator v3 pipeline");
  s += `<defs><marker id="ah3" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="${C.muted}"/></marker></defs>`;
  const box = (x, y, w, h, label, lines, color, file) => {
    let o = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="7" fill="#ffffff" stroke="${color}" stroke-width="2"/>`;
    o += `<rect x="${x}" y="${y}" width="${w}" height="5" rx="2" fill="${color}"/>`;
    o += S.text(x + w / 2, y + 22, label, { size: 12, anchor: "middle", fill: C.ink, weight: 700 });
    lines.forEach((ln, i) => {
      o += S.text(x + w / 2, y + 40 + i * 15, ln, { size: F, anchor: "middle", fill: C.ink2 });
    });
    if (file) o += S.text(x + w / 2, y + h - 9, file, { size: F, anchor: "middle", fill: C.muted });
    return o;
  };
  const arrow = (x1, y1, x2, y2) =>
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${C.muted}" stroke-width="1.6" marker-end="url(#ah3)"/>`;

  const green = C.series[2];
  const orange = C.series[1];
  const blue = C.series[0];
  const yellow = C.series[3];
  const grey = C.ink2;
  const bw = 104;
  const gap = 13;
  const y = 40;
  const h = 112;
  const xs = Array.from({ length: 6 }, (_, i) => 6 + i * (bw + gap));
  const beams = `${cfg.sensors.rays} beams, ${cfg.sensors.spreadDeg}°`;
  const net = `${cfg.sensors.rays}-${String(cfg.net.hidden).replace(/,\s*/g, "-")}-4 net`;
  const boxes = [
    ["OpenStreetMap", ["Overpass area,", "bundled offline"], green, "osmImporter"],
    ["World", ["road graph,", "borders, levels"], green, "simulationWorld"],
    ["Task", ["Dijkstra route", "fields; start,", "stops, goal"], orange, "drivingTask"],
    ["Sensors", [beams, `${cfg.sensors.rangeM} m range;`, "+ speed, route"], orange, "lidarArray"],
    ["Learning", [net, "GA, DAgger,", "DQN, hybrid"], blue, "learning/"],
    ["App", ["canvas, map,", "panel, charts,", "brain view"], grey, "core/, ui/"],
  ];
  boxes.forEach(([label, lines, color, file], i) => {
    s += box(xs[i], y, bw, h, label, lines, color, file);
    if (i) s += arrow(xs[i - 1] + bw + 1, y + h / 2, xs[i] - 2, y + h / 2);
  });

  // Second row: what plugs into the pipeline.
  const y2 = 188;
  const h2 = 52;
  const wide = (x, w, label, sub, color) => {
    let o = `<rect x="${x}" y="${y2}" width="${w}" height="${h2}" rx="7" fill="#ffffff" stroke="${color}" stroke-width="2" stroke-dasharray="5 3"/>`;
    o += S.text(x + w / 2, y2 + 21, label, { size: 12, anchor: "middle", fill: C.ink, weight: 700 });
    o += S.text(x + w / 2, y2 + 38, sub, { size: F, anchor: "middle", fill: C.ink2 });
    return o;
  };
  const span = (a, b) => [xs[a], xs[b] + bw - xs[a]];
  let [hx, hw] = span(1, 2);
  s += wide(hx, hw, "Headless harness", "tests/headless.js, experiments/v3", yellow);
  s += arrow(xs[1] + bw / 2, y2 - 2, xs[1] + bw / 2, y + h + 3);
  s += arrow(xs[2] + bw / 2, y2 - 2, xs[2] + bw / 2, y + h + 3);
  [hx, hw] = span(3, 4);
  s += wide(hx, hw, "Baselines and teacher", "FSM, PID; autopilot (map-aware)", blue);
  s += arrow(xs[4] + bw / 2, y2 - 2, xs[4] + bw / 2, y + h + 3);
  [hx, hw] = span(5, 5);
  s += wide(hx, hw, "Champions", "pretrained.js", grey);
  s += arrow(xs[5] + bw / 2, y2 - 2, xs[5] + bw / 2, y + h + 3);

  s += legend(10, Hh - 12, [
    { label: "data", color: green, kind: "box" },
    { label: "simulation", color: orange, kind: "box" },
    { label: "learning", color: blue, kind: "box" },
    { label: "measurement", color: yellow, kind: "box" },
    { label: "application", color: grey, kind: "box" },
  ], W).svg;
  return s + S.svgClose();
}

/**
 * System architecture for the Technical Checkpoint: the data pipeline, the
 * per-frame agent loop, the learners and the headless evaluation. Counts come
 * from V0 and the defaults from Config, so the figure cannot drift from the code.
 */
function figSystem(cfg, v0) {
  const W = WIDE;
  const Hh = 420;
  const green = C.series[2];
  const orange = C.series[1];
  const blue = C.series[0];
  const amber = C.series[3];
  const MONO = `ui-monospace, SFMono-Regular, Menlo, monospace`;
  let s = S.svgOpen(W, Hh, "System architecture");
  s += `<defs><marker id="ahs" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="${C.muted}"/></marker></defs>`;

  const band = (x, y, w, h, label) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="9" fill="#f7f6f2" stroke="${C.grid}" stroke-width="1"/>` +
    S.text(x + 10, y + 15, label, { size: F, fill: C.muted, weight: 700 });
  const file = (x, y, name) => `<text x="${x}" y="${y}" font-size="11" fill="${C.muted}" text-anchor="middle" font-family='${MONO}'>${name}</text>`;
  const box = (x, y, w, h, color, title, lines, fname) => {
    let o = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="7" fill="#ffffff" stroke="${color}" stroke-width="1.6"/>`;
    o += `<rect x="${x + 1}" y="${y + 1}" width="${w - 2}" height="4" rx="2" fill="${color}"/>`;
    o += S.text(x + w / 2, y + 20, title, { size: 12, anchor: "middle", fill: C.ink, weight: 700 });
    lines.forEach((ln, i) => (o += S.text(x + w / 2, y + 35 + i * 14, ln, { size: F, anchor: "middle", fill: C.ink2 })));
    if (fname) o += file(x + w / 2, y + h - 8, fname);
    return o;
  };
  const arrow = (x1, y1, x2, y2, dash = "") =>
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${C.muted}" stroke-width="1.6"${dash ? ` stroke-dasharray="${dash}"` : ""} marker-end="url(#ahs)"/>`;
  const int0 = (v) => Math.round(v).toLocaleString("en-US");

  // Band 1: OpenStreetMap to the simulated world.
  const b1 = { y: 4, h: 104 };
  s += band(4, b1.y, W - 8, b1.h, "DATA PIPELINE (offline fetch, then on every load)");
  const w1 = 155, g1 = 20, y1 = b1.y + 24, h1 = 74;
  const x1 = (i) => 14 + i * (w1 + g1) - 2;
  const data = [
    ["OpenStreetMap", ["Overpass extract", "ODbL, fetched once"], "fetchOsm"],
    ["Bundled maps", [`${v0.name} r ${(v0.radiusM / 1000).toFixed(1)} km`, "Colombo (transfer)"], "maps/bundled"],
    ["Preprocessing", ["clip · merge · simplify", "repair joins · keep LCC"], "osmImporter"],
    ["Road world", [`${int0(v0.nodes)} nodes · ${r1(v0.roadKm)} km`, `${int0(v0.borders.segments)} border segs`], "simulationWorld"],
  ];
  data.forEach(([t, l, f], i) => {
    s += box(x1(i), y1, w1, h1, green, t, l, f);
    if (i) s += arrow(x1(i - 1) + w1 + 2, y1 + h1 / 2, x1(i) - 3, y1 + h1 / 2);
  });

  // Band 2: what happens every simulated frame.
  const b2 = { y: 130, h: 128 };
  s += band(4, b2.y, W - 8, b2.h, `AGENT LOOP (every frame, ${60} Hz; browser or headless)`);
  const y2 = b2.y + 22, h2 = 76;
  const hidden = String(cfg.net.hidden).replace(/,\s*/g, "-");
  const loop = [
    ["LiDAR sensor", [`${cfg.sensors.rays} beams · ${cfg.sensors.spreadDeg}° · ${cfg.sensors.rangeM} m`, "input 1 − t per beam"], "lidarArray"],
    ["Neural network", [`${cfg.sensors.rays}-${hidden}-4 MLP`, "logistic units, step 0.5"], "brainModel"],
    ["Vehicle", ["forward · left · right · rev", "kinematics · collision"], "autonomousVehicle"],
    ["Driving task", ["progress = Dijkstra m", "7 termination rules"], "drivingTask"],
  ];
  loop.forEach(([t, l, f], i) => {
    s += box(x1(i), y2, w1, h2, orange, t, l, f);
    if (i) s += arrow(x1(i - 1) + w1 + 2, y2 + h2 / 2, x1(i) - 3, y2 + h2 / 2);
  });
  // next frame: from the task back to the sensor, under the boxes
  const yl = y2 + h2 + 10;
  s += `<path d="M${x1(3) + w1 / 2} ${y2 + h2 + 1} V${yl} H${x1(0) + w1 / 2} V${y2 + h2 + 4}" fill="none" stroke="${C.muted}" stroke-width="1.6" stroke-dasharray="4 3" marker-end="url(#ahs)"/>`;
  s += S.text((x1(1) + x1(2) + w1) / 2, yl + 14, "next frame: new pose, new readings", { size: F, anchor: "middle", fill: C.muted });
  // the world feeds the sensor (borders) and the task (graph)
  s += arrow(x1(3) + w1 / 2, y1 + h1 + 2, x1(3) + w1 / 2, y2 - 3);
  s += S.text(x1(3) + w1 / 2 - 8, (y1 + h1 + y2) / 2 + 4, "borders, road graph", { size: F, fill: C.muted, anchor: "end" });

  // Band 3: learners (left) and the evaluation harness (right).
  const b3 = { y: 284, h: 112 };
  const half = (W - 8 - 10) / 2;
  s += band(4, b3.y, half, b3.h, "LEARNING AND BASELINES");
  s += band(4 + half + 10, b3.y, half, b3.h, "EVALUATION (headless Node, seeded)");
  const w3 = (half - 30) / 2, h3 = 38, y3 = b3.y + 22;
  const cell = (gx, col, row) => [gx + 10 + col * (w3 + 10), y3 + row * (h3 + 6)];
  const small = (x, y, color, title, line) => {
    let o = `<rect x="${x}" y="${y}" width="${w3}" height="${h3}" rx="6" fill="#ffffff" stroke="${color}" stroke-width="1.4"/>`;
    o += S.text(x + w3 / 2, y + 16, title, { size: F, anchor: "middle", fill: C.ink, weight: 700 });
    o += S.text(x + w3 / 2, y + 31, line, { size: F, anchor: "middle", fill: C.ink2 });
    return o;
  };
  const learn = [
    ["GA (Milestone 1)", "roulette · crossover · σ"],
    ["GA-G (improved)", "random starts · K = 3 · val"],
    ["Rule baselines", "FSM · PID, grid-tuned"],
    ["Extensions", "DAgger · DQN · hybrid"],
  ];
  learn.forEach(([t, l], i) => {
    const [x, y] = cell(4, i % 2, i >> 1);
    s += small(x, y, blue, t, l);
  });
  const evalBoxes = [
    ["Seeded runner", "one fork per seed"],
    ["Held-out splits", "20 val · 40 test · Colombo"],
    ["Metrics", "progress · MDBF · jerk"],
    ["Statistics", "CI · Wilcoxon · Holm · δ"],
  ];
  evalBoxes.forEach(([t, l], i) => {
    const [x, y] = cell(4 + half + 10, i % 2, i >> 1);
    s += small(x, y, amber, t, l);
  });
  // fitness up from the loop, champions across to the evaluation
  const xl = x1(1) + w1 / 2;
  s += arrow(xl, b2.y + b2.h + 1, xl, b3.y - 3);
  s += S.text(xl + 8, b3.y - 9, "fitness per run → next population or update", { size: F, fill: C.muted });
  s += arrow(4 + half - 2, b3.y + b3.h / 2, 4 + half + 12, b3.y + b3.h / 2);

  s += S.text(W / 2, Hh - 6, "Same sources in the browser app (index.html, core/, ui/) and in Node (tests/headless.js); no build step, no ML framework", {
    size: F,
    anchor: "middle",
    fill: C.ink2,
  });
  return s + S.svgClose();
}

/** Grouped bars of shares (0..1) per category for two series, inside a panel box. */
function sharePanel({ x, y, w, h, title, cats, series, yMax }) {
  let s = S.text(x, y - 8, title, { size: F, fill: C.ink, weight: 600 });
  const plotH = h - 34;
  const ticksY = [0, yMax / 2, yMax];
  const sy = (v) => y + plotH - (v / yMax) * plotH;
  for (const t of ticksY) {
    s += `<line x1="${x + 26}" y1="${sy(t)}" x2="${x + w}" y2="${sy(t)}" stroke="${C.grid}"/>`;
    s += S.text(x + 22, sy(t), `${Math.round(t * 100)}`, { size: F, fill: C.muted, anchor: "end", baseline: "middle" });
  }
  const gw = (w - 30) / cats.length;
  const bw = Math.min(9, (gw - 4) / series.length);
  cats.forEach((c, i) => {
    const gx = x + 30 + i * gw + (gw - bw * series.length) / 2;
    series.forEach((ser, k) => {
      const v = ser.values[i] || 0;
      s += `<rect x="${r1(gx + k * bw)}" y="${r1(sy(v))}" width="${r1(bw - 1)}" height="${r1(Math.max(0, y + plotH - sy(v)))}" fill="${ser.color}"/>`;
    });
    s += S.text(x + 30 + i * gw + gw / 2, y + plotH + 14, c, { size: F, fill: C.muted, anchor: "middle" });
  });
  s += `<line x1="${x + 26}" y1="${y + plotH}" x2="${x + w}" y2="${y + plotH}" stroke="${C.axis}"/>`;
  return s;
}

/** EDA: the road networks of the training city and the transfer city (V8). */
function figEdaNetwork(v8) {
  const W = WIDE, Hh = 300;
  const K = v8.network.kadawatha, Co = v8.network.colombo;
  let s = frame(W, Hh, "Road networks: Kadawatha (training) and Colombo Fort (transfer)", "Shares in %; histograms over junction-to-junction links and bends at degree-2 nodes (bins under 1% in both left out)");
  const blue = C.series[0], orange = C.series[1];
  const classes = ["residential", "living_street", "tertiary", "primary", "secondary", "trunk", "motorway"];
  const label = { residential: "res", living_street: "lane", tertiary: "ter", primary: "pri", secondary: "sec", trunk: "trk", motorway: "mwy" };
  const kmShare = (net) => {
    const tot = Object.values(net.kmByClass).reduce((a, b) => a + b.km, 0);
    return classes.map((c) => (net.kmByClass[c]?.km || 0) / tot);
  };
  const top = 106, ph = 150;
  s += sharePanel({ x: 6, y: top, w: 250, h: ph + 34, title: "Road length by class", cats: classes.map((c) => label[c]), series: [{ color: blue, values: kmShare(K) }, { color: orange, values: kmShare(Co) }], yMax: 0.6 });
  // Open-ended tail bins that hold under 1% in both cities are left out so the labels stay legible.
  const keep = (key) => K[key].histogram.map((b, i) => b.share >= 0.01 || (Co[key].histogram[i]?.share || 0) >= 0.01);
  const hist = (net, key) => net[key].histogram.filter((_, i) => keep(key)[i]);
  const binLabel = (b) => (b.to === null ? `${b.from}+` : `${b.from}`);
  const jj = hist(K, "junctionToJunctionM");
  s += sharePanel({ x: 268, y: top, w: 206, h: ph + 34, title: "Junction spacing (m, from)", cats: jj.map(binLabel), series: [{ color: blue, values: jj.map((b) => b.share) }, { color: orange, values: hist(Co, "junctionToJunctionM").map((b) => b.share) }], yMax: 0.4 });
  const tb = hist(K, "turnAtDegree2Deg");
  s += sharePanel({ x: 486, y: top, w: 208, h: ph + 34, title: "Bend at a degree-2 node (°, from)", cats: tb.map(binLabel), series: [{ color: blue, values: tb.map((b) => b.share) }, { color: orange, values: hist(Co, "turnAtDegree2Deg").map((b) => b.share) }], yMax: 0.4 });
  s += legend(12, 60, [
    { label: `Kadawatha: ${r1(K.roadKm)} km, ${pctTxt(K.oneWay.shareOfKm)} one-way, ${pctTxt(K.deadEndShare.ofNodes)} dead-end nodes`, color: blue, kind: "box" },
    { label: `Colombo Fort: ${r1(Co.roadKm)} km, ${pctTxt(Co.oneWay.shareOfKm)} one-way, ${pctTxt(Co.deadEndShare.ofNodes)} dead-end nodes`, color: orange, kind: "box" },
  ], W).svg;
  return s + S.svgClose();
}
const pctTxt = (v) => `${Math.round(v * 100)}%`;

/** EDA: what the five beams read and which actuators fire (V8, validation poses). */
function figEdaSensors(v8) {
  const W = WIDE, Hh = 262;
  const arms = v8.sensors.arms;
  const fsm = arms["FSM (tuned)"];
  let s = frame(W, Hh, "Sensor and action data on the validation poses", `Tuned FSM, ${fsm.samples.toLocaleString("en-US")} samples (every ${v8.sensors.sampleEvery}rd frame); reading 1 − t, 0 = nothing within ${22} m`);
  const beams = ["L45", "L22", "C", "R22", "R45"];
  // Panel A: reading distribution per beam, as a heat strip of 20 bins.
  const ax = 46, ay = 70, cw = 9.5, rh = 24;
  s += S.text(6, ay - 10, "Reading per beam (share of samples)", { size: F, fill: C.ink, weight: 600 });
  const heat = (t) => {
    const a = Math.min(1, Math.pow(t, 0.6));
    const mix = (c0, c1) => Math.round(c0 + (c1 - c0) * a);
    return `rgb(${mix(245, 42)},${mix(247, 120)},${mix(250, 214)})`;
  };
  fsm.beams.forEach((b, i) => {
    const tot = b.histogram.reduce((a, v) => a + v, 0);
    const mx = Math.max(...b.histogram) / tot;
    s += S.text(ax - 6, ay + i * rh + rh / 2, beams[i], { size: F, fill: C.muted, anchor: "end", baseline: "middle" });
    b.histogram.forEach((v, k) => {
      s += `<rect x="${r1(ax + k * cw)}" y="${ay + i * rh + 2}" width="${r1(cw - 1)}" height="${rh - 4}" fill="${heat(v / tot / mx)}"/>`;
    });
  });
  s += S.text(ax, ay + 5 * rh + 14, "0", { size: F, fill: C.muted });
  s += S.text(ax + 20 * cw, ay + 5 * rh + 14, "1 (close)", { size: F, fill: C.muted, anchor: "end" });
  // Panel B: correlation between beams.
  const bx = 270, by = 70, cs = 26;
  s += S.text(bx - 34, by - 10, "Correlation between beams", { size: F, fill: C.ink, weight: 600 });
  fsm.beamCorrelation.forEach((row, i) => {
    s += S.text(bx - 6, by + i * cs + cs / 2, beams[i], { size: F, fill: C.muted, anchor: "end", baseline: "middle" });
    row.forEach((v, k) => {
      const col = v >= 0 ? `rgba(42,120,214,${(Math.abs(v) * 0.85).toFixed(2)})` : `rgba(227,73,72,${(Math.abs(v) * 0.85).toFixed(2)})`;
      s += `<rect x="${bx + k * cs}" y="${by + i * cs}" width="${cs - 2}" height="${cs - 2}" fill="${i === k ? "#e9e8e3" : col}"/>`;
      if (i !== k) s += S.text(bx + k * cs + (cs - 2) / 2, by + i * cs + (cs - 2) / 2, (Math.abs(v) < 0.05 ? "0.0" : v.toFixed(1)).replace("-", "−"), { size: 10, fill: Math.abs(v) > 0.5 ? "#fff" : C.ink2, anchor: "middle", baseline: "middle" });
    });
  });
  // Panel C: how often each actuator is on.
  const order = ["FSM (tuned)", "Autopilot (privileged)", "Random network"];
  const names = { "FSM (tuned)": "FSM", "Autopilot (privileged)": "Autopilot", "Random network": "Random net" };
  const acts = ["forward", "left", "right", "reverse"];
  s += sharePanel({
    x: 430, y: 72, w: 264, h: 160, title: "Actuator on (% of samples)",
    cats: ["forward", "left", "right", "reverse"],
    series: order.filter((a) => arms[a]).map((a, i) => ({ color: [C.series[1], C.series[5], C.muted][i], values: acts.map((x) => arms[a].actionShare[x] || 0) })),
    yMax: 1,
  });
  s += legend(436, Hh - 6, order.filter((a) => arms[a]).map((a, i) => ({ label: names[a], color: [C.series[1], C.series[5], C.muted][i], kind: "box" })), W).svg;
  return s + S.svgClose();
}

/**
 * Where held-out runs crash (V4 records with termination fields): one small
 * map per controller, crashes near a junction (within the first V10 radius)
 * in red, elsewhere in dark grey.
 */
function figCrashMap(env, v4, v10, arms) {
  const { world } = env;
  const pts = world.graph.points;
  const minX = Math.min(...pts.map((p) => p.x)), maxX = Math.max(...pts.map((p) => p.x));
  const minY = Math.min(...pts.map((p) => p.y)), maxY = Math.max(...pts.map((p) => p.y));
  const W = WIDE, top = 74, Hh = 310;
  const R = v10.radiiM[0];
  const pw = (W - 8) / arms.length;
  const sc = Math.min((pw - 14) / (maxX - minX), (Hh - top - 22) / (maxY - minY));
  let s = frame(W, Hh, "Where held-out runs crash (V4, all seeds and test poses)", `Red: within ${R} m of a junction (degree ≥ 3); grey: elsewhere`);
  let roads = "";
  arms.forEach(([arm, label], i) => {
    const ox = 4 + i * pw + (pw - (maxX - minX) * sc) / 2;
    const tx = (x) => r1(ox + (x - minX) * sc), ty = (y) => r1(top + 14 + (y - minY) * sc);
    let d = "";
    for (const seg of world.graph.segments) d += `M${tx(seg.p1.x)} ${ty(seg.p1.y)}L${tx(seg.p2.x)} ${ty(seg.p2.y)}`;
    roads += `<path d="${d}" stroke="${C.grid}" stroke-width="0.6" fill="none" stroke-linecap="round"/>`;
    const crashes = v4.records.filter((r) => r.arm === arm && r.cause === "collision" && r.end);
    const near = crashes.filter((r) => r.end.junctionDistM <= R).length;
    let dots = "";
    for (const r of crashes) {
      const c = r.end.junctionDistM <= R ? C.critical : C.ink2;
      dots += `<circle cx="${tx(r.end.x)}" cy="${ty(r.end.y)}" r="2.2" fill="${c}" fill-opacity="0.7"/>`;
    }
    s += S.text(4 + i * pw + pw / 2, top - 10, label, { size: F, fill: C.ink, anchor: "middle", weight: 700 });
    s += S.text(4 + i * pw + pw / 2, top + 5, `${crashes.length} crashes, ${crashes.length ? Math.round((100 * near) / crashes.length) : 0}% near a junction`, { size: F, fill: C.ink2, anchor: "middle" });
    roads += dots;
  });
  return s + roads + S.svgClose();
}

/** V10: share of crashes near a junction per controller, against the share of road there. */
function figJunctionRisk(v10, armsOrder) {
  const W = COL;
  const R = v10.radiiM[0];
  const base = v10.baseRate.withinM[R];
  const rows = armsOrder.filter(([a]) => v10.arms[a]?.junction);
  const labelW = 118, x0 = labelW + 8, x1 = W - 34, barH = 12, gap = 6, top = 66;
  const Hh = top + rows.length * (barH + gap) + 30;
  const xMax = Math.max(0.6, ...rows.map(([a]) => v10.arms[a].junction.within[R].hi)) * 1.05;
  const sx = (v) => x0 + (v / xMax) * (x1 - x0);
  let s = frame(W, Hh, `Crashes within ${R} m of a junction (V10)`, `Share of each controller's crashes; 95% CI over test poses`);
  s += `<line x1="${r1(sx(base))}" y1="${top - 6}" x2="${r1(sx(base))}" y2="${top + rows.length * (barH + gap)}" stroke="${C.ink2}" stroke-width="1.2" stroke-dasharray="3 3"/>`;
  s += S.text(sx(base) + 4, top - 8, `road length there: ${Math.round(base * 100)}%`, { size: F, fill: C.ink2 });
  rows.forEach(([a, label], i) => {
    const w = v10.arms[a].junction.within[R];
    const y = top + i * (barH + gap);
    s += `<rect x="${x0}" y="${y}" width="${r1(Math.max(1, sx(w.share) - x0))}" height="${barH}" rx="2" fill="${C.series[0]}" opacity="0.85"/>`;
    s += `<line x1="${r1(sx(w.lo))}" y1="${y + barH / 2}" x2="${r1(sx(w.hi))}" y2="${y + barH / 2}" stroke="${C.ink}" stroke-width="1.2"/>`;
    s += S.text(x0 - 6, y + barH / 2, label, { size: F, fill: C.ink, anchor: "end", baseline: "middle" });
    s += S.text(Math.min(W - 4, sx(w.hi) + 4), y + barH / 2, `×${w.relativeRisk.toFixed(1)}`, { size: F, fill: C.ink2, baseline: "middle", anchor: sx(w.hi) + 30 > W ? "end" : "start" });
  });
  const ax = top + rows.length * (barH + gap) + 4;
  for (const t of [0, 0.25, 0.5]) if (t <= xMax) s += S.text(sx(t), ax + 12, `${t * 100}%`, { size: F, fill: C.muted, anchor: "middle" });
  return s + S.svgClose();
}

/**
 * The generalisation gap: validation and test progress per controller, with
 * the Milestone 1 GA's progress from its own training start as a reference.
 */
function figGeneralisation(v1, v2, v4, v7) {
  const W = WIDE, Hh = 300, top = 74, plotH = 170;
  const champVal = (r) => r.valMean ?? r.champion?.valMean ?? r.selected?.valMean ?? null;
  const meanOf = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const rows = [
    { label: "FSM tuned", val: v1.tuned.fsm.valMean, test: v4.summary["FSM (tuned)"] },
    { label: "PID tuned", val: v1.tuned.pid.valMean, test: v4.summary["PID (tuned)"] },
    { label: "GA (M1)", val: v2.summary.roulette.valMean.mean, test: v4.summary["GA roulette (Milestone 1)"] },
    ...v7.config.arms.map((a) => {
      const vals = v7.runs.filter((r) => r.arm === a.id).map(champVal).filter(Number.isFinite);
      return { label: a.id === "DR+K3+VS" ? "GA-G" : a.id.replace("DR+VS 90g", "DR+VS 90g"), val: vals.length ? meanOf(vals) : NaN, test: v4.summary[a.name], hl: a.id === "DR+K3+VS" };
    }),
  ].filter((r) => r.test);
  const ceiling = v2.summary.roulette.bestEver.mean;
  const yMax = Math.ceil((ceiling * 1.08) / 250) * 250;
  const x0 = 46, x1 = W - 10;
  const gw = (x1 - x0) / rows.length, bw = Math.min(22, gw / 3);
  const sy = (v) => top + plotH - (v / yMax) * plotH;
  let s = frame(W, Hh, "Generalisation: validation and test progress (m)", "Bars: mean progress; whisker: 95% CI on the 40 test poses; GA-G and its components from V7");
  for (const t of S.ticks(yMax, 4)) {
    s += `<line x1="${x0}" y1="${r1(sy(t))}" x2="${x1}" y2="${r1(sy(t))}" stroke="${C.grid}"/>`;
    s += S.text(x0 - 6, sy(t), S.fmt(t), { size: F, fill: C.muted, anchor: "end", baseline: "middle" });
  }
  s += `<line x1="${x0}" y1="${r1(sy(ceiling))}" x2="${x1}" y2="${r1(sy(ceiling))}" stroke="${C.ink2}" stroke-width="1.3" stroke-dasharray="5 4"/>`;
  s += S.text(x1, sy(ceiling) - 5, `GA (M1) from its own training start: ${Math.round(ceiling).toLocaleString("en-US")} m`, { size: F, fill: C.ink2, anchor: "end" });
  const cVal = "#9ec3ec", cTest = C.series[0];
  rows.forEach((r, i) => {
    const cx = x0 + i * gw + gw / 2;
    if (Number.isFinite(r.val)) s += `<rect x="${r1(cx - bw - 1)}" y="${r1(sy(r.val))}" width="${r1(bw)}" height="${r1(top + plotH - sy(r.val))}" fill="${cVal}"/>`;
    const t = r.test.progress.mean, c = r.test.progressCI;
    s += `<rect x="${r1(cx + 1)}" y="${r1(sy(t))}" width="${r1(bw)}" height="${r1(top + plotH - sy(t))}" fill="${r.hl ? C.series[1] : cTest}"/>`;
    s += `<line x1="${r1(cx + 1 + bw / 2)}" y1="${r1(sy(c.lo))}" x2="${r1(cx + 1 + bw / 2)}" y2="${r1(sy(c.hi))}" stroke="${C.ink}" stroke-width="1.2"/>`;
    s += S.text(cx, top + plotH + 15, r.label, { size: F, fill: r.hl ? C.ink : C.ink2, anchor: "middle", weight: r.hl ? 700 : 400 });
  });
  s += `<line x1="${x0}" y1="${top + plotH}" x2="${x1}" y2="${top + plotH}" stroke="${C.axis}"/>`;
  s += legend(x0, 58, [
    { label: "validation (20 poses)", color: cVal, kind: "box" },
    { label: "test (40 poses)", color: cTest, kind: "box" },
    { label: "test, GA-G", color: C.series[1], kind: "box" },
  ], W).svg;
  return s + S.svgClose();
}

/* ------------------------------------------------------------------ */
function main() {
  fs.mkdirSync(FIGS, { recursive: true });
  console.log("Rendering v3 figures...");
  const v0 = read("v0_world.json");
  const v2 = read("v2_ga_operators.json");
  const v3 = read("v3_extensions.json");
  const v4 = read("v4_heldout.json");
  const v5 = read("v5_ablations.json");
  const v6 = read("v6_routes.json");
  const env = H.makeEnv(2026); // the world V0 measured (Milestone 1 defaults)

  write("fig_v3_map.svg", figMap(env, v0, v6));
  write("fig_v3_degree.svg", figDegree(v0));
  write("fig_v3_learning.svg", figLearning(v2));
  write("fig_v3_diversity.svg", figDiversity(v2));
  write("fig_v3_extensions.svg", figExtensions(v3));
  write("fig_v3_heldout.svg", figHeldout(v4));
  write("fig_v3_termination.svg", figTermination(v4));
  write("fig_v3_ablation_arch.svg", figAblation(v5, [...v5.groups.architecture, "tanh"], "Ablation: network (V5)", [{ name: "hidden", value: (r) => (r.hidden && !r.hidden.length ? "none" : String(r.overrides["net.hidden"] || env.cfg.net.hidden).replace(/,\s*/g, "-")) }, { name: "act.", value: (r) => r.overrides["net.activation"] || env.cfg.net.activation }, { name: "params", value: (r) => String(r.parameters), after: true }]));
  write("fig_v3_ablation_mut.svg", figAblation(v5, v5.groups.mutationSigma, "Ablation: mutation σ (V5)", [{ name: "σ", value: (r) => String(r.overrides["evo.mutationSigma"] ?? env.cfg.evo.mutationSigma) }]));
  write("fig_v3_ablation_sense.svg", figAblation(v5, v5.groups.beams, "Ablation: LiDAR beams (V5)", [{ name: "beams", value: (r) => String(r.overrides["sensors.rays"] ?? env.cfg.sensors.rays) }, { name: "params", value: (r) => String(r.parameters), after: true }]));
  write("fig_v3_routes.svg", figRoutes(v6));
  write("fig_v3_architecture.svg", figArchitecture(env.cfg));
  write("fig_v3_system.svg", figSystem(env.cfg, v0));

  // Newer result files (Technical Checkpoint); each figure appears once its file exists.
  const maybe = (n) => (fs.existsSync(path.join(RESULTS, n)) ? read(n) : null);
  const v8 = maybe("v8_eda.json");
  if (v8) {
    write("fig_v3_eda_network.svg", figEdaNetwork(v8));
    write("fig_v3_eda_sensors.svg", figEdaSensors(v8));
  }
  const v7 = maybe("v7_generalisation.json");
  if (v7 && Object.keys(v4.summary).some((a) => /GA-G/.test(a))) write("fig_v3_generalisation.svg", figGeneralisation(read("v1_baselines.json"), v2, v4, v7));
  const v10 = maybe("v10_failures.json");
  if (v10 && v4.records.some((r) => r.end)) {
    const crashArms = [["GA roulette (Milestone 1)", "GA (Milestone 1)"], ["GA-G (improved)", "GA-G"], ["FSM (tuned)", "FSM, tuned"]].filter(([a]) => v4.summary[a]);
    write("fig_v3_crashes.svg", figCrashMap(env, v4, v10, crashArms));
    const riskArms = [
      ["GA roulette (Milestone 1)", "GA (Milestone 1)"], ["GA-G (improved)", "GA-G (improved)"], ["GA tournament", "GA tournament"],
      ["GA clone-and-mutate (v2.1)", "GA clone (v2.1)"], ["DAgger (FSM teacher)", "DAgger"], ["Hybrid (DAgger → GA)", "Hybrid"],
      ["FSM (tuned)", "FSM tuned"], ["PID (tuned)", "PID tuned"], ["Double DQN", "Double DQN"], ["Random network", "Random network"],
    ];
    write("fig_v3_junction_risk.svg", figJunctionRisk(v10, riskArms));
  }
  console.log("Done.");
}

main();
