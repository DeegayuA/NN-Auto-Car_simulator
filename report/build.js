/**
 * build.js — Assemble the final report.
 *
 * Loads every result file produced by the experiment protocol, hands them to
 * report/content.js (which is where the prose lives), and emits:
 *
 *   report/final_report.html       print-ready two-column HTML
 *   reports/final-report-ieee.pdf  IEEE two-column, via headless Chrome
 *   report/final_report.tex        IEEEtran source for recompilation
 *   report/final_report_2.html     the same document, single column
 *   reports/final-report.pdf       plain single-column report
 *   report/figures/*.pdf           vector figures for the LaTeX route
 *
 * The two HTML files, the .tex and figures/ are intermediates, recreated on
 * every run and not versioned.
 *
 * Every numeric value in the report is derived here or inside content.js from
 * the JSON in experiments/results_v3/ (simulator v3) and experiments/results/
 * (the v2.1 history) — none is typed by hand.
 *
 * Usage:  node report/build.js [--no-pdf]
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");
const { execFileSync } = require("child_process");
const { renderHtml } = require("./renderHtml");
const { renderTex } = require("./renderTex");
const { renderReport } = require("./renderReport");
const { buildContent } = require("./content");

const ROOT = path.resolve(__dirname, "..");
const RESULTS = path.join(ROOT, "experiments", "results"); // v2.1 history
const RESULTS_V3 = path.join(ROOT, "experiments", "results_v3");
const FIG_DIRS = [path.join(ROOT, "experiments", "figures"), path.join(ROOT, "experiments", "figures_v3")];
const SHOTS = path.join(ROOT, "experiments", "screenshots_v3");
const OUT = __dirname; // working files: HTML, LaTeX source, figure PDFs
const DELIVER = path.join(ROOT, "reports"); // the two submitted PDFs
const REPO_URL = "https://github.com/DeegayuA/NN-Auto-Car_simulator";

// Internal build name -> delivered filename.
const DELIVERED = {
  final_report: "final-report-ieee.pdf",
  final_report_2: "final-report.pdf",
};

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/** Print a page to PDF with headless Chrome. Each run gets its own throwaway
 *  profile, because back-to-back runs sharing the default one sometimes exit
 *  with status 2; a failed run is retried. */
function chromePdf(url, outPdf, tries = 3) {
  for (let i = 1; ; i++) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "nnac-pdf-"));
    try {
      execFileSync(
        CHROME,
        ["--headless", "--disable-gpu", "--no-sandbox", "--no-pdf-header-footer",
         `--user-data-dir=${profile}`, `--print-to-pdf=${outPdf}`, url],
        { stdio: "ignore" }
      );
      return;
    } catch (err) {
      if (i >= tries) throw err;
    } finally {
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }
}
const NO_PDF = process.argv.includes("--no-pdf");
// --fast: rebuild only the single-column report PDF, skipping the paper
// layout, the LaTeX source and the per-figure PDF conversions.
const FAST = process.argv.includes("--fast");

const readJson = (n, dir = RESULTS) => JSON.parse(fs.readFileSync(path.join(dir, n), "utf8"));
const svgPath = {}; // figure file name -> source path, over both figure directories
for (const dir of FIG_DIRS) for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".svg"))) svgPath[f] = path.join(dir, f);
const readSvg = (n) => fs.readFileSync(svgPath[n], "utf8");

/** Config.defaults() and the schema, read from core/config.js itself. */
function configDefaults() {
  const ctx = vm.createContext({});
  const code = fs.readFileSync(path.join(ROOT, "core", "config.js"), "utf8");
  return vm.runInContext(`${code}\n;({ defaults: Config.defaults(), actions: DRIVE_ACTIONS.length })`, ctx);
}

function gitInfo() {
  const run = (args) => {
    try {
      return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
    } catch {
      return "unavailable";
    }
  };
  const commit = run(["rev-parse", "--short", "HEAD"]);
  // A hash identifies the build only when the working tree matches it;
  // otherwise the report names the repository and the build date instead.
  const clean = run(["status", "--porcelain"]) === "";
  const date = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  return {
    commit,
    branch: run(["rev-parse", "--abbrev-ref", "HEAD"]),
    remote: run(["config", "--get", "remote.origin.url"]),
    clean,
    date,
    stamp: clean ? `commit ${commit}` : `${REPO_URL} · built ${date}`,
  };
}

function hostInfo() {
  return {
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    cpu: (os.cpus()[0] || {}).model || "unknown",
    cores: os.cpus().length,
    ramGB: Math.round(os.totalmem() / 1024 ** 3),
  };
}

