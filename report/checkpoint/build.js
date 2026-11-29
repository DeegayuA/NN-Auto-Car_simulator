/**
 * build.js — Milestone 2: Technical Checkpoint (IN26-S3-CS5998).
 *
 * Reads the experiment results (experiments/results_v3), the figures
 * (experiments/figures_v3) and the simulator defaults (core/config.js),
 * fills in the text from content.js and prints
 *
 *   Docs/Milestone 2 - Technical Checkpoint.pdf
 *
 * with headless Chrome (printPdf.js), in the layout of the Milestone 1
 * document. Every number in the text is read from those files.
 *
 * Usage:  node report/checkpoint/build.js [--draft] [--html] [--out=file.pdf]
 *   --draft  build even if some results are missing (marked in red); the
 *            PDF goes to the temp folder unless --out is given
 *   --html   also keep the HTML next to the PDF, to check it in a browser
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");
const { execFileSync } = require("child_process");
const { printPdf } = require("./printPdf");
const { buildBody } = require("./content");

const ROOT = path.resolve(__dirname, "..", "..");
const RESULTS = path.join(ROOT, "experiments", "results_v3");
const FIGURES = path.join(ROOT, "experiments", "figures_v3");
const DRAFT = process.argv.includes("--draft");
const KEEP_HTML = process.argv.includes("--html");
const OUT_ARG = process.argv.find((a) => a.startsWith("--out="))?.slice(6);
// A draft never overwrites the submitted PDF.
const OUT_PDF = path.resolve(OUT_ARG || (DRAFT ? path.join(os.tmpdir(), "milestone2-draft.pdf") : path.join(ROOT, "Docs", "Milestone 2 - Technical Checkpoint.pdf")));

const META = {
  title: "Milestone 2: Technical Checkpoint",
  project: "Evaluation of Neuroevolutionary Control Strategies for Autonomous Driving in Complex Road Topologies",
  name: "Adhikari A.M.N.D.S.",
  id: "258722D",
  programme: "Master of Data Science & Artificial Intelligence, University of Moratuwa",
  module: "IN26-S3-CS5998 Capstone Project",
  date: "28 November 2026",
  code: "https://github.com/DeegayuA/NN-Auto-Car_simulator",
  system: "https://auto-car-demo.netlify.app/",
  video: "", // the demo video link (YouTube, unlisted is fine); rebuild after adding it
};

const readJson = (name, optional = false) => {
  const file = path.join(RESULTS, name);
  if (!fs.existsSync(file)) {
    if (optional) return null;
    throw new Error(`missing ${path.relative(ROOT, file)}`);
  }
  return JSON.parse(fs.readFileSync(file, "utf8"));
};

/** Config.defaults() read from core/config.js itself (the Milestone 1 defaults). */
function configDefaults() {
  const ctx = vm.createContext({});
  const code = fs.readFileSync(path.join(ROOT, "core", "config.js"), "utf8");
  return vm.runInContext(`${code}\n;Config.defaults()`, ctx);
}

/** Lines of source per part of the system, counted from the files. */
function linesOfCode() {
  const count = (rel) => {
    const abs = path.join(ROOT, rel);
    const files = fs.statSync(abs).isDirectory()
      ? fs.readdirSync(abs).filter((f) => f.endsWith(".js")).map((f) => path.join(abs, f))
      : [abs];
    return files.reduce((n, f) => n + fs.readFileSync(f, "utf8").split("\n").length, 0);
  };
  const parts = {
    data: ["utils/osmImporter.js", "utils/geometry.js", "utils/spatialGrid.js", "utils/nodeGraph.js", "utils/pathfinder.js", "utils/mathOps.js", "utils/geocoder.js", "tools"],
    simulation: ["simulation/simulationWorld.js", "simulation/autonomousVehicle.js", "simulation/lidarArray.js", "simulation/steeringModule.js", "simulation/drivingTask.js"],
    learning: ["simulation/brainModel.js", "simulation/learning", "simulation/baselines.js", "simulation/autopilot.js"],
    evaluation: ["experiments/v3", "experiments/harness/stats.js", "experiments/harness/svg.js", "tests/headless.js"],
    app: ["index.html", "main.js", "style.css", "core", "ui"],
    tests: ["tests"],
  };
  const out = {};
  for (const [k, list] of Object.entries(parts)) out[k] = list.reduce((n, rel) => n + count(rel), 0);
  return out;
}

