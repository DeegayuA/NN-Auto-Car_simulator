/**
 * fetchExpressways.js — Bundle Sri Lanka's expressways for directions.
 *
 *   node tools/fetchExpressways.js
 *
 * Downloads every motorway and motorway_link way in Sri Lanka from Overpass,
 * converts it with the app's own importer (OsmImporter.toCompact) and writes
 * maps/bundled/expressways-lk.js. Before asking Overpass, the expressway
 * lookup (OsmImporter.fetchSkeleton) loads this bundle for any trip inside the
 * island, so directions find their expressway offline and when every public
 * server is busy. Map data © OpenStreetMap contributors, ODbL.
 */
const fs = require("fs");
const path = require("path");
const { loadSim, ROOT } = require("../tests/headless");

const USER_AGENT = "NN-Auto-Car-simulator/3.0 (MSc capstone)";
const SOURCES = ["utils/mathOps.js", "utils/geometry.js", "utils/spatialGrid.js", "utils/nodeGraph.js", "utils/osmImporter.js", "maps/presets.js"];
const BOX = { s: 5.85, w: 79.5, n: 9.9, e: 81.95 }; // Sri Lanka, as OsmImporter.LK_BOX
const QUERY = `[out:json][timeout:180];\nway["highway"~"^(motorway|motorway_link)$"](${BOX.s},${BOX.w},${BOX.n},${BOX.e});\nout body;\n>;\nout skel qt;`;

async function main() {
  const sim = loadSim({ sources: SOURCES });
  const { OsmImporter } = sim;
  let json = null;
  for (const url of OsmImporter.OVERPASS_ENDPOINTS) {
    try {
      const res = await fetch(url, { method: "POST", body: `data=${encodeURIComponent(QUERY)}`, headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": USER_AGENT } });
      if (res.ok) {
        json = await res.json();
        break;
      }
      console.warn(`${url}: HTTP ${res.status}`);
    } catch (err) {
      console.warn(`${url}: ${err.message}`);
    }
  }
  if (!json) throw new Error("no Overpass server answered");
  const center = { lat: (BOX.s + BOX.n) / 2, lon: (BOX.w + BOX.e) / 2 };
  const radiusM = OsmImporter.distanceM(center, { lat: BOX.n, lon: BOX.e });
  const compact = OsmImporter.toCompact(json, { id: "expressways-lk", name: "Sri Lanka expressways", ...center, radiusM });
  const ways = json.elements.filter((e) => e.type === "way").length;
  if (!ways) throw new Error("the extract has no expressway ways");
  const out = path.join(ROOT, "maps", "bundled", "expressways-lk.js");
  const header = `// Sri Lanka expressways (motorway, motorway_link): map data © OpenStreetMap contributors, ODbL (https://www.openstreetmap.org/copyright). Fetched ${new Date().toISOString().slice(0, 10)} by tools/fetchExpressways.js.\n`;
  fs.writeFileSync(out, `${header}(window.OSM_BUNDLES = window.OSM_BUNDLES || {})["expressways-lk"] = ${JSON.stringify(compact)};\n`);
  console.log(`wrote ${path.relative(ROOT, out)}: ${ways} ways, ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