/** Render one SVG to a tightly-cropped PDF so pdflatex can include it. */
function svgToPdf(file) {
  const svg = readSvg(file);
  const m = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
  if (!m) return false;
  const wMm = (parseFloat(m[1]) / 96) * 25.4;
  const hMm = (parseFloat(m[2]) / 96) * 25.4;
  const tmpHtml = path.join(OUT, "figures", file.replace(/\.svg$/, ".html"));
  fs.writeFileSync(
    tmpHtml,
    `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
     @page{size:${wMm.toFixed(2)}mm ${hMm.toFixed(2)}mm;margin:0}
     html,body{margin:0;padding:0}svg{display:block}
     </style></head><body>${svg}</body></html>`
  );
  const outPdf = path.join(OUT, "figures", file.replace(/\.svg$/, ".pdf"));
  chromePdf("file://" + tmpHtml, outPdf);
  fs.unlinkSync(tmpHtml);
  return true;
}

function main() {
  const v3 = (n) => readJson(n, RESULTS_V3);
  const cfg = configDefaults();
  const data = {
    // v2.1 history (the defect in the May 2026 submission and its repair)
    stats: readJson("dataset_stats.json"),
    e1: readJson("e1_fitness_signal.json"),
    e3: readJson("e3_training.json"),
    e5: readJson("e5_final.json"),
    manifest: readJson("run_manifest.json"),
    // simulator v3
    v3: {
      world: v3("v0_world.json"),
      v1: v3("v1_baselines.json"),
      v2: v3("v2_ga_operators.json"),
      v3: v3("v3_extensions.json"),
      v4: v3("v4_heldout.json"),
      v5: v3("v5_ablations.json"),
      v6: v3("v6_routes.json"),
      v7: v3("v7_generalisation.json"),
      v8: v3("v8_eda.json"),
      v9: v3("v9_transfer.json"),
      v10: v3("v10_failures.json"),
      manifest: v3("run_manifest.json"),
    },
    cfg: cfg.defaults,
    driveActions: cfg.actions,
    bundleBytes: fs.statSync(path.join(ROOT, "maps", "bundled", "kadawatha.js")).size,
    scriptCount: (fs.readFileSync(path.join(ROOT, "index.html"), "utf8").match(/<script src=/g) || []).length,
    git: gitInfo(),
    host: hostInfo(),
    svg: {},
  };

  for (const f of Object.keys(svgPath)) data.svg[f] = readSvg(f);

  // Screenshots of the running v3 application, inlined as data URIs so the
  // HTML stays self-contained, and copied to report/figures/ for pdflatex.
  data.png = {};
  if (fs.existsSync(SHOTS)) {
    fs.mkdirSync(path.join(OUT, "figures"), { recursive: true });
    for (const f of fs.readdirSync(SHOTS).filter((x) => x.endsWith(".png"))) {
      const buf = fs.readFileSync(path.join(SHOTS, f));
      data.png[f] = `data:image/png;base64,${buf.toString("base64")}`;
      fs.copyFileSync(path.join(SHOTS, f), path.join(OUT, "figures", f));
    }
  }

  const doc = buildContent(data);

  if (!FAST) {
    const html = renderHtml(doc);
    fs.writeFileSync(path.join(OUT, "final_report.html"), html);
    console.log("wrote report/final_report.html  " + (html.length / 1024).toFixed(0) + " KB");

    const tex = renderTex(doc);
    fs.writeFileSync(path.join(OUT, "final_report.tex"), tex);
    console.log("wrote report/final_report.tex   " + (tex.length / 1024).toFixed(0) + " KB");
  }

  // Second format: same document, plain single-column report layout. Content
  // is rebuilt from the same data because the renderers stamp section numbers
  // onto the block objects.
  const reportHtml = renderReport(buildContent(data));
  fs.writeFileSync(path.join(OUT, "final_report_2.html"), reportHtml);
  console.log("wrote report/final_report_2.html " + (reportHtml.length / 1024).toFixed(0) + " KB");

  if (NO_PDF) return;

  if (!FAST) {
    fs.mkdirSync(path.join(OUT, "figures"), { recursive: true });
    let n = 0;
    for (const f of Object.keys(data.svg)) if (svgToPdf(f)) n++;
    console.log(`wrote report/figures/*.pdf ${n} figures`);
  }

  fs.mkdirSync(DELIVER, { recursive: true });
  for (const name of FAST ? ["final_report_2"] : ["final_report", "final_report_2"]) {
    const pdf = path.join(DELIVER, DELIVERED[name]);
    chromePdf("file://" + path.join(OUT, `${name}.html`), pdf);
    console.log(
      `wrote reports/${DELIVERED[name]}   ${(fs.statSync(pdf).size / 1024).toFixed(0)} KB`
    );
  }
}

main();
