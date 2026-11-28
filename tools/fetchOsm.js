/**
 * fetchOsm.js — Regenerate an offline OpenStreetMap bundle for a preset.
 *
 *   node tools/fetchOsm.js <presetId> [--radius=<m>] [--service]
 *
 * Runs the app's own importer (utils/osmImporter.js, loaded headless) with
 * Node's fetch, checks the extract imports, and writes maps/bundled/<id>.js.
 * Map data © OpenStreetMap contributors, ODbL.
 */
const fs = require("fs");
const path = require("path");
const { loadSim, ROOT } = require("../tests/headless");

const USER_AGENT = "NN-Auto-Car-simulator/3.0 (MSc capstone)";
const SOURCES = ["utils/mathOps.js", "utils/geometry.js", "utils/spatialGrid.js", "utils/nodeGraph.js", "utils/osmImporter.js", "maps/presets.js"];

async function main() {
  const args = process.argv.slice(2);
  const id = args.find((a) => !a.startsWith("--"));
  const radiusArg = args.find((a) => a.startsWith("--radius="));
  const includeService = args.includes("--service");

  const sim = loadSim({ sources: SOURCES });
  const preset = sim.MAP_PRESETS.find((p) => p.id === id);
  if (!preset) {
    console.error(`usage: node tools/fetchOsm.js <presetId> [--radius=<m>] [--service]\npresets: ${sim.MAP_PRESETS.map((p) => p.id).join(", ")}`);
    process.exit(1);
  }
  const radiusM = radiusArg ? Number(radiusArg.slice("--radius=".length)) : preset.radiusM;
  if (!(radiusM >= 100 && radiusM <= 5000)) throw new Error(`radius must be 100-5000 m, got ${radiusArg}`);

  // Browsers send a Referer; Node must identify itself per the Overpass/Nominatim usage policies.
  sim.set("fetch", (url, opts = {}) => fetch(url, { ...opts, headers: { ...opts.headers, "User-Agent": USER_AGENT } }));
  const compact = await sim.OsmImporter.fetchCompact({ ...preset, radiusM, includeService }, { onStatus: (s) => console.log(s) });
  compact.source = "bundle";
  const { stats } = sim.OsmImporter.buildMapData(compact, { includeService }).meta;

  const file = path.join(ROOT, "maps", "bundled", `${id}.js`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const header = `// ${preset.name} (${radiusM} m) — map data © OpenStreetMap contributors, ODbL (https://www.openstreetmap.org/copyright). Fetched ${compact.fetchedAt.slice(0, 10)} by tools/fetchOsm.js.`;
  fs.writeFileSync(file, `${header}\n(window.OSM_BUNDLES = window.OSM_BUNDLES || {})[${JSON.stringify(id)}] = ${JSON.stringify(compact)};\n`);
  const mb = (fs.statSync(file).size / 1e6).toFixed(2);
  console.log(`${path.relative(ROOT, file)}: ${mb} MB · ${compact.ways.length} ways, ${compact.nodes.length / 3} nodes · ${stats.segments} road segments, ${stats.roadKm} km, ${stats.buildings} buildings`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