/** The commit the document describes, only when the working tree matches it. */
function gitCommit() {
  try {
    const dirty = execFileSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" }).trim();
    return dirty ? null : execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

/**
 * A figure SVG, inlined. Ids are prefixed per figure so markers and
 * gradients of different figures cannot clash in one document; the fixed
 * size is dropped so CSS sets the width.
 */
let figureCount = 0;
function figureSvg(name) {
  const file = path.join(FIGURES, name);
  if (!fs.existsSync(file)) return null;
  let svg = fs.readFileSync(file, "utf8");
  const k = ++figureCount;
  for (const [, id] of svg.matchAll(/\sid="([^"]+)"/g)) {
    svg = svg.split(`id="${id}"`).join(`id="f${k}-${id}"`).split(`url(#${id})`).join(`url(#f${k}-${id})`);
  }
  return svg.replace(/ width="[\d.]+" height="[\d.]+"/, "");
}

const missing = [];
/** A placeholder for a result that is not there yet: allowed only with --draft. */
function pending(what) {
  missing.push(what);
  return `<span class="pending">pending: ${what}</span>`;
}

async function main() {
  const data = {
    meta: META,
    cfg: configDefaults(),
    v0: readJson("v0_world.json"),
    v1: readJson("v1_baselines.json"),
    v2: readJson("v2_ga_operators.json"),
    v3: readJson("v3_extensions.json"),
    v4: readJson("v4_heldout.json"),
    v5: readJson("v5_ablations.json"),
    v6: readJson("v6_routes.json"),
    v7: readJson("v7_generalisation.json", true),
    v8: readJson("v8_eda.json", true),
    v9: readJson("v9_transfer.json", true),
    v10: readJson("v10_failures.json", true),
    manifest: readJson("run_manifest.json"),
    checks: fs.existsSync(path.join(__dirname, "checks.json")) ? JSON.parse(fs.readFileSync(path.join(__dirname, "checks.json"), "utf8")) : null,
    loc: linesOfCode(),
    commit: gitCommit(),
  };

  const body = buildBody(data, { figure: figureSvg, pending });
  if (missing.length && !DRAFT) {
    throw new Error(`results still missing (use --draft to build anyway):\n  - ${missing.join("\n  - ")}`);
  }
  const css = fs.readFileSync(path.join(__dirname, "style.css"), "utf8");
  const html = `<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<title>${META.title} — ${META.name} (${META.id})</title>
<meta name="author" content="${META.name}">
<style>${css}</style>
</head>
<body>
${body}
</body>
</html>
`;

  const htmlFile = KEEP_HTML ? OUT_PDF.replace(/\.pdf$/, ".html") : path.join(os.tmpdir(), `nnac-checkpoint-${process.pid}.html`);
  fs.writeFileSync(htmlFile, html);
  const footer = `<div style="box-sizing:border-box;width:100%;padding:0 20mm;display:flex;justify-content:space-between;font-family:Charter,Georgia,serif;font-size:7.6pt;color:#555">
<span>${META.name} (${META.id})</span><span>CS5998 · ${META.title}</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`;
  await printPdf(htmlFile, OUT_PDF, { footer, marginMm: { top: 18, bottom: 20, left: 20, right: 20 } });
  if (!KEEP_HTML) fs.unlinkSync(htmlFile);

  console.log(`wrote ${path.relative(ROOT, OUT_PDF)}${KEEP_HTML ? ` and ${path.relative(ROOT, htmlFile)}` : ""}`);
  if (missing.length) console.warn(`DRAFT: ${missing.length} result(s) pending:\n  - ${missing.join("\n  - ")}`);
  if (!META.video) console.warn("note: the demo video link is empty (META.video in report/checkpoint/build.js)");
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
